(() => {
  'use strict';

  const STORAGE_KEY = 'minimal-notes-v1';
  const hasDesktop = !!window.notesAPI;
  const urlParams = new URLSearchParams(location.search);
  const isDemoSeed = urlParams.get('demo') === '1';

  const el = {
    app: document.getElementById('app'),
    sidebar: document.getElementById('sidebar'),
    newNoteBtn: document.getElementById('newNoteBtn'),
    searchInput: document.getElementById('searchInput'),
    notesList: document.getElementById('notesList'),
    sidebarFooter: document.getElementById('sidebarFooter'),
    toggleSidebarBtn: document.getElementById('toggleSidebarBtn'),
    toolbar: document.getElementById('toolbar'),
    editorScroll: document.getElementById('editorScroll'),
    editor: document.getElementById('editor'),
    emptyOverlay: document.getElementById('emptyOverlay'),
    emptyNewBtn: document.getElementById('emptyNewBtn'),
    exportBtn: document.getElementById('exportBtn'),
    saveStatus: document.getElementById('saveStatus'),
    counts: document.getElementById('counts'),
    toast: document.getElementById('toast'),
    toastText: document.getElementById('toastText'),
    toastAction: document.getElementById('toastAction')
  };

  const state = {
    notes: [],
    activeId: null,
    search: ''
  };

  let saveTimer = null;
  let toastTimer = null;

  // ── Утилиты ────────────────────────────────────────────────

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);

  function plural(n, forms) {
    const n10 = n % 10;
    const n100 = n % 100;
    if (n10 === 1 && n100 !== 11) return forms[0];
    if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
    return forms[2];
  }

  function formatDate(ts) {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (sameDay(d, now)) return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    const yest = new Date(now);
    yest.setDate(now.getDate() - 1);
    if (sameDay(d, yest)) return 'Вчера';
    if (d.getFullYear() === now.getFullYear()) {
      return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
    }
    return d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  // Понятный плоский текст с переносами строк между блоками (у textContent их нет).
  function extractPlainText(root) {
    const parts = [];
    const blockTags = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'LI', 'BLOCKQUOTE', 'PRE']);
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        parts.push(node.nodeValue);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.tagName === 'BR') { parts.push('\n'); return; }
      if (node.tagName === 'INPUT') return;
      const isBlock = blockTags.has(node.tagName);
      for (const child of node.childNodes) walk(child);
      if (isBlock) parts.push('\n');
    }
    walk(root);
    return parts.join('').replace(/\u00a0/g, ' ');
  }

  function extractLines(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html || '';
    return extractPlainText(tmp)
      .split('\n')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
  }

  function getNoteMeta(note) {
    const lines = extractLines(note.html);
    const title = lines.length ? lines[0].slice(0, 80) : 'Новая заметка';
    const preview = lines.slice(1).join('  ');
    return {
      title: title.length >= 80 ? title + '…' : title,
      preview: preview ? preview.slice(0, 90) : 'Нет дополнительного текста'
    };
  }

  function sanitizeHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html || '';
    tmp.querySelectorAll('script, style, iframe, object, embed, link, meta').forEach((n) => n.remove());
    tmp.querySelectorAll('*').forEach((node) => {
      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc') node.removeAttribute(attr.name);
        if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value)) {
          node.removeAttribute(attr.name);
        }
      }
    });
    // Гарантируем единую структуру чек-листа: <div class="todo"><input type="checkbox"><span class="todo-text">…</span></div>
    tmp.querySelectorAll('.todo').forEach((todo) => {
      let box = todo.querySelector('input[type="checkbox"]');
      if (!box) {
        box = document.createElement('input');
        box.setAttribute('type', 'checkbox');
      }
      box.setAttribute('type', 'checkbox');
      let span = todo.querySelector('.todo-text');
      if (!span) {
        span = document.createElement('span');
        span.className = 'todo-text';
        for (const child of [...todo.childNodes]) {
          if (child !== box) span.appendChild(child);
        }
      }
      if (!span.innerHTML.trim() && !span.querySelector('br')) span.innerHTML = '<br>';
      todo.innerHTML = '';
      todo.append(box, span);
    });
    return tmp.innerHTML;
  }

  // Очистка вставляемого HTML от чужих шрифтов, цветов и отступов — заметка остаётся в едином стиле.
  function cleanPastedHtml(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const allowed = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'H1', 'H2', 'H3', 'P', 'DIV', 'BR', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'MARK', 'A']);
    [...tmp.querySelectorAll('*')].reverse().forEach((node) => {
      if (!allowed.has(node.tagName)) {
        const parent = node.parentNode;
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        parent.removeChild(node);
      } else {
        for (const attr of [...node.attributes]) {
          if (!(node.tagName === 'A' && attr.name === 'href')) node.removeAttribute(attr.name);
        }
        if (node.tagName === 'H3') {
          const h2 = document.createElement('h2');
          h2.innerHTML = node.innerHTML;
          node.replaceWith(h2);
        }
      }
    });
    return tmp.innerHTML;
  }

  // ── Сохранение ─────────────────────────────────────────────

  async function loadData() {
    if (hasDesktop) return window.notesAPI.load();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function setSaveStatus(text, pulse = false) {
    el.saveStatus.textContent = text;
    el.saveStatus.classList.toggle('saved-pulse', pulse);
  }

  async function persistNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const payload = {
      version: 1,
      activeId: state.activeId,
      notes: state.notes
    };
    try {
      if (hasDesktop) {
        await window.notesAPI.save(payload);
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      }
      setSaveStatus('Сохранено');
      return true;
    } catch (err) {
      console.error('Ошибка сохранения:', err);
      setSaveStatus('Не удалось сохранить');
      return false;
    }
  }

  function scheduleSave() {
    setSaveStatus('Сохранение…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { persistNow(); }, 350);
  }

  // ── Работа с заметками ─────────────────────────────────────

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeId) || null;
  }

  function syncCurrentFromEditor() {
    const note = getActiveNote();
    if (!note) return;
    note.html = sanitizeHtml(el.editor.innerHTML);
  }

  function createNote(initialHtml = '') {
    const now = Date.now();
    const note = {
      id: uid(),
      html: initialHtml,
      createdAt: now,
      updatedAt: now
    };
    state.notes.unshift(note);
    state.activeId = note.id;
    if (state.search) {
      state.search = '';
      el.searchInput.value = '';
    }
    renderList();
    loadEditor(true);
    el.editorScroll.scrollTop = 0;
    focusEditorEnd();
    persistNow();
    return note;
  }

  function selectNote(id, focus = true) {
    if (id === state.activeId) return;
    syncCurrentFromEditor();
    state.activeId = id;
    renderList();
    loadEditor(false);
    el.editorScroll.scrollTop = 0;
    if (focus) focusEditorEnd();
    scheduleSave();
  }

  function deleteNote(id) {
    const index = state.notes.findIndex((n) => n.id === id);
    if (index === -1) return;
    const [removed] = state.notes.splice(index, 1);

    if (state.activeId === id) {
      const next = state.notes[index] || state.notes[index - 1] || null;
      state.activeId = next ? next.id : null;
      loadEditor(false);
    }
    renderList();
    persistNow();
    showToast('Заметка удалена', 'Вернуть', () => {
      if (!state.notes.some((n) => n.id === removed.id)) {
        state.notes.splice(Math.min(index, state.notes.length), 0, removed);
      }
      state.activeId = removed.id;
      renderList();
      loadEditor();
      focusEditorEnd();
      persistNow();
    });
  }

  function renderList() {
    const query = state.search.trim().toLowerCase();
    const sorted = [...state.notes].sort((a, b) => b.updatedAt - a.updatedAt);

    const filtered = sorted.filter((note) => {
      if (!query) return true;
      const meta = getNoteMeta(note);
      const haystack = (meta.title + ' ' + extractLines(note.html).join(' ')).toLowerCase();
      return haystack.includes(query);
    });

    el.notesList.innerHTML = '';

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = query ? 'Ничего не найдено' : 'Пока нет заметок.\nНажмите «+», чтобы начать.';
      empty.style.whiteSpace = 'pre-line';
      el.notesList.appendChild(empty);
    }

    for (const note of filtered) {
      const meta = getNoteMeta(note);
      const item = document.createElement('div');
      item.className = 'note-item' + (note.id === state.activeId ? ' active' : '');
      item.dataset.id = note.id;
      item.setAttribute('role', 'listitem');
      item.tabIndex = 0;

      const title = document.createElement('div');
      title.className = 'note-title';
      title.textContent = meta.title;

      const preview = document.createElement('div');
      preview.className = 'note-preview';
      const date = document.createElement('span');
      date.className = 'note-date';
      date.textContent = formatDate(note.updatedAt);
      preview.appendChild(date);
      preview.appendChild(document.createTextNode(meta.preview));

      const del = document.createElement('button');
      del.className = 'note-delete';
      del.type = 'button';
      del.title = 'Удалить заметку';
      del.setAttribute('aria-label', 'Удалить заметку');
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteNote(note.id);
      });

      item.append(title, preview, del);
      item.addEventListener('click', () => selectNote(note.id));
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectNote(note.id);
        }
      });
      el.notesList.appendChild(item);
    }

    const total = state.notes.length;
    el.sidebarFooter.textContent = query
      ? `Найдено: ${filtered.length} из ${total}`
      : `${total} ${plural(total, ['заметка', 'заметки', 'заметок'])}`;
  }

  function loadEditor() {
    const note = getActiveNote();
    el.emptyOverlay.hidden = !!note;
    el.editor.contentEditable = note ? 'true' : 'false';
    if (!note) {
      el.editor.innerHTML = '';
      el.editor.classList.add('is-empty');
      updateCounts();
      updateToolbarStates();
      return;
    }
    el.editor.innerHTML = sanitizeHtml(note.html);
    el.editor.dataset.loadedFor = note.id;
    updatePlaceholder();
    updateCounts();
    updateToolbarStates();
  }

  function focusEditorEnd() {
    el.editor.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(el.editor);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function updatePlaceholder() {
    const hasText = el.editor.textContent.replace(/[\s\u200b\u00a0]/g, '') !== '';
    const hasWidgets = !!el.editor.querySelector('input, img, hr');
    el.editor.classList.toggle('is-empty', !hasText && !hasWidgets);
  }

  function updateCounts() {
    const text = extractPlainText(el.editor).trim();
    const words = text ? (text.match(/[\p{L}\p{N}]+/gu) || []).length : 0;
    const chars = text.length;
    el.counts.textContent = `${words} ${plural(words, ['слово', 'слова', 'слов'])} · ${chars} ${plural(chars, ['символ', 'символа', 'символов'])}`;
  }

  function handleEditorInput() {
    const note = getActiveNote();
    if (!note) return;
    if (el.editor.dataset.loadedFor !== note.id) el.editor.dataset.loadedFor = note.id;
    note.html = sanitizeHtml(el.editor.innerHTML);
    note.updatedAt = Date.now();
    updatePlaceholder();
    updateCounts();
    renderList();
    scheduleSave();
  }

  // ── Форматирование ─────────────────────────────────────────

  function selectionInEditor() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!el.editor.contains(range.commonAncestorContainer)) return null;
    return range;
  }

  function ensureSelection() {
    el.editor.focus({ preventScroll: true });
    if (!selectionInEditor()) focusEditorEnd();
  }

  function currentBlockTag() {
    const val = String(document.queryCommandValue('formatBlock') || '').toLowerCase();
    return val.replace(/[<>]/g, '');
  }

  function closestInEditor(selector) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    let node = sel.getRangeAt(0).startContainer;
    if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
    while (node && node !== el.editor) {
      if (node.matches && node.matches(selector)) return node;
      node = node.parentNode;
    }
    return null;
  }

  function unwrapNode(node) {
    const parent = node.parentNode;
    if (!parent) return;
    while (node.firstChild) parent.insertBefore(node.firstChild, node);
    parent.removeChild(node);
    parent.normalize();
  }

  function toggleHighlight() {
    ensureSelection();
    const sel = window.getSelection();
    if (!sel.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0);

    const startMark = closestInEditor('mark');
    const endNode = range.endContainer.nodeType === Node.TEXT_NODE ? range.endContainer.parentElement : range.endContainer;
    const endMark = endNode ? endNode.closest('mark') : null;

    if (startMark && startMark === endMark) {
      unwrapNode(startMark);
    } else {
      const mark = document.createElement('mark');
      try {
        range.surroundContents(mark);
      } catch (_) {
        const frag = range.extractContents();
        mark.appendChild(frag);
        range.insertNode(mark);
      }
      const newRange = document.createRange();
      newRange.selectNodeContents(mark);
      sel.removeAllRanges();
      sel.addRange(newRange);
    }
    handleEditorInput();
  }

  function createTodoElement(fragment) {
    const todo = document.createElement('div');
    todo.className = 'todo';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.setAttribute('type', 'checkbox');
    const span = document.createElement('span');
    span.className = 'todo-text';
    if (fragment) span.appendChild(fragment);
    if (!span.innerHTML.trim()) span.innerHTML = '<br>';
    todo.append(box, span);
    return todo;
  }

  function insertTodoItem() {
    ensureSelection();

    // Повторное нажатие внутри чек-листа превращает пункт обратно в обычный абзац.
    const existingTodo = closestInEditor('.todo');
    if (existingTodo) {
      const p = document.createElement('p');
      const span = existingTodo.querySelector('.todo-text');
      p.innerHTML = (span ? span.innerHTML : existingTodo.innerHTML) || '<br>';
      existingTodo.replaceWith(p);
      placeCaretAtStart(p);
      handleEditorInput();
      updateToolbarStates();
      return;
    }

    const todo = createTodoElement();
    const sel = window.getSelection();
    const anchor = sel.getRangeAt(0).startContainer;
    let topBlock = anchor.nodeType === Node.TEXT_NODE ? anchor : anchor.parentElement;
    while (topBlock && topBlock.parentElement !== el.editor) topBlock = topBlock.parentElement;

    if (!topBlock) {
      el.editor.appendChild(todo);
    } else if (/^(P|DIV)$/.test(topBlock.tagName) && topBlock.textContent.trim() === '') {
      topBlock.replaceWith(todo);
    } else {
      // Вставляем пункт сразу после текущего верхнеуровневого блока — строго на верхнем уровне.
      topBlock.after(todo);
    }

    placeCaretAtStart(todo.querySelector('.todo-text'));
    handleEditorInput();
    updateToolbarStates();
  }

  function placeCaretAtStart(node) {
    el.editor.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function handleTodoEnter(todo) {
    const span = todo.querySelector('.todo-text') || todo;
    const text = span.textContent.replace(/\u00a0/g, '').trim();

    if (!text) {
      // Enter на пустом пункте выходит из списка дел в обычный текст.
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      todo.replaceWith(p);
      placeCaretAtStart(p);
      handleEditorInput();
      updateToolbarStates();
      return;
    }

    const sel = window.getSelection();
    const caret = sel.getRangeAt(0);
    const after = document.createRange();
    after.setStart(caret.startContainer, caret.startOffset);
    after.setEnd(span, span.childNodes.length);
    const frag = after.extractContents();

    const newTodo = createTodoElement(frag);
    if (!span.textContent.trim()) span.innerHTML = '<br>';
    todo.after(newTodo);
    placeCaretAtStart(newTodo.querySelector('.todo-text'));
    handleEditorInput();
    updateToolbarStates();
  }

  function handleTodoBackspace(todo) {
    const span = todo.querySelector('.todo-text') || todo;
    const before = document.createRange();
    before.setStart(span, 0);
    const sel = window.getSelection();
    before.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    if (before.toString().length > 0) return;

    // Backspace в начале пустого или заполненного пункта превращает его в обычный абзац.
    const p = document.createElement('p');
    p.innerHTML = span.innerHTML || '<br>';
    todo.replaceWith(p);
    placeCaretAtStart(p);
    handleEditorInput();
  }

  function clearFormatting() {
    ensureSelection();
    if (closestInEditor('ul') || currentBlockTag() === 'li') {
      if (document.queryCommandState('insertUnorderedList')) document.execCommand('insertUnorderedList');
    }
    if (document.queryCommandState('insertOrderedList')) document.execCommand('insertOrderedList');
    document.execCommand('formatBlock', false, 'p');
    document.execCommand('removeFormat', false, null);
    const sel = window.getSelection();
    if (!sel.isCollapsed) {
      el.editor.querySelectorAll('mark').forEach((m) => {
        const r = document.createRange();
        r.selectNodeContents(m);
        if (sel.getRangeAt(0).intersectsNode(m)) unwrapNode(m);
      });
    }
    handleEditorInput();
    updateToolbarStates();
  }

  function runToolbarCommand(cmd) {
    ensureSelection();
    const blockCmds = { p: 'p', h1: 'h1', h2: 'h2', blockquote: 'blockquote', pre: 'pre' };
    if (blockCmds[cmd]) {
      const target = blockCmds[cmd];
      let current = currentBlockTag();
      if (closestInEditor('blockquote')) current = 'blockquote';
      if (closestInEditor('pre')) current = 'pre';
      const next = current === target && target !== 'p' ? 'p' : target;
      document.execCommand('formatBlock', false, next);
    } else {
      document.execCommand(cmd, false, null);
    }
    updateToolbarStates();
    handleEditorInput();
  }

  function updateToolbarStates() {
    const states = {
      bold: document.queryCommandState('bold'),
      italic: document.queryCommandState('italic'),
      underline: document.queryCommandState('underline'),
      strikeThrough: document.queryCommandState('strikeThrough'),
      insertUnorderedList: document.queryCommandState('insertUnorderedList'),
      insertOrderedList: document.queryCommandState('insertOrderedList')
    };
    const block = currentBlockTag();
    el.toolbar.querySelectorAll('[data-cmd]').forEach((btn) => {
      const cmd = btn.dataset.cmd;
      let active = false;
      if (cmd in states) active = !!states[cmd];
      else if (cmd === 'p') active = !block || block === 'p' || block === 'div';
      else if (cmd === 'blockquote') active = block === 'blockquote' || !!closestInEditor('blockquote');
      else if (cmd === 'pre') active = block === 'pre' || !!closestInEditor('pre');
      else active = block === cmd;
      btn.classList.toggle('active', active);
    });
    el.toolbar.querySelector('[data-action="highlight"]').classList.toggle('active', !!closestInEditor('mark'));
    el.toolbar.querySelector('[data-action="todo"]').classList.toggle('active', !!closestInEditor('.todo'));
  }

  // ── Вставка текста ─────────────────────────────────────────

  function handlePaste(e) {
    e.preventDefault();
    const cd = e.clipboardData;
    if (!cd) return;
    const html = cd.getData('text/html');
    const text = cd.getData('text/plain');
    if (html) {
      document.execCommand('insertHTML', false, cleanPastedHtml(html));
    } else if (text) {
      document.execCommand('insertText', false, text.replace(/\r\n?/g, '\n'));
    }
    handleEditorInput();
  }

  // ── Экспорт ────────────────────────────────────────────────

  function htmlToMarkdown(html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html || '';

    function inline(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.replace(/\u00a0/g, ' ');
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const tag = node.tagName;
      const inner = () => [...node.childNodes].map(inline).join('');
      if (tag === 'BR') return '\n';
      if (tag === 'INPUT') return '';
      if (tag === 'B' || tag === 'STRONG') return `**${inner()}**`;
      if (tag === 'I' || tag === 'EM') return `*${inner()}*`;
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') return `~~${inner()}~~`;
      if (tag === 'U') return `<u>${inner()}</u>`;
      if (tag === 'MARK') return `<mark>${inner()}</mark>`;
      if (tag === 'CODE') return `\`${inner()}\``;
      if (tag === 'A' && node.getAttribute('href')) return `[${inner()}](${node.getAttribute('href')})`;
      return inner();
    }

    function block(node, listType = null, index = 0) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.nodeValue.trim();
        return t ? t + '\n\n' : '';
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const tag = node.tagName;

      if (tag === 'H1') return `# ${inlineChildren(node).trim()}\n\n`;
      if (tag === 'H2') return `## ${inlineChildren(node).trim()}\n\n`;
      if (tag === 'H3') return `### ${inlineChildren(node).trim()}\n\n`;
      if (tag === 'PRE') return `\`\`\`\n${extractPlainText(node).trim()}\n\`\`\`\n\n`;
      if (tag === 'BLOCKQUOTE') {
        const text = inlineChildren(node).trim().split('\n').map((l) => `> ${l}`).join('\n');
        return text + '\n\n';
      }
      if (node.classList.contains('todo')) {
        const box = node.querySelector('input[type="checkbox"]');
        const checked = box && (box.checked || box.hasAttribute('checked'));
        const span = node.querySelector('span');
        const content = (span ? [...span.childNodes].map(inline).join('') : inlineChildren(node)).trim() || '';
        return `- [${checked ? 'x' : ' '}] ${content}\n`;
      }
      if (tag === 'UL' || tag === 'OL') {
        let out = '';
        let i = 1;
        for (const child of node.children) {
          if (child.tagName !== 'LI') continue;
          out += block(child, tag === 'OL' ? 'ol' : 'ul', i++);
        }
        return out + '\n';
      }
      if (tag === 'LI') {
        const prefix = listType === 'ol' ? `${index}. ` : '- ';
        const parts = [...node.childNodes];
        let text = '';
        let nested = '';
        for (const p of parts) {
          if (p.nodeType === Node.ELEMENT_NODE && (p.tagName === 'UL' || p.tagName === 'OL')) nested += block(p);
          else text += inline(p);
        }
        const lines = text.trim().split('\n');
        return prefix + (lines.shift() || '') + (lines.length ? '\n  ' + lines.join('\n  ') : '') + '\n' + nested;
      }
      if (tag === 'P' || tag === 'DIV') {
        const kids = [...node.childNodes];
        if (kids.some((k) => k.nodeType === Node.ELEMENT_NODE && /^(DIV|P|UL|OL|H1|H2|PRE|BLOCKQUOTE)$/.test(k.tagName))) {
          return kids.map((k) => block(k)).join('');
        }
        const text = inlineChildren(node).trim();
        return text ? text + '\n\n' : '';
      }
      return inline(node) + '\n\n';
    }

    function inlineChildren(node) {
      return [...node.childNodes].map(inline).join('');
    }

    return [...tmp.childNodes].map((n) => block(n)).join('').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  }

  function htmlToPlain(html) {
    const md = htmlToMarkdown(html);
    return md
      .replace(/^#{1,3} /gm, '')
      .replace(/^> /gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/<\/?u>/g, '')
      .replace(/<\/?mark>/g, '')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  }

  async function exportCurrent() {
    const note = getActiveNote();
    if (!note) {
      showToast('Нет выбранной заметки');
      return;
    }
    syncCurrentFromEditor();
    const rawTitle = extractLines(note.html)[0] || 'заметка';
    const defaultName = rawTitle.replace(/[<>:"/\\|?*]/g, '').trim().slice(0, 60) || 'заметка';
    const markdown = htmlToMarkdown(note.html);
    const text = htmlToPlain(note.html);

    if (hasDesktop) {
      const saved = await window.notesAPI.exportNote({ defaultName, text, markdown });
      if (saved) showToast('Сохранено: ' + saved.split(/[\\/]/).pop());
    } else {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = defaultName + '.md';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Экспортировано: ' + defaultName + '.md');
    }
  }

  // ── Уведомления ────────────────────────────────────────────

  function showToast(message, actionLabel, onAction) {
    clearTimeout(toastTimer);
    el.toastText.textContent = message;
    if (actionLabel && onAction) {
      el.toastAction.hidden = false;
      el.toastAction.textContent = actionLabel;
      el.toastAction.onclick = () => {
        hideToast();
        onAction();
      };
    } else {
      el.toastAction.hidden = true;
      el.toastAction.onclick = null;
    }
    el.toast.hidden = false;
    toastTimer = setTimeout(hideToast, actionLabel ? 5500 : 3200);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    el.toast.hidden = true;
  }

  function toggleSidebar() {
    el.app.classList.toggle('sidebar-hidden');
  }

  // ── События ────────────────────────────────────────────────

  function bindEvents() {
    el.newNoteBtn.addEventListener('click', () => createNote());
    el.emptyNewBtn.addEventListener('click', () => createNote());
    el.exportBtn.addEventListener('click', exportCurrent);
    el.toggleSidebarBtn.addEventListener('click', toggleSidebar);

    el.searchInput.addEventListener('input', () => {
      state.search = el.searchInput.value;
      renderList();
    });
    el.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        el.searchInput.value = '';
        state.search = '';
        renderList();
        el.searchInput.blur();
        if (getActiveNote()) focusEditorEnd();
      } else if (e.key === 'Enter') {
        const first = el.notesList.querySelector('.note-item');
        if (first) {
          selectNote(first.dataset.id);
          el.searchInput.blur();
        }
      }
    });

    // Предотвращаем потерю выделения в тексте при нажатии на кнопки панели.
    el.toolbar.addEventListener('mousedown', (e) => {
      if (e.target.closest('.tool-btn')) e.preventDefault();
    });

    el.toolbar.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => runToolbarCommand(btn.dataset.cmd));
    });
    el.toolbar.querySelector('[data-action="highlight"]').addEventListener('click', toggleHighlight);
    el.toolbar.querySelector('[data-action="todo"]').addEventListener('click', insertTodoItem);
    el.toolbar.querySelector('[data-action="clear"]').addEventListener('click', clearFormatting);

    el.editor.addEventListener('input', handleEditorInput);
    el.editor.addEventListener('paste', handlePaste);

    el.editor.addEventListener('change', (e) => {
      if (e.target.matches('input[type="checkbox"]')) {
        e.target.toggleAttribute('checked', e.target.checked);
        const note = getActiveNote();
        if (note) {
          note.html = sanitizeHtml(el.editor.innerHTML);
          note.updatedAt = Date.now();
          renderList();
          scheduleSave();
        }
      }
    });

    el.editor.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey) {
        const todo = closestInEditor('.todo');
        if (todo && window.getSelection().isCollapsed) {
          e.preventDefault();
          handleTodoEnter(todo);
          return;
        }
      }
      if (e.key === 'Backspace' && window.getSelection().isCollapsed) {
        const todo = closestInEditor('.todo');
        if (todo) {
          e.preventDefault();
          handleTodoBackspace(todo);
          return;
        }
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        document.execCommand(e.shiftKey ? 'outdent' : 'indent');
        handleEditorInput();
      }
      if (e.key === 'Enter') {
        setTimeout(updateToolbarStates, 0);
      }
    });

    document.addEventListener('selectionchange', () => {
      if (selectionInEditor()) updateToolbarStates();
    });

    window.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 's' && !e.shiftKey) {
        e.preventDefault();
        syncCurrentFromEditor();
        persistNow().then((ok) => { if (ok) setSaveStatus('Сохранено', true); });
      } else if (key === 'b') {
        e.preventDefault();
        runToolbarCommand('bold');
      } else if (key === 'i') {
        e.preventDefault();
        runToolbarCommand('italic');
      } else if (key === 'u') {
        e.preventDefault();
        runToolbarCommand('underline');
      } else if (key === 'x' && e.shiftKey) {
        e.preventDefault();
        runToolbarCommand('strikeThrough');
      } else if (key === 'f') {
        e.preventDefault();
        el.searchInput.focus();
        el.searchInput.select();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        ensureSelection();
        document.execCommand('redo');
        handleEditorInput();
      } else if (key === 'z' && !e.shiftKey) {
        // В Electron Ctrl+Z обрабатывается нативно/меню; перехватываем только если фокус в редакторе — тоже надёжно.
        if (selectionInEditor()) {
          e.preventDefault();
          document.execCommand('undo');
          setTimeout(handleEditorInput, 0);
        }
      }

      // В браузере нет нативного меню приложения — обрабатываем эти сочетания сами.
      if (!hasDesktop) {
        if (key === 'n') {
          e.preventDefault();
          createNote();
        } else if (key === '\\') {
          e.preventDefault();
          toggleSidebar();
        } else if (key === 'e' && e.shiftKey) {
          e.preventDefault();
          exportCurrent();
        }
      }
    });

    window.addEventListener('beforeunload', () => {
      syncCurrentFromEditor();
      if (hasDesktop) window.notesAPI.save({ version: 1, activeId: state.activeId, notes: state.notes });
      else localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, activeId: state.activeId, notes: state.notes }));
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && saveTimer) {
        syncCurrentFromEditor();
        persistNow();
      }
    });

    if (hasDesktop && window.notesAPI.onMenuAction) {
      window.notesAPI.onMenuAction((action) => {
        if (action === 'note:new') createNote();
        else if (action === 'note:export') exportCurrent();
        else if (action === 'view:sidebar') toggleSidebar();
      });
    }
  }

  // ── Стартовые данные ───────────────────────────────────────

  function welcomeHtml() {
    return [
      '<h1>Добро пожаловать</h1>',
      '<p>Это простое место для ваших заметок. Всё сохраняется автоматически.</p>',
      '<p>Выделите <b>слово</b> и нажмите кнопку на панели сверху — так работают <b>жирный</b>, <i>курсив</i>, заголовки, списки и <mark>маркер</mark>.</p>',
      '<h2>Маленький список дел</h2>',
      '<div class="todo"><input type="checkbox" checked><span class="todo-text">Попробовать редактировать текст</span></div>',
      '<div class="todo"><input type="checkbox"><span class="todo-text">Создать новую заметку кнопкой «+» или Ctrl+N</span></div>',
      '<blockquote>Чтобы скрыть список слева, нажмите кнопку слева на панели или Ctrl+\\.</blockquote>'
    ].join('');
  }

  function demoNotes() {
    const now = Date.now();
    return [
      {
        id: uid() + 'a',
        title: '',
        html: [
          '<h1>Планы на неделю</h1>',
          '<p>Собрать мысли в одном месте — <b>коротко</b> и по делу. Главное — не перегружать список.</p>',
          '<h2>Фокус недели</h2>',
          '<p>Подготовить черновик статьи и <mark>написать вводную часть</mark> без лишних деталей.</p>',
          '<div class="todo"><input type="checkbox" checked><span class="todo-text">Набросать структуру заметки</span></div>',
          '<div class="todo"><input type="checkbox" checked><span class="todo-text">Разобрать старые записи</span></div>',
          '<div class="todo"><input type="checkbox" checked><span class="todo-text">Причесать финальный текст</span></div>',
          '<blockquote>Простота — высшая форма изысканности.</blockquote>'
        ].join(''),
        createdAt: now - 3600_000,
        updatedAt: now - 5 * 60_000
      },
      {
        id: uid() + 'b',
        html: [
          '<h1>Книги к прочтению</h1>',
          '<ul><li>Урсула Ле Гуин — <i>Левая рука тьмы</i></li><li>Карлос Руис Сафон — Тень ветра</li><li>Ольга Токарчук — <b>Бегуны</b></li></ul>',
          '<p>Начать с первой — должна понравиться атмосфера.</p>'
        ].join(''),
        createdAt: now - 7200_000,
        updatedAt: now - 2 * 3600_000
      },
      {
        id: uid() + 'c',
        html: [
          '<h2>Выходные у моря</h2>',
          '<p>Взять <u>удобную обувь</u>, тёплую куртку и термос. Проверить расписание электричек.</p>',
          '<ol><li>Собрать рюкзак с вечера</li><li>Купить билеты</li></ol>'
        ].join(''),
        createdAt: now - 86400_000,
        updatedAt: now - 86400_000
      }
    ];
  }

  async function init() {
    // Переносим подсказки в title, чтобы они работали нативно и не обрезались.
    document.querySelectorAll('[data-tip]').forEach((node) => {
      node.title = node.dataset.tip;
      node.removeAttribute('data-tip');
    });

    const stored = await loadData();

    if (stored && Array.isArray(stored.notes)) {
      state.notes = stored.notes.map((n) => ({
        id: n.id || uid(),
        html: sanitizeHtml(n.html || ''),
        createdAt: n.createdAt || Date.now(),
        updatedAt: n.updatedAt || Date.now()
      }));
      state.activeId = stored.activeId && state.notes.some((n) => n.id === stored.activeId)
        ? stored.activeId
        : (state.notes[0] ? state.notes[0].id : null);
      if (state.notes.length) state.notes.sort((a, b) => b.updatedAt - a.updatedAt);
    } else if (isDemoSeed) {
      state.notes = demoNotes();
      state.activeId = state.notes[0].id;
      await persistNow();
    } else {
      const first = { id: uid(), html: welcomeHtml(), createdAt: Date.now(), updatedAt: Date.now() };
      state.notes = [first];
      state.activeId = first.id;
      await persistNow();
    }

    bindEvents();
    renderList();
    loadEditor();
    if (state.activeId && state.notes.length) el.editor.dataset.loadedFor = state.activeId;
    window.__NOTES_READY__ = true;
  }

  // ── Автоматическая проверка ────────────────────────────────

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function setCaretInText(textNode, start, end) {
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    el.editor.focus({ preventScroll: true });
  }

  function findTextNodeContaining(text) {
    const walker = document.createTreeWalker(el.editor, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const idx = node.nodeValue.indexOf(text);
      if (idx !== -1) return { node, start: idx };
    }
    return null;
  }

  window.__NOTES_SMOKE__ = async () => {
    const checks = {};
    const errors = [];
    const assert = (name, cond) => {
      checks[name] = !!cond;
      if (!cond) errors.push(name);
    };

    try {
      // 1. Приветственная заметка и чек-лист при первом запуске
      assert('welcomeNoteLoaded', state.notes.length === 1 && !!el.editor.querySelector('h1'));
      const boxes = el.editor.querySelectorAll('input[type="checkbox"]');
      assert('welcomeHasCheckboxes', boxes.length === 2);
      if (boxes[1]) {
        boxes[1].click();
        assert('checkboxToggleSavesAttribute', boxes[1].checked && boxes[1].hasAttribute('checked') && getActiveNote().html.includes('checked'));
        assert('welcomeCheckboxStrikeThrough', getComputedStyle(el.editor.querySelector('.todo:has(input:checked) > .todo-text')).textDecorationLine === 'line-through');
      }
      const welcomeSpan = el.editor.querySelectorAll('.todo .todo-text')[1];
      placeCaretAtStart(welcomeSpan);
      document.execCommand('insertText', false, 'Проверка');
      el.editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert('welcomeTodoEnterWorks', el.editor.querySelectorAll('.todo').length === 3);

      // 2. Создание новой заметки через кнопку
      el.newNoteBtn.click();
      await sleep(20);
      assert('newNoteCreated', state.notes.length === 2 && state.activeId === state.notes[0].id);

      document.execCommand('insertText', false, 'Моя первая заметка');
      handleEditorInput();
      const activeItem = el.notesList.querySelector('.note-item.active .note-title');
      assert('titleFromFirstLine', activeItem && activeItem.textContent === 'Моя первая заметка');
      assert('wordCountUpdates', el.counts.textContent.startsWith('3 '));

      // 3. Форматирование текста: жирный, курсив, заголовок
      document.execCommand('insertParagraph');
      document.execCommand('insertText', false, 'Жирный и курсив');
      handleEditorInput();
      let found = findTextNodeContaining('Жирный');
      setCaretInText(found.node, found.start, found.start + 6);
      runToolbarCommand('bold');
      assert('boldFormatting', /<b>Жирный<\/b>|<strong>Жирный<\/strong>/.test(el.editor.innerHTML));

      found = findTextNodeContaining('курсив');
      setCaretInText(found.node, found.start, found.start + 6);
      runToolbarCommand('italic');
      assert('italicFormatting', /<i>курсив<\/i>|<em>курсив<\/em>/.test(el.editor.innerHTML));

      // Выделим всю строку и сделаем H2
      const hTarget = findTextNodeContaining('Жирный');
      if (hTarget) {
        let pEl = hTarget.node.parentElement;
        while (pEl && pEl !== el.editor && !/^(P|DIV)$/.test(pEl.tagName)) pEl = pEl.parentElement;
        pEl = pEl || el.editor;
        const r = document.createRange();
        r.selectNodeContents(pEl);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        runToolbarCommand('h2');
      }
      assert('headingH2Applied', !!el.editor.querySelector('h2') && el.editor.querySelector('h2').textContent.includes('Жирный'));

      // 4. Маркированный список и маркер выделения
      document.execCommand('insertParagraph');
      if (currentBlockTag() !== 'p' && currentBlockTag() !== 'div') document.execCommand('formatBlock', false, 'p');
      runToolbarCommand('insertUnorderedList');
      document.execCommand('insertText', false, 'Пункт списка');
      handleEditorInput();
      assert('unorderedListApplied', !!el.editor.querySelector('ul li'));

      const liSpan = findTextNodeContaining('Пункт');
      if (liSpan) setCaretInText(liSpan.node, liSpan.start, liSpan.start + 5);
      toggleHighlight();
      assert('highlightMarkApplied', !!el.editor.querySelector('mark') && el.editor.querySelector('mark').textContent === 'Пункт');

      // 5. Чек-лист и клавиша Enter внутри него
      const ul = el.editor.querySelector('ul');
      const afterRange = document.createRange();
      afterRange.setStartAfter(ul);
      afterRange.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(afterRange);
      el.editor.focus();
      el.toolbar.querySelector('[data-action="todo"]').click();
      assert('todoInserted', !!el.editor.querySelector('.todo') && closestInEditor('.todo') !== null);
      document.execCommand('insertText', false, 'Купить хлеб');
      handleEditorInput();
      el.editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await sleep(10);
      const firstTodoSpan = el.editor.querySelector('.todo .todo-text');
      assert('todoEnterCreatesNextItem', el.editor.querySelectorAll('.todo').length === 2 && firstTodoSpan && firstTodoSpan.textContent.includes('Купить хлеб'));

      // Повторный Enter на пустом пункте выходит из чек-листа
      el.editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await sleep(10);
      assert('todoEnterOnEmptyExits', el.editor.querySelectorAll('.todo').length === 1 && !closestInEditor('.todo'));

      // Backspace в начале пустого пункта тоже убирает чек-лист
      el.toolbar.querySelector('[data-action="todo"]').click();
      assert('secondTodoAdded', el.editor.querySelectorAll('.todo').length === 2);
      el.editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }));
      await sleep(10);
      assert('todoBackspaceRemoves', el.editor.querySelectorAll('.todo').length === 1);

      // 6. Очистка форматирования на жирном слове
      const boldWord = findTextNodeContaining('Жирный');
      if (boldWord) setCaretInText(boldWord.node, boldWord.start, boldWord.start + 6);
      el.toolbar.querySelector('[data-action="clear"]').click();
      assert('clearFormattingWorks', !document.queryCommandState('bold'));

      // 7. Ещё две заметки + поиск (всего станет 4 вместе с первой и приветственной)
      createNote('<h1>Проект отпуск</h1><p>Купить билеты в Сочи и забронировать отель</p>');
      createNote('<p>Список покупок в супермаркете</p>');
      assert('fourNotesCreated', state.notes.length === 4);

      el.searchInput.value = 'сочи';
      el.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      assert('searchFindsByBodyText', el.notesList.querySelectorAll('.note-item').length === 1 && el.notesList.querySelector('.note-title').textContent === 'Проект отпуск');

      el.searchInput.value = 'покупок';
      el.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      assert('searchFindsByTitle', el.notesList.querySelectorAll('.note-item').length === 1);

      el.searchInput.value = '';
      el.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      assert('searchClearRestoresAll', el.notesList.querySelectorAll('.note-item').length === 4);

      // 8. Переключение заметок сохраняет содержимое
      const firstNoteItem = [...el.notesList.querySelectorAll('.note-item')].find((n) => n.querySelector('.note-title').textContent === 'Моя первая заметка');
      firstNoteItem.click();
      await sleep(20);
      assert('switchingPreservesContent', el.editor.innerHTML.includes('Купить хлеб') && !!el.editor.querySelector('mark'));

      // 9. Markdown-экспорт
      const md = htmlToMarkdown(getActiveNote().html);
      assert('markdownExportWorks', md.includes('## ') && md.includes('- [ ] Купить хлеб') && md.includes('<mark>Пункт</mark>'));
      assert('markdownInlineFormatting', htmlToMarkdown('<p><b>жирный</b> <i>курсив</i></p>') === '**жирный** *курсив*\n');

      // 10. Удаление и «Вернуть»
      const targetDelItem = [...el.notesList.querySelectorAll('.note-item')].find((n) => n.querySelector('.note-title').textContent === 'Проект отпуск');
      if (targetDelItem) targetDelItem.querySelector('.note-delete').click();
      assert('deleteRemovesNote', state.notes.length === 3 && !el.toast.hidden);
      el.toastAction.click();
      await sleep(20);
      assert('undoDeleteRestoresNote', state.notes.length === 4 && state.notes.some((n) => n.html.includes('Проект отпуск')) && el.toast.hidden);

      // 11. Сворачивание панели
      el.toggleSidebarBtn.click();
      const hiddenOk = el.app.classList.contains('sidebar-hidden');
      el.toggleSidebarBtn.click();
      assert('sidebarToggleWorks', hiddenOk && !el.app.classList.contains('sidebar-hidden'));

      // Сохраняем финальное состояние на диск перед перезагрузкой
      hideToast();
      state.activeId = state.notes.find((n) => n.html.includes('Купить хлеб')).id;
      renderList();
      loadEditor();
      el.editor.dataset.loadedFor = state.activeId;
      syncCurrentFromEditor();
      const savedOk = await persistNow();
      assert('persistToDiskOk', savedOk);

      sessionStorage.setItem('__smokeExpected', JSON.stringify({
        notes: state.notes.map((n) => ({ id: n.id, html: n.html })),
        activeId: state.activeId
      }));
    } catch (err) {
      errors.push('Exception: ' + (err && err.stack ? err.stack : String(err)));
    }

    return { ok: errors.length === 0, checks, errors };
  };

  window.__NOTES_AFTER_RELOAD__ = () => {
    const expected = JSON.parse(sessionStorage.getItem('__smokeExpected') || '{"notes":[],"activeId":null}');
    const uiRestored = el.editor.dataset.loadedFor === expected.activeId
      && el.editor.innerHTML.includes('Купить хлеб')
      && !!el.editor.querySelector('mark')
      && el.editor.querySelectorAll('.todo').length === 1
      && !!el.editor.querySelector('ul li')
      && state.activeId === expected.activeId;
    return {
      ok: uiRestored,
      uiRestored,
      expected: expected.notes
    };
  };

  init();
})();
