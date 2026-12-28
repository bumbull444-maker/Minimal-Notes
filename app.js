(() => {
  'use strict';

  const STORAGE_KEY = 'minimal-notes-v1';
  const LAYOUT_CACHE_KEY = 'minimal-notes-page-layout';
  const DEFAULT_PAGE_LAYOUT = { left: 40, right: 40, top: 32, width: 1200, position: 'left' };
  const hasDesktop = !!window.notesAPI;
  const urlParams = new URLSearchParams(location.search);
  const isDemoSeed = urlParams.get('demo') === '1';

  function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function normalizePageLayout(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const width = src.width !== undefined && src.width !== null && Number(src.width) === 0
      ? 0
      : clampInt(src.width, 600, 2400, DEFAULT_PAGE_LAYOUT.width);
    return {
      left: clampInt(src.left, 0, 500, DEFAULT_PAGE_LAYOUT.left),
      right: clampInt(src.right, 0, 500, DEFAULT_PAGE_LAYOUT.right),
      top: clampInt(src.top, 0, 200, DEFAULT_PAGE_LAYOUT.top),
      width,
      position: src.position === 'center' || src.position === 'right' ? src.position : 'left'
    };
  }

  function writePageLayoutVars(layout) {
    const s = document.documentElement.style;
    s.setProperty('--page-left', layout.left + 'px');
    s.setProperty('--page-right', layout.right + 'px');
    s.setProperty('--page-top', layout.top + 'px');
    s.setProperty('--page-max-width', layout.width > 0 ? layout.width + 'px' : 'none');
    s.setProperty('--page-ml', layout.position === 'left' ? `min(${layout.left}px, max(0px, calc(100% - 100px)))` : 'auto');
    s.setProperty('--page-mr', layout.position === 'right' ? `min(${layout.right}px, max(0px, calc(100% - 100px)))` : 'auto');
  }

  function readCachedPageLayout() {
    try {
      const raw = localStorage.getItem(LAYOUT_CACHE_KEY);
      if (raw) return normalizePageLayout(JSON.parse(raw));
    } catch (_) {}
    return { ...DEFAULT_PAGE_LAYOUT };
  }

  // Применяем сохранённую тему и поля до первой отрисовки, чтобы не было вспышки и скачка вёрстки.
  try {
    const cachedTheme = localStorage.getItem('minimal-notes-theme');
    if (cachedTheme === 'dark' || cachedTheme === 'light') {
      document.documentElement.dataset.theme = cachedTheme;
    }
    writePageLayoutVars(readCachedPageLayout());
  } catch (_) {}

  const el = {
    app: document.getElementById('app'),
    sidebar: document.getElementById('sidebar'),
    newNoteBtn: document.getElementById('newNoteBtn'),
    searchInput: document.getElementById('searchInput'),
    notesList: document.getElementById('notesList'),
    sidebarFooter: document.getElementById('sidebarFooter'),
    sidebarCount: document.getElementById('sidebarCount'),
    toggleGroupingBtn: document.getElementById('toggleGroupingBtn'),
    newGroupBtn: document.getElementById('newGroupBtn'),
    toggleSidebarBtn: document.getElementById('toggleSidebarBtn'),
    toolbar: document.getElementById('toolbar'),
    editorScroll: document.getElementById('editorScroll'),
    editor: document.getElementById('editor'),
    emptyOverlay: document.getElementById('emptyOverlay'),
    emptyNewBtn: document.getElementById('emptyNewBtn'),
    exportBtn: document.getElementById('exportBtn'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    themeIconMoon: document.getElementById('themeIconMoon'),
    themeIconSun: document.getElementById('themeIconSun'),
    modalBackdrop: document.getElementById('modalBackdrop'),
    modalTitle: document.getElementById('modalTitle'),
    modalInput: document.getElementById('modalInput'),
    modalError: document.getElementById('modalError'),
    modalCancelBtn: document.getElementById('modalCancelBtn'),
    modalOkBtn: document.getElementById('modalOkBtn'),
    saveStatus: document.getElementById('saveStatus'),
    counts: document.getElementById('counts'),
    toast: document.getElementById('toast'),
    toastText: document.getElementById('toastText'),
    toastAction: document.getElementById('toastAction'),
    pageLayoutBtn: document.getElementById('pageLayoutBtn'),
    pageLayoutPopover: document.getElementById('pageLayoutPopover'),
    layoutPosGroup: document.getElementById('layoutPosGroup'),
    layoutLeftRange: document.getElementById('layoutLeftRange'),
    layoutLeftVal: document.getElementById('layoutLeftVal'),
    layoutRightRange: document.getElementById('layoutRightRange'),
    layoutRightVal: document.getElementById('layoutRightVal'),
    layoutTopRange: document.getElementById('layoutTopRange'),
    layoutTopVal: document.getElementById('layoutTopVal'),
    layoutWidthRange: document.getElementById('layoutWidthRange'),
    layoutWidthVal: document.getElementById('layoutWidthVal'),
    layoutFullWidthBtn: document.getElementById('layoutFullWidthBtn'),
    layoutResetBtn: document.getElementById('layoutResetBtn'),
    layoutCloseBtn: document.getElementById('layoutCloseBtn'),
    updateBtn: document.getElementById('updateBtn'),
    updateModalBackdrop: document.getElementById('updateModalBackdrop'),
    updateModalTitle: document.getElementById('updateModalTitle'),
    updateModalBody: document.getElementById('updateModalBody'),
    updateNotes: document.getElementById('updateNotes'),
    updateProgressWrap: document.getElementById('updateProgressWrap'),
    updateProgressFill: document.getElementById('updateProgressFill'),
    updateProgressText: document.getElementById('updateProgressText'),
    updateError: document.getElementById('updateError'),
    updateCloseBtn: document.getElementById('updateCloseBtn'),
    updateActionBtn: document.getElementById('updateActionBtn')
  };

  const initialLayout = readCachedPageLayout();

  const state = {
    notes: [],
    activeId: null,
    search: '',
    groups: [],
    groupingEnabled: false,
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    collapsedGroups: {},
    pageLayout: initialLayout
  };

  let lastNonZeroWidth = initialLayout.width > 0 ? initialLayout.width : DEFAULT_PAGE_LAYOUT.width;

  let saveTimer = null;
  let toastTimer = null;
  let contextMenuEl = null;
  let modalMode = 'create';
  let modalOldName = '';
  let modalOnSuccess = null;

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
    const autoTitle = lines.length ? lines[0].slice(0, 80) : 'Новая заметка';
    const custom = note.title && note.title.trim() ? note.title.trim() : '';
    const rawTitle = custom || autoTitle;
    const title = rawTitle.length >= 80 ? rawTitle.slice(0, 80) + '…' : rawTitle;
    const previewLines = custom ? lines : lines.slice(1);
    const preview = previewLines.join('  ');
    return {
      title,
      preview: preview ? preview.slice(0, 90) : 'Нет дополнительного текста',
      custom: !!custom
    };
  }

  function getSafeTextAlign(node) {
    const allowed = /^(left|right|center|justify)$/i;
    const styleAlign = node.style && node.style.textAlign ? node.style.textAlign.trim().toLowerCase() : '';
    if (allowed.test(styleAlign)) return styleAlign;
    const attrAlign = node.getAttribute('align') || '';
    if (allowed.test(attrAlign.trim())) return attrAlign.trim().toLowerCase();
    return '';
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
      // Из стилей оставляем только безопасное выравнивание — цвета/шрифты из чужих документов
      // не должны ломать ни светлую, ни тёмную тему.
      const align = getSafeTextAlign(node);
      node.removeAttribute('style');
      node.removeAttribute('align');
      if (align && /^(P|DIV|H1|H2|H3|H4|BLOCKQUOTE|PRE|LI|UL|OL)$/.test(node.tagName)) {
        node.style.textAlign = align;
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
        const align = getSafeTextAlign(node);
        for (const attr of [...node.attributes]) {
          if (!(node.tagName === 'A' && attr.name === 'href')) node.removeAttribute(attr.name);
        }
        if (align && /^(P|DIV|H1|H2|H3|LI|BLOCKQUOTE)$/.test(node.tagName)) {
          node.style.textAlign = align;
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

  function buildPayload() {
    return {
      version: 1,
      activeId: state.activeId,
      notes: state.notes,
      groups: [...state.groups],
      groupingEnabled: state.groupingEnabled,
      theme: state.theme,
      pageLayout: { ...state.pageLayout }
    };
  }

  async function persistNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const payload = buildPayload();
    try {
      try {
        localStorage.setItem('minimal-notes-theme', state.theme);
        localStorage.setItem(LAYOUT_CACHE_KEY, JSON.stringify(state.pageLayout));
      } catch (_) {}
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

  function createNote(initialHtml = '', group = '') {
    const now = Date.now();
    const note = {
      id: uid(),
      title: '',
      group: group || '',
      html: initialHtml,
      createdAt: now,
      updatedAt: now
    };
    if (note.group && !state.groups.some((g) => g.toLowerCase() === note.group.toLowerCase())) {
      state.groups.push(note.group);
    }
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

  function buildNoteItem(note) {
    const meta = getNoteMeta(note);
    const item = document.createElement('div');
    item.className = 'note-item' + (note.id === state.activeId ? ' active' : '');
    item.dataset.id = note.id;
    item.setAttribute('role', 'listitem');
    item.tabIndex = 0;
    item.draggable = true;

    const title = document.createElement('div');
    title.className = 'note-title';
    title.textContent = meta.title;
    title.title = meta.title + ' — двойной клик или F2 для переименования';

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
    del.draggable = false;
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteNote(note.id);
    });

    item.append(title, preview, del);
    item.addEventListener('click', () => {
      if (item.querySelector('.note-rename-input')) return;
      selectNote(note.id);
    });
    item.addEventListener('keydown', (e) => {
      if (e.target !== item) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectNote(note.id);
      } else if (e.key === 'F2') {
        e.preventDefault();
        e.stopPropagation();
        startRenameNote(note.id);
      }
    });
    item.addEventListener('dragstart', (e) => {
      if (item.querySelector('.note-rename-input')) {
        e.preventDefault();
        return;
      }
      if (e.dataTransfer) {
        e.dataTransfer.setData('text/plain', note.id);
        e.dataTransfer.effectAllowed = 'move';
      }
    });
    return item;
  }

  function toggleGroupCollapsed(groupName) {
    state.collapsedGroups[groupName] = !state.collapsedGroups[groupName];
    renderList();
  }

  function buildGroupElement(groupName, notes, isSearching) {
    const groupEl = document.createElement('div');
    groupEl.className = 'note-group';
    groupEl.dataset.group = groupName;
    const isCollapsed = !isSearching && !!state.collapsedGroups[groupName];
    groupEl.classList.toggle('collapsed', isCollapsed);

    const header = document.createElement('div');
    header.className = 'group-header';
    header.setAttribute('role', 'button');
    header.tabIndex = 0;
    header.setAttribute('aria-expanded', String(!isCollapsed));

    const chevron = document.createElement('span');
    chevron.className = 'group-chevron';
    chevron.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

    const name = document.createElement('span');
    name.className = 'group-name';
    name.textContent = groupName || 'Без группы';

    const count = document.createElement('span');
    count.className = 'group-count';
    count.textContent = String(notes.length);

    const addBtn = document.createElement('button');
    addBtn.className = 'group-action-btn group-add-note';
    addBtn.type = 'button';
    addBtn.title = 'Новая заметка в этой группе';
    addBtn.setAttribute('aria-label', 'Новая заметка в группе ' + (groupName || 'Без группы'));
    addBtn.textContent = '+';
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      createNote('', groupName);
    });

    header.append(chevron, name, count, addBtn);

    if (groupName) {
      const moreBtn = document.createElement('button');
      moreBtn.className = 'group-action-btn group-more-btn';
      moreBtn.type = 'button';
      moreBtn.title = 'Переименовать или удалить группу';
      moreBtn.setAttribute('aria-label', 'Действия с группой ' + groupName);
      moreBtn.textContent = '⋯';
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = moreBtn.getBoundingClientRect();
        openGroupContextMenu(groupName, r.left, r.bottom + 4);
      });
      header.appendChild(moreBtn);
    }

    header.addEventListener('click', () => toggleGroupCollapsed(groupName));
    header.addEventListener('keydown', (e) => {
      if (e.target !== header) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleGroupCollapsed(groupName);
      } else if (e.key === 'F2' && groupName) {
        e.preventDefault();
        e.stopPropagation();
        openGroupModal('rename', groupName);
      }
    });

    const itemsWrap = document.createElement('div');
    itemsWrap.className = 'group-items';
    itemsWrap.hidden = isCollapsed;
    for (const note of notes) itemsWrap.appendChild(buildNoteItem(note));

    if (!notes.length && groupName) {
      const hint = document.createElement('div');
      hint.className = 'group-empty-hint';
      hint.textContent = 'Перетащите сюда заметку или выберите «Переместить в группу» в меню заметки';
      itemsWrap.appendChild(hint);
    }

    groupEl.addEventListener('dragover', (e) => {
      if (!e.dataTransfer) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      header.classList.add('drag-over');
    });
    groupEl.addEventListener('dragleave', (e) => {
      if (!groupEl.contains(e.relatedTarget)) header.classList.remove('drag-over');
    });
    groupEl.addEventListener('drop', (e) => {
      e.preventDefault();
      header.classList.remove('drag-over');
      const id = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
      if (id && state.notes.some((n) => n.id === id)) assignNoteToGroup(id, groupName);
    });

    groupEl.append(header, itemsWrap);
    return groupEl;
  }

  function renderList() {
    const query = state.search.trim().toLowerCase();
    const isSearching = !!query;
    const sorted = [...state.notes].sort((a, b) => b.updatedAt - a.updatedAt);

    const filtered = sorted.filter((note) => {
      if (!query) return true;
      const meta = getNoteMeta(note);
      const haystack = (meta.title + ' ' + (note.group || '') + ' ' + extractLines(note.html).join(' ')).toLowerCase();
      return haystack.includes(query);
    });

    el.notesList.innerHTML = '';

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = query ? 'Ничего не найдено' : 'Пока нет заметок.\nНажмите «+», чтобы начать.';
      empty.style.whiteSpace = 'pre-line';
      el.notesList.appendChild(empty);
    } else if (!state.groupingEnabled) {
      for (const note of filtered) el.notesList.appendChild(buildNoteItem(note));
    } else {
      const knownLower = new Set(state.groups.map((g) => g.toLowerCase()));
      const extraGroups = [];
      for (const note of state.notes) {
        const g = (note.group || '').trim();
        if (g && !knownLower.has(g.toLowerCase()) && !extraGroups.some((x) => x.toLowerCase() === g.toLowerCase())) {
          extraGroups.push(g);
        }
      }
      const names = [...state.groups, ...extraGroups];
      const shown = new Set();

      for (const groupName of names) {
        const lower = groupName.toLowerCase();
        if (shown.has(lower)) continue;
        shown.add(lower);
        const notes = filtered.filter((n) => (n.group || '').toLowerCase() === lower);
        // Пустую пользовательскую группу показываем (чтобы в неё можно было перетащить заметку), но не при поиске.
        if (!notes.length && (isSearching || !state.groups.some((g) => g.toLowerCase() === lower))) continue;
        el.notesList.appendChild(buildGroupElement(groupName, notes, isSearching));
      }

      const ungrouped = filtered.filter((n) => !(n.group || '').trim());
      if (ungrouped.length || (!filtered.length && !isSearching)) {
        el.notesList.appendChild(buildGroupElement('', ungrouped, isSearching));
      }
    }

    const total = state.notes.length;
    el.sidebarCount.textContent = query
      ? `Найдено: ${filtered.length} из ${total}`
      : `${total} ${plural(total, ['заметка', 'заметки', 'заметок'])}`;
    el.toggleGroupingBtn.classList.toggle('active', state.groupingEnabled);
    el.toggleGroupingBtn.setAttribute('aria-pressed', String(state.groupingEnabled));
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

  const ALIGN_CMDS = {
    left: 'justifyLeft',
    center: 'justifyCenter',
    right: 'justifyRight',
    justify: 'justifyFull'
  };

  function applyAlignCmd(cmd) {
    let prevStyle = false;
    try {
      const val = document.queryCommandValue('styleWithCSS');
      prevStyle = val === true || val === 'true';
    } catch (_) {}
    document.execCommand('styleWithCSS', false, true);
    document.execCommand(cmd, false, null);
    document.execCommand('styleWithCSS', false, prevStyle);
  }

  function setAlignment(mode) {
    const cmd = ALIGN_CMDS[mode];
    if (!cmd || !getActiveNote()) return;
    ensureSelection();
    applyAlignCmd(cmd);
    updateToolbarStates();
    handleEditorInput();
  }

  function clearFormatting() {
    ensureSelection();
    if (closestInEditor('ul') || currentBlockTag() === 'li') {
      if (document.queryCommandState('insertUnorderedList')) document.execCommand('insertUnorderedList');
    }
    if (document.queryCommandState('insertOrderedList')) document.execCommand('insertOrderedList');
    document.execCommand('formatBlock', false, 'p');
    applyAlignCmd('justifyLeft');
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

    let alignState = 'left';
    if (getActiveNote()) {
      const blockEl = closestInEditor('p, h1, h2, h3, blockquote, pre, li, .todo') || el.editor;
      const ta = getComputedStyle(blockEl).textAlign;
      if (ta === 'right' || ta === 'end') alignState = 'right';
      else if (ta === 'center') alignState = 'center';
      else if (ta === 'justify') alignState = 'justify';
    }
    el.toolbar.querySelectorAll('[data-align]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.align === alignState);
    });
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
    const rawTitle = (note.title && note.title.trim()) || extractLines(note.html)[0] || 'заметка';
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

  // ── Тема оформления ────────────────────────────────────────

  function applyTheme(theme, schedulePersist = false) {
    state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = state.theme;
    const isDark = state.theme === 'dark';
    if (el.themeIconMoon) el.themeIconMoon.hidden = isDark;
    if (el.themeIconSun) el.themeIconSun.hidden = !isDark;
    if (el.themeToggleBtn) {
      el.themeToggleBtn.classList.toggle('active', isDark);
      el.themeToggleBtn.setAttribute('aria-pressed', String(isDark));
      el.themeToggleBtn.title = isDark ? 'Светлая тема (Ctrl+Shift+D)' : 'Тёмная тема (Ctrl+Shift+D)';
      el.themeToggleBtn.setAttribute('aria-label', isDark ? 'Включить светлую тему' : 'Включить тёмную тему');
    }
    try { localStorage.setItem('minimal-notes-theme', state.theme); } catch (_) {}
    if (schedulePersist) persistNow();
  }

  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark', true);
  }

  // ── Поля и ширина текста ───────────────────────────────────

  function syncPageLayoutControls() {
    if (!el.layoutLeftRange) return;
    const l = state.pageLayout;
    el.layoutLeftRange.value = String(l.left);
    el.layoutLeftVal.textContent = l.left + ' px';
    el.layoutRightRange.value = String(l.right);
    el.layoutRightVal.textContent = l.right + ' px';
    el.layoutTopRange.value = String(l.top);
    el.layoutTopVal.textContent = l.top + ' px';
    const isFullWidth = l.width === 0;
    el.layoutWidthRange.disabled = isFullWidth;
    el.layoutWidthRange.value = String(isFullWidth ? lastNonZeroWidth : l.width);
    el.layoutWidthVal.textContent = isFullWidth ? 'Во всю ширину' : l.width + ' px';
    el.layoutFullWidthBtn.classList.toggle('active', isFullWidth);
    el.layoutFullWidthBtn.setAttribute('aria-pressed', String(isFullWidth));
    el.layoutPosGroup.querySelectorAll('[data-pos]').forEach((btn) => {
      const active = btn.dataset.pos === l.position;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  function applyPageLayout(patch, persistMode = false) {
    const next = normalizePageLayout({ ...state.pageLayout, ...(patch || {}) });
    state.pageLayout = next;
    if (next.width > 0) lastNonZeroWidth = next.width;
    writePageLayoutVars(next);
    try { localStorage.setItem(LAYOUT_CACHE_KEY, JSON.stringify(next)); } catch (_) {}
    syncPageLayoutControls();
    if (persistMode === 'now' || persistMode === true) persistNow();
    else if (persistMode === 'schedule') scheduleSave();
    return next;
  }

  function positionPageLayoutPopover() {
    if (!el.pageLayoutPopover || el.pageLayoutPopover.hidden || !el.pageLayoutBtn) return;
    const rect = el.pageLayoutBtn.getBoundingClientRect();
    const w = el.pageLayoutPopover.offsetWidth || 300;
    const h = el.pageLayoutPopover.offsetHeight || 440;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.right - w));
    const top = Math.max(8, Math.min(window.innerHeight - h - 8, rect.bottom + 8));
    el.pageLayoutPopover.style.left = Math.round(left) + 'px';
    el.pageLayoutPopover.style.top = Math.round(top) + 'px';
  }

  function openPageLayoutPopover() {
    closeContextMenu();
    syncPageLayoutControls();
    el.pageLayoutPopover.hidden = false;
    el.pageLayoutBtn.classList.add('active');
    el.pageLayoutBtn.setAttribute('aria-expanded', 'true');
    positionPageLayoutPopover();
  }

  function closePageLayoutPopover(save = true) {
    if (!el.pageLayoutPopover || el.pageLayoutPopover.hidden) return;
    el.pageLayoutPopover.hidden = true;
    el.pageLayoutBtn.classList.remove('active');
    el.pageLayoutBtn.setAttribute('aria-expanded', 'false');
    if (save) persistNow();
  }

  function togglePageLayoutPopover() {
    if (el.pageLayoutPopover.hidden) openPageLayoutPopover();
    else closePageLayoutPopover(true);
  }

  // ── Обновление приложения ──────────────────────────────────

  const updateUi = {
    status: 'idle', // idle | checking | uptodate | available | downloading | applying | restarting | error
    info: null,
    error: '',
    progress: { percent: 0, text: '' },
    retryKind: 'check'
  };
  let appVersion = '1.2.0';
  let updateModalSeq = 0;
  let updateNotifiedVersion = null;

  function updateSupported() {
    return hasDesktop && !!(window.notesAPI && window.notesAPI.checkUpdates);
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function formatMbShort(bytes) {
    if (!bytes || bytes <= 0) return '';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' МБ';
  }

  function cleanReleaseNotes(text) {
    return String(text || '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 1600);
  }

  function renderUpdateBtn() {
    if (!updateSupported() || !el.updateBtn) return;
    if (updateUi.status === 'downloading' && el.updateModalBackdrop.hidden) {
      el.updateBtn.textContent = 'Загрузка ' + (updateUi.progress.percent || 0) + '%';
      el.updateBtn.classList.add('has-update');
      el.updateBtn.title = 'Идёт загрузка обновления — нажмите, чтобы открыть окно загрузки';
      return;
    }
    if (updateUi.info && updateUi.info.updateAvailable) {
      el.updateBtn.textContent = 'Доступна v' + updateUi.info.latestVersion;
      el.updateBtn.classList.add('has-update');
      el.updateBtn.title = 'Доступна новая версия v' + updateUi.info.latestVersion + ' — нажмите, чтобы обновить';
      return;
    }
    el.updateBtn.textContent = 'v' + appVersion;
    el.updateBtn.classList.remove('has-update');
    el.updateBtn.title = 'Версия приложения — проверить обновления';
  }

  function renderUpdateModal() {
    if (!el.updateModalBackdrop) return;
    const info = updateUi.info || {};
    const latest = info.latestVersion || '';
    const st = updateUi.status;
    let title = 'Обновление приложения';
    let bodyHtml = '';
    let notesText = '';
    let showProgress = false;
    let actionLabel = '';
    let actionPrimary = true;
    let actionDisabled = false;
    let closeLabel = 'Закрыть';
    let closeDisabled = false;

    if (st === 'checking') {
      title = 'Проверка обновлений';
      bodyHtml = 'Проверяем наличие новой версии на GitHub…';
    } else if (st === 'uptodate') {
      bodyHtml = '<b>У вас установлена последняя версия</b><div class="update-sub">Текущая версия: v' + escapeHtml(appVersion) + '. Новых релизов на GitHub нет.</div>';
      actionLabel = 'Проверить ещё раз';
    } else if (st === 'available') {
      title = 'Доступна новая версия';
      const sizeMb = formatMbShort(info.downloadBytes);
      let modeNote = '';
      if (info.mode === 'source') {
        modeNote = 'Обновление скачается и установится прямо здесь, после чего программа сама перезапустится. Ваши заметки не затрагиваются.';
      } else if (info.mode === 'portable') {
        modeNote = 'Скачается новая портативная версия' + (sizeMb ? ' (' + sizeMb + ')' : '') + ', заменит текущий файл Portable и сразу откроется.';
      } else {
        modeNote = 'Скачается установщик' + (sizeMb ? ' (' + sizeMb + ')' : '') + ' и установит новую версию автоматически. Программа перезапустится сама.';
      }
      bodyHtml = '<b>Доступна версия v' + escapeHtml(latest) + '</b> (у вас v' + escapeHtml(info.currentVersion || appVersion) + ')'
        + '<div class="update-sub">' + escapeHtml(modeNote) + '</div>';
      notesText = cleanReleaseNotes(info.notes);
      actionLabel = 'Обновить до v' + latest;
      closeLabel = 'Позже';
    } else if (st === 'downloading') {
      title = 'Загрузка обновления';
      bodyHtml = 'Скачиваем обновление… Заметки сохраняются автоматически.';
      showProgress = true;
      actionLabel = 'Отмена';
      actionPrimary = false;
      closeLabel = 'Скрыть';
    } else if (st === 'applying') {
      title = 'Установка обновления';
      bodyHtml = 'Сохраняем заметки и устанавливаем новую версию…';
      showProgress = true;
      closeLabel = 'Подождите…';
      closeDisabled = true;
    } else if (st === 'restarting') {
      title = 'Перезапуск приложения';
      bodyHtml = 'Всё готово! «Заметки» перезапускаются на новой версии.';
      closeLabel = 'Перезапуск…';
      closeDisabled = true;
    } else if (st === 'error') {
      bodyHtml = 'Не удалось выполнить операцию с обновлением.';
      actionLabel = 'Повторить';
    }

    el.updateModalTitle.textContent = title;
    el.updateModalBody.innerHTML = bodyHtml;
    el.updateNotes.textContent = notesText;
    el.updateNotes.hidden = !notesText;
    el.updateProgressWrap.hidden = !showProgress;
    const pct = Math.max(0, Math.min(100, Math.round(updateUi.progress.percent || 0)));
    el.updateProgressFill.style.width = pct + '%';
    el.updateProgressText.textContent = updateUi.progress.text || (pct + '%');
    el.updateError.hidden = !updateUi.error || st !== 'error';
    el.updateError.textContent = st === 'error' ? (updateUi.error || 'Неизвестная ошибка') : '';
    el.updateActionBtn.hidden = !actionLabel;
    el.updateActionBtn.textContent = actionLabel || '';
    el.updateActionBtn.disabled = actionDisabled;
    el.updateActionBtn.classList.toggle('primary-btn', actionPrimary);
    el.updateCloseBtn.textContent = closeLabel;
    el.updateCloseBtn.disabled = closeDisabled;
  }

  function openUpdateModal({ autoStart = false } = {}) {
    if (!updateSupported()) return;
    closeContextMenu();
    closePageLayoutPopover(false);
    el.updateModalBackdrop.hidden = false;
    if (autoStart) {
      if (updateUi.info && updateUi.info.updateAvailable) runDownloadAndInstall();
      else runUpdateCheck(true);
      return;
    }
    if (updateUi.status === 'downloading' || updateUi.status === 'applying' || updateUi.status === 'restarting') {
      renderUpdateModal();
      renderUpdateBtn();
      return;
    }
    runUpdateCheck(false);
  }

  function closeUpdateModal() {
    if (updateUi.status === 'applying' || updateUi.status === 'restarting') return;
    el.updateModalBackdrop.hidden = true;
    renderUpdateBtn();
  }

  async function runUpdateCheck(autoContinue) {
    if (!updateSupported()) return;
    const seq = ++updateModalSeq;
    updateUi.status = 'checking';
    updateUi.error = '';
    updateUi.retryKind = 'check';
    renderUpdateModal();
    renderUpdateBtn();
    let res;
    try {
      res = await window.notesAPI.checkUpdates();
    } catch (err) {
      res = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (seq !== updateModalSeq) return;
    if (!res || !res.ok) {
      updateUi.status = 'error';
      updateUi.error = (res && res.error) || 'Не удалось проверить обновления. Проверьте подключение к интернету.';
      updateUi.retryKind = 'check';
      renderUpdateModal();
      renderUpdateBtn();
      return;
    }
    const info = res.info || {};
    appVersion = info.currentVersion || appVersion;
    updateUi.info = info;
    if (info.updateAvailable) {
      updateUi.status = 'available';
      renderUpdateModal();
      renderUpdateBtn();
      if (autoContinue) runDownloadAndInstall();
    } else {
      updateUi.status = 'uptodate';
      renderUpdateModal();
      renderUpdateBtn();
    }
  }

  async function runDownloadAndInstall() {
    if (!updateSupported()) return;
    if (updateUi.status === 'downloading' || updateUi.status === 'applying' || updateUi.status === 'restarting') return;
    const seq = ++updateModalSeq;
    updateUi.status = 'downloading';
    updateUi.error = '';
    updateUi.progress = { percent: 0, text: 'Подготовка загрузки…' };
    updateUi.retryKind = 'download';
    renderUpdateModal();
    renderUpdateBtn();

    let dl;
    try {
      dl = await window.notesAPI.downloadUpdate();
    } catch (err) {
      dl = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (dl && dl.cancelled) {
      updateUi.status = updateUi.info && updateUi.info.updateAvailable ? 'available' : 'idle';
      renderUpdateModal();
      renderUpdateBtn();
      showToast('Загрузка обновления отменена');
      return;
    }
    if (seq !== updateModalSeq) return;
    if (!dl || !dl.ok) {
      if (dl && dl.upToDate) {
        updateUi.status = 'uptodate';
        updateUi.info = { ...(updateUi.info || {}), updateAvailable: false };
      } else {
        updateUi.status = 'error';
        updateUi.error = (dl && dl.error) || 'Не удалось скачать обновление';
        updateUi.retryKind = 'download';
      }
      renderUpdateModal();
      renderUpdateBtn();
      return;
    }

    // Файлы скачаны и проверены — сохраняем заметки на диск до начала установки.
    updateUi.status = 'applying';
    updateUi.progress = { percent: 100, text: 'Файлы загружены. Сохраняем заметки и устанавливаем…' };
    renderUpdateModal();
    renderUpdateBtn();
    syncCurrentFromEditor();
    await persistNow();

    let ap;
    try {
      ap = await window.notesAPI.applyUpdate();
    } catch (err) {
      ap = { ok: false, error: String(err && err.message ? err.message : err) };
    }
    if (seq !== updateModalSeq) return;
    if (!ap || !ap.ok) {
      updateUi.status = 'error';
      updateUi.error = (ap && ap.error) || 'Не удалось установить обновление';
      updateUi.retryKind = 'download';
      renderUpdateModal();
      renderUpdateBtn();
      return;
    }

    updateUi.status = 'restarting';
    renderUpdateModal();
    renderUpdateBtn();
    try {
      if (ap.restartNeeded) await window.notesAPI.restartApp();
      else if (ap.externalInstaller) await window.notesAPI.quitForUpdate();
    } catch (_) {}
  }

  function handleUpdateAction() {
    const st = updateUi.status;
    if (st === 'uptodate') runUpdateCheck(false);
    else if (st === 'available') runDownloadAndInstall();
    else if (st === 'downloading') {
      if (window.notesAPI.cancelUpdateDownload) window.notesAPI.cancelUpdateDownload().catch(() => {});
    } else if (st === 'error') {
      if (updateUi.retryKind === 'download') runDownloadAndInstall();
      else runUpdateCheck(false);
    }
  }

  function initUpdates() {
    if (!updateSupported()) return;
    el.updateBtn.hidden = false;
    el.updateBtn.textContent = 'v' + appVersion;
    if (window.notesAPI.getVersion) {
      window.notesAPI.getVersion().then((v) => {
        if (v) { appVersion = String(v); renderUpdateBtn(); }
      }).catch(() => {});
    }

    el.updateBtn.addEventListener('click', () => openUpdateModal({}));
    el.updateCloseBtn.addEventListener('click', closeUpdateModal);
    el.updateActionBtn.addEventListener('click', handleUpdateAction);
    el.updateModalBackdrop.addEventListener('mousedown', (e) => {
      if (e.target === el.updateModalBackdrop) closeUpdateModal();
    });

    if (window.notesAPI.onUpdateProgress) {
      window.notesAPI.onUpdateProgress((p) => {
        if (updateUi.status !== 'downloading' || !p) return;
        updateUi.progress = p;
        if (!el.updateModalBackdrop.hidden) renderUpdateModal();
        renderUpdateBtn();
      });
    }

    if (window.notesAPI.onUpdateEvent) {
      window.notesAPI.onUpdateEvent((ev) => {
        if (!ev || ev.type !== 'available' || !ev.info) return;
        appVersion = ev.info.currentVersion || appVersion;
        updateUi.info = ev.info;
        renderUpdateBtn();
        if (updateNotifiedVersion !== ev.info.latestVersion) {
          updateNotifiedVersion = ev.info.latestVersion;
          showToast(
            'Доступна новая версия ' + ev.info.latestVersion + ' — можно обновить прямо в приложении',
            'Обновить',
            () => openUpdateModal({ autoStart: true })
          );
        }
      });
    }
  }

  // ── Переименование заметок ─────────────────────────────────

  function renameNote(id, newTitle) {
    const note = state.notes.find((n) => n.id === id);
    if (!note) return false;
    // Пустое имя возвращает автоматический заголовок из первой строки.
    note.title = String(newTitle || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    renderList();
    persistNow();
    return true;
  }

  function startRenameNote(noteId) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note) return;

    const groupKey = note.group || '';
    if (state.groupingEnabled && state.collapsedGroups[groupKey]) {
      state.collapsedGroups[groupKey] = false;
    }
    const currentInDom = [...el.notesList.querySelectorAll('.note-item')].find((it) => it.dataset.id === noteId);
    const matchesSearch = !state.search.trim() || (() => {
      const meta = getNoteMeta(note);
      return (meta.title + ' ' + extractLines(note.html).join(' ')).toLowerCase().includes(state.search.trim().toLowerCase());
    })();
    if (!currentInDom || !matchesSearch) {
      state.search = '';
      el.searchInput.value = '';
      renderList();
    }

    const item = [...el.notesList.querySelectorAll('.note-item')].find((it) => it.dataset.id === noteId);
    if (!item) return;
    const existingInput = item.querySelector('.note-rename-input');
    if (existingInput) {
      existingInput.focus();
      existingInput.select();
      return;
    }

    const titleEl = item.querySelector('.note-title');
    titleEl.hidden = true;
    item.draggable = false;

    const hadCustom = !!(note.title && note.title.trim());
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'note-rename-input';
    input.maxLength = 120;
    input.spellcheck = false;
    input.value = hadCustom ? note.title : getNoteMeta(note).title;
    const initialValue = input.value.trim();
    titleEl.after(input);

    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      if (save) {
        // Если имя не меняли у автозаголовка — оставляем автоназвание, а не закрепляем его вручную.
        const nextTitle = (!hadCustom && input.value.trim() === initialValue) ? '' : input.value;
        renameNote(noteId, nextTitle);
      } else {
        renderList();
      }
      if (noteId === state.activeId) el.editor.focus({ preventScroll: true });
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('input', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));

    input.focus();
    input.select();
  }

  function renameActiveNote() {
    const note = getActiveNote();
    if (!note) {
      showToast('Нет открытой заметки для переименования');
      return;
    }
    startRenameNote(note.id);
  }

  // ── Группы заметок ─────────────────────────────────────────

  function findGroupName(name) {
    const clean = String(name || '').trim();
    return state.groups.find((g) => g.toLowerCase() === clean.toLowerCase()) || null;
  }

  function createGroup(name) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean || findGroupName(clean)) return false;
    state.groups.push(clean);
    renderList();
    persistNow();
    return true;
  }

  function renameGroup(oldName, newName) {
    const idx = state.groups.findIndex((g) => g.toLowerCase() === String(oldName || '').trim().toLowerCase());
    if (idx === -1) return false;
    const clean = String(newName || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) return false;
    const existing = findGroupName(clean);
    if (existing && existing.toLowerCase() !== state.groups[idx].toLowerCase()) return false;

    const prevName = state.groups[idx];
    state.groups[idx] = clean;
    for (const n of state.notes) {
      if ((n.group || '').toLowerCase() === prevName.toLowerCase()) n.group = clean;
    }
    if (state.collapsedGroups[prevName] !== undefined) {
      state.collapsedGroups[clean] = state.collapsedGroups[prevName];
      delete state.collapsedGroups[prevName];
    }
    renderList();
    persistNow();
    return true;
  }

  function deleteGroup(name) {
    const target = String(name || '').trim();
    if (!target) return false;
    state.groups = state.groups.filter((g) => g.toLowerCase() !== target.toLowerCase());
    for (const n of state.notes) {
      if ((n.group || '').toLowerCase() === target.toLowerCase()) n.group = '';
    }
    delete state.collapsedGroups[target];
    renderList();
    persistNow();
    showToast('Группа удалена — заметки сохранены в «Без группы»');
    return true;
  }

  function assignNoteToGroup(noteId, groupName) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note) return false;
    const clean = String(groupName || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (clean && !findGroupName(clean)) state.groups.push(clean);
    note.group = clean;
    if (state.groupingEnabled && clean && state.collapsedGroups[clean]) delete state.collapsedGroups[clean];
    renderList();
    persistNow();
    return true;
  }

  function toggleGrouping() {
    state.groupingEnabled = !state.groupingEnabled;
    renderList();
    persistNow();
  }

  // ── Контекстное меню ───────────────────────────────────────

  function closeContextMenu() {
    if (contextMenuEl) {
      contextMenuEl.remove();
      contextMenuEl = null;
    }
  }

  function positionPopup(node, x, y) {
    node.style.left = '0px';
    node.style.top = '0px';
    const rect = node.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    node.style.left = left + 'px';
    node.style.top = top + 'px';
  }

  function makeMenuItem(label, onClick, opts = {}) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'context-item' + (opts.danger ? ' danger' : '') + (opts.hasSubmenu ? ' has-submenu' : '');
    if (opts.checkable) {
      const check = document.createElement('span');
      check.className = 'context-check';
      check.textContent = opts.checked ? '✓' : '';
      btn.appendChild(check);
    }
    const text = document.createElement('span');
    text.className = 'context-label';
    text.textContent = label;
    btn.appendChild(text);
    if (opts.hasSubmenu) {
      const arrow = document.createElement('span');
      arrow.className = 'context-arrow';
      arrow.textContent = '›';
      btn.appendChild(arrow);
    }
    if (onClick) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeContextMenu();
        onClick();
      });
    }
    return btn;
  }

  function makeMenuSep() {
    const sep = document.createElement('div');
    sep.className = 'context-sep';
    return sep;
  }

  function openNoteContextMenu(noteId, x, y) {
    const note = state.notes.find((n) => n.id === noteId);
    if (!note) return;
    closeContextMenu();
    hideToast();

    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.setAttribute('role', 'menu');
    menu.addEventListener('contextmenu', (e) => e.preventDefault());

    menu.appendChild(makeMenuItem('Переименовать', () => startRenameNote(noteId)));
    if (note.title && note.title.trim()) {
      menu.appendChild(makeMenuItem('Вернуть название из первой строки', () => renameNote(noteId, '')));
    }

    const subItem = makeMenuItem('Переместить в группу', null, { hasSubmenu: true });
    subItem.tabIndex = -1;
    subItem.addEventListener('click', (e) => {
      e.stopPropagation();
      subItem.classList.toggle('open');
    });

    const sub = document.createElement('div');
    sub.className = 'context-submenu';
    sub.appendChild(makeMenuItem('Без группы', () => {
      assignNoteToGroup(noteId, '');
    }, { checkable: true, checked: !(note.group || '') }));
    for (const g of state.groups) {
      sub.appendChild(makeMenuItem(g, () => {
        assignNoteToGroup(noteId, g);
        if (!state.groupingEnabled) {
          showToast('Группа назначена — включите «Группы» внизу списка, чтобы увидеть разделы');
        }
      }, { checkable: true, checked: (note.group || '').toLowerCase() === g.toLowerCase() }));
    }
    sub.appendChild(makeMenuSep());
    sub.appendChild(makeMenuItem('Новая группа…', () => {
      openGroupModal('create', '', (createdName) => {
        if (createdName) {
          assignNoteToGroup(noteId, createdName);
          if (!state.groupingEnabled) {
            showToast('Группа создана — включите «Группы» внизу списка, чтобы увидеть разделы');
          }
        }
      });
    }));
    subItem.appendChild(sub);
    menu.appendChild(subItem);

    menu.appendChild(makeMenuSep());
    menu.appendChild(makeMenuItem('Удалить заметку', () => deleteNote(noteId), { danger: true }));

    document.body.appendChild(menu);
    contextMenuEl = menu;
    positionPopup(menu, x, y);

    const itemRect = subItem.getBoundingClientRect();
    if (itemRect.right + 190 > window.innerWidth) sub.classList.add('submenu-left');
  }

  function openGroupContextMenu(groupName, x, y) {
    closeContextMenu();
    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.setAttribute('role', 'menu');
    menu.addEventListener('contextmenu', (e) => e.preventDefault());

    menu.appendChild(makeMenuItem('Новая заметка здесь', () => createNote('', groupName)));
    if (groupName) {
      menu.appendChild(makeMenuItem('Переименовать группу', () => openGroupModal('rename', groupName)));
      menu.appendChild(makeMenuSep());
      menu.appendChild(makeMenuItem('Удалить группу', () => deleteGroup(groupName), { danger: true }));
    }

    document.body.appendChild(menu);
    contextMenuEl = menu;
    positionPopup(menu, x, y);
  }

  // ── Модальное окно для групп ───────────────────────────────

  function openGroupModal(mode, oldName = '', onSuccess = null) {
    closeContextMenu();
    modalMode = mode;
    modalOldName = oldName;
    modalOnSuccess = onSuccess;
    el.modalTitle.textContent = mode === 'rename' ? 'Переименовать группу' : 'Новая группа';
    el.modalOkBtn.textContent = mode === 'rename' ? 'Переименовать' : 'Создать';
    el.modalInput.value = mode === 'rename' ? oldName : '';
    el.modalError.hidden = true;
    el.modalError.textContent = '';
    el.modalBackdrop.hidden = false;
    setTimeout(() => {
      el.modalInput.focus();
      el.modalInput.select();
    }, 0);
  }

  function closeGroupModal() {
    el.modalBackdrop.hidden = true;
    modalOnSuccess = null;
  }

  function submitGroupModal() {
    const value = el.modalInput.value;
    const ok = modalMode === 'rename' ? renameGroup(modalOldName, value) : createGroup(value);
    if (!ok) {
      el.modalError.textContent = String(value || '').trim()
        ? 'Группа с таким названием уже существует'
        : 'Введите название группы';
      el.modalError.hidden = false;
      el.modalInput.focus();
      return false;
    }
    const clean = String(value).replace(/\s+/g, ' ').trim().slice(0, 60);
    const cb = modalOnSuccess;
    closeGroupModal();
    if (cb) cb(clean);
    return true;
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
    el.toolbar.querySelectorAll('[data-align]').forEach((btn) => {
      btn.addEventListener('click', () => setAlignment(btn.dataset.align));
    });
    el.toolbar.querySelector('[data-action="highlight"]').addEventListener('click', toggleHighlight);
    el.toolbar.querySelector('[data-action="todo"]').addEventListener('click', insertTodoItem);
    el.toolbar.querySelector('[data-action="clear"]').addEventListener('click', clearFormatting);
    el.themeToggleBtn.addEventListener('click', toggleTheme);
    el.toggleGroupingBtn.addEventListener('click', toggleGrouping);
    el.newGroupBtn.addEventListener('click', () => openGroupModal('create'));

    el.pageLayoutBtn.addEventListener('click', togglePageLayoutPopover);
    el.layoutPosGroup.querySelectorAll('[data-pos]').forEach((btn) => {
      btn.addEventListener('click', () => applyPageLayout({ position: btn.dataset.pos }, 'now'));
    });
    const bindLayoutSlider = (input, key) => {
      input.addEventListener('input', () => applyPageLayout({ [key]: Number(input.value) }, 'schedule'));
      input.addEventListener('change', () => { persistNow(); });
    };
    bindLayoutSlider(el.layoutLeftRange, 'left');
    bindLayoutSlider(el.layoutRightRange, 'right');
    bindLayoutSlider(el.layoutTopRange, 'top');
    bindLayoutSlider(el.layoutWidthRange, 'width');
    el.layoutFullWidthBtn.addEventListener('click', () => {
      const nextWidth = state.pageLayout.width === 0 ? lastNonZeroWidth : 0;
      applyPageLayout({ width: nextWidth }, 'now');
    });
    el.layoutResetBtn.addEventListener('click', () => {
      lastNonZeroWidth = DEFAULT_PAGE_LAYOUT.width;
      applyPageLayout({ ...DEFAULT_PAGE_LAYOUT }, 'now');
    });
    el.layoutCloseBtn.addEventListener('click', () => {
      closePageLayoutPopover(true);
      el.editor.focus({ preventScroll: true });
    });

    el.notesList.addEventListener('contextmenu', (e) => {
      const item = e.target.closest('.note-item');
      if (item) {
        e.preventDefault();
        openNoteContextMenu(item.dataset.id, e.clientX, e.clientY);
        return;
      }
      const header = e.target.closest('.group-header');
      if (header) {
        e.preventDefault();
        const groupEl = header.closest('.note-group');
        openGroupContextMenu(groupEl ? groupEl.dataset.group : '', e.clientX, e.clientY);
      }
    });

    el.notesList.addEventListener('dblclick', (e) => {
      if (e.target.closest('.note-rename-input')) return;
      const titleEl = e.target.closest('.note-title');
      if (!titleEl) return;
      const item = titleEl.closest('.note-item');
      if (item) {
        e.preventDefault();
        startRenameNote(item.dataset.id);
      }
    });

    el.modalOkBtn.addEventListener('click', submitGroupModal);
    el.modalCancelBtn.addEventListener('click', closeGroupModal);
    el.modalBackdrop.addEventListener('mousedown', (e) => {
      if (e.target === el.modalBackdrop) closeGroupModal();
    });
    el.modalInput.addEventListener('input', () => { el.modalError.hidden = true; });
    el.modalInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        submitGroupModal();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeGroupModal();
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (contextMenuEl && !contextMenuEl.contains(e.target)) closeContextMenu();
      if (el.pageLayoutPopover && !el.pageLayoutPopover.hidden
          && !el.pageLayoutPopover.contains(e.target)
          && !el.pageLayoutBtn.contains(e.target)) {
        closePageLayoutPopover(true);
      }
    });
    window.addEventListener('blur', closeContextMenu);
    window.addEventListener('resize', () => {
      closeContextMenu();
      positionPageLayoutPopover();
    });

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
      if (e.key === 'Escape') {
        if (el.updateModalBackdrop && !el.updateModalBackdrop.hidden) {
          e.preventDefault();
          closeUpdateModal();
          return;
        }
        if (!el.modalBackdrop.hidden) {
          e.preventDefault();
          closeGroupModal();
          return;
        }
        if (el.pageLayoutPopover && !el.pageLayoutPopover.hidden) {
          e.preventDefault();
          closePageLayoutPopover(true);
          return;
        }
        if (contextMenuEl) {
          e.preventDefault();
          closeContextMenu();
          return;
        }
      }
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const inTextField = !!(targetEl && targetEl.closest('input, textarea, .note-rename-input, .modal-box'));
      if (e.key === 'F2' && !inTextField) {
        e.preventDefault();
        renameActiveNote();
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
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
      // В Electron их перехватывает нативное меню и присылает onMenuAction (без дублирования).
      if (!hasDesktop) {
        if (key === 'n' && !e.shiftKey) {
          e.preventDefault();
          createNote();
        } else if (key === '\\') {
          e.preventDefault();
          toggleSidebar();
        } else if (key === 'e' && e.shiftKey) {
          e.preventDefault();
          exportCurrent();
        } else if (key === 'd' && e.shiftKey) {
          e.preventDefault();
          toggleTheme();
        } else if (key === 'g' && e.shiftKey) {
          e.preventDefault();
          toggleGrouping();
        } else if (key === 'm' && e.shiftKey) {
          e.preventDefault();
          togglePageLayoutPopover();
        } else if (!inTextField && !e.shiftKey && (key === 'l' || key === 'e' || key === 'r' || key === 'j')) {
          e.preventDefault();
          const map = { l: 'left', e: 'center', r: 'right', j: 'justify' };
          setAlignment(map[key]);
        }
      }
    });

    window.addEventListener('beforeunload', () => {
      closeContextMenu();
      syncCurrentFromEditor();
      const payload = buildPayload();
      try {
        localStorage.setItem('minimal-notes-theme', state.theme);
        localStorage.setItem(LAYOUT_CACHE_KEY, JSON.stringify(state.pageLayout));
        if (!hasDesktop) localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch (_) {}
      if (hasDesktop) window.notesAPI.save(payload);
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        closeContextMenu();
        if (saveTimer) {
          syncCurrentFromEditor();
          persistNow();
        }
      }
    });

    if (hasDesktop && window.notesAPI.onMenuAction) {
      window.notesAPI.onMenuAction((action) => {
        if (action === 'note:new') createNote();
        else if (action === 'note:rename') renameActiveNote();
        else if (action === 'note:export') exportCurrent();
        else if (action === 'view:sidebar') toggleSidebar();
        else if (action === 'theme:toggle') toggleTheme();
        else if (action === 'group:toggle') toggleGrouping();
        else if (action === 'format:align-left') setAlignment('left');
        else if (action === 'format:align-center') setAlignment('center');
        else if (action === 'format:align-right') setAlignment('right');
        else if (action === 'format:align-justify') setAlignment('justify');
        else if (action === 'format:margins') togglePageLayoutPopover();
        else if (action === 'app:check-updates') openUpdateModal({});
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
        title: typeof n.title === 'string' ? n.title : '',
        group: typeof n.group === 'string' ? n.group : '',
        html: sanitizeHtml(n.html || ''),
        createdAt: n.createdAt || Date.now(),
        updatedAt: n.updatedAt || Date.now()
      }));
      if (Array.isArray(stored.groups)) {
        for (const g of stored.groups) {
          const clean = String(g || '').trim();
          if (clean && !findGroupName(clean)) state.groups.push(clean);
        }
      }
      for (const n of state.notes) {
        if (n.group && !findGroupName(n.group)) state.groups.push(n.group);
      }
      state.groupingEnabled = stored.groupingEnabled === true;
      state.activeId = stored.activeId && state.notes.some((n) => n.id === stored.activeId)
        ? stored.activeId
        : (state.notes[0] ? state.notes[0].id : null);
      if (state.notes.length) state.notes.sort((a, b) => b.updatedAt - a.updatedAt);
    } else if (isDemoSeed) {
      state.notes = demoNotes().map((n) => ({ title: '', group: '', ...n }));
      state.activeId = state.notes[0].id;
      await persistNow();
    } else {
      const first = { id: uid(), title: '', group: '', html: welcomeHtml(), createdAt: Date.now(), updatedAt: Date.now() };
      state.notes = [first];
      state.activeId = first.id;
      await persistNow();
    }

    applyTheme(stored && (stored.theme === 'dark' || stored.theme === 'light') ? stored.theme : state.theme, false);
    applyPageLayout(stored && stored.pageLayout ? stored.pageLayout : DEFAULT_PAGE_LAYOUT, false);
    bindEvents();
    initUpdates();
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

      // 12. Выравнивание текста, как в Word: отдельные абзацы независимо друг от друга
      const alignNote = createNote('<p>Первая строка листа</p><p>Вторая строка листа</p>');
      await sleep(20);
      const firstP = el.editor.querySelector('p');
      placeCaretAtStart(firstP);
      el.toolbar.querySelector('[data-align="right"]').click();
      assert('alignRightApplied', getComputedStyle(firstP).textAlign === 'right'
        && el.toolbar.querySelector('[data-align="right"]').classList.contains('active')
        && /text-align:\s*right/.test(getActiveNote().html));

      el.toolbar.querySelector('[data-align="center"]').click();
      assert('alignCenterApplied', getComputedStyle(firstP).textAlign === 'center');

      el.toolbar.querySelector('[data-align="justify"]').click();
      assert('alignJustifyApplied', getComputedStyle(firstP).textAlign === 'justify');

      el.toolbar.querySelector('[data-align="left"]').click();
      assert('alignLeftApplied', !el.toolbar.querySelector('[data-align="right"]').classList.contains('active')
        && el.toolbar.querySelector('[data-align="left"]').classList.contains('active'));

      el.toolbar.querySelector('[data-align="right"]').click();
      placeCaretAtStart(el.editor.querySelectorAll('p')[1]);
      el.toolbar.querySelector('[data-align="center"]').click();
      assert('alignIsPerParagraph', getComputedStyle(el.editor.querySelectorAll('p')[0]).textAlign === 'right'
        && getComputedStyle(el.editor.querySelectorAll('p')[1]).textAlign === 'center');
      placeCaretAtStart(el.editor.querySelectorAll('p')[0]);

      // После выравнивания жирный/курсив всё ещё сохраняются тегами, а не style-атрибутом.
      const afterAlignFound = findTextNodeContaining('Вторая строка');
      if (afterAlignFound) setCaretInText(afterAlignFound.node, afterAlignFound.start, afterAlignFound.start + 6);
      runToolbarCommand('bold');
      assert('boldStillWorksAfterAlign', /<b>Втор|<strong>Втор/i.test(getActiveNote().html));
      placeCaretAtStart(el.editor.querySelectorAll('p')[0]);

      assert('sanitizeKeepsOnlySafeAlign', (() => {
        const d = document.createElement('div');
        d.innerHTML = sanitizeHtml('<p style="text-align: center; color: rgb(255, 0, 0); background-color: black;" onclick="alert(1)" align="right">текст</p>');
        const p = d.querySelector('p');
        return p.style.textAlign === 'center' && !p.style.color && !p.style.backgroundColor && !p.hasAttribute('align') && !p.hasAttribute('onclick');
      })());

      // 13. Ручное название заметки не затирается первой строкой текста
      const autoTitleBefore = getNoteMeta(alignNote).title;
      startRenameNote(alignNote.id);
      const renameInput = el.notesList.querySelector('.note-item[data-id="' + alignNote.id + '"] .note-rename-input');
      assert('renameInputOpens', !!renameInput && renameInput.value === autoTitleBefore);
      renameInput.value = 'Отчёт за декабрь';
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await sleep(10);
      const renamedItem = el.notesList.querySelector('.note-item[data-id="' + alignNote.id + '"] .note-title');
      assert('manualRenameShownInList', !!renamedItem && renamedItem.textContent === 'Отчёт за декабрь' && alignNote.title === 'Отчёт за декабрь');

      placeCaretAtStart(el.editor.querySelector('p'));
      document.execCommand('insertText', false, 'Новое начало ');
      handleEditorInput();
      assert('manualTitleSurvivesFirstLineEdit', getNoteMeta(alignNote).title === 'Отчёт за декабрь'
        && extractLines(alignNote.html)[0].startsWith('Новое начало')
        && getComputedStyle(el.editor.querySelector('p')).textAlign === 'right');

      renameNote(alignNote.id, '');
      assert('emptyTitleRestoresAuto', getNoteMeta(alignNote).title.startsWith('Новое начало'));
      renameNote(alignNote.id, 'Отчёт за декабрь');

      // 14. Группировка с включением/выключением и управлением группами
      assert('groupingOffByDefaultShowsFlatList', state.groupingEnabled === false && el.notesList.querySelectorAll('.note-group').length === 0);

      el.toggleGroupingBtn.click();
      assert('groupingToggleOnRendersGroups', state.groupingEnabled === true
        && el.toggleGroupingBtn.getAttribute('aria-pressed') === 'true'
        && el.notesList.querySelectorAll('.note-group').length >= 1);

      el.newGroupBtn.click();
      await sleep(20);
      assert('groupModalOpens', !el.modalBackdrop.hidden);
      el.modalInput.value = 'Работа';
      el.modalOkBtn.click();
      assert('groupCreatedFromModal', el.modalBackdrop.hidden && state.groups.includes('Работа')
        && !!el.notesList.querySelector('.note-group[data-group="Работа"]'));

      el.newGroupBtn.click();
      await sleep(20);
      el.modalInput.value = 'работа';
      el.modalOkBtn.click();
      assert('duplicateGroupRejected', !el.modalBackdrop.hidden && !el.modalError.hidden
        && state.groups.filter((g) => g.toLowerCase() === 'работа').length === 1);
      el.modalCancelBtn.click();
      assert('groupModalCancelCloses', el.modalBackdrop.hidden);

      assignNoteToGroup(alignNote.id, 'Работа');
      const inGroupItem = el.notesList.querySelector('.note-group[data-group="Работа"] .note-item[data-id="' + alignNote.id + '"]');
      assert('noteAssignedToGroupShownInside', !!inGroupItem && alignNote.group === 'Работа');

      const workGroupEl = el.notesList.querySelector('.note-group[data-group="Работа"]');
      workGroupEl.querySelector('.group-header').click();
      const collapsedNow = el.notesList.querySelector('.note-group[data-group="Работа"]').classList.contains('collapsed');
      el.notesList.querySelector('.note-group[data-group="Работа"] .group-header').click();
      assert('groupCollapseToggles', collapsedNow && !el.notesList.querySelector('.note-group[data-group="Работа"]').classList.contains('collapsed'));

      createGroup('Временная');
      renameGroup('Временная', 'Проекты');
      const otherNote = state.notes.find((n) => n.id !== alignNote.id);
      const countBeforeGroupDelete = state.notes.length;
      assignNoteToGroup(otherNote.id, 'Проекты');
      deleteGroup('Проекты');
      assert('renameAndDeleteGroupSafeForNotes',
        !state.groups.includes('Временная') && !state.groups.includes('Проекты')
        && state.notes.length === countBeforeGroupDelete
        && state.notes.every((n) => n.group !== 'Проекты'));

      // Поиск работает и в сгруппированном режиме
      el.searchInput.value = 'Отчёт за декабрь';
      el.searchInput.dispatchEvent(new Event('input', { bubbles: true }));
      assert('searchWorksWhenGrouped', el.notesList.querySelectorAll('.note-item').length === 1
        && !!el.notesList.querySelector('.note-group[data-group="Работа"] .note-item'));
      el.searchInput.value = '';
      el.searchInput.dispatchEvent(new Event('input', { bubbles: true }));

      const ctxTarget = el.notesList.querySelector('.note-item[data-id="' + alignNote.id + '"]');
      ctxTarget.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 120 }));
      assert('contextMenuOpensOnRightClick', !!document.querySelector('.context-menu'));
      closeContextMenu();
      assert('contextMenuCloses', !document.querySelector('.context-menu'));

      el.toggleGroupingBtn.click();
      assert('groupingOffRestoresFlatListKeepingMembership',
        state.groupingEnabled === false
        && el.notesList.querySelectorAll('.note-group').length === 0
        && el.notesList.querySelectorAll('.note-item').length === state.notes.length
        && alignNote.group === 'Работа');

      el.toggleGroupingBtn.click();
      assert('groupingReenabled', state.groupingEnabled === true && el.notesList.querySelectorAll('.note-group').length >= 2);

      // 15. Тёмная тема: включение/выключение, читаемость и сохранение выбора
      const contrastRatio = (fg, bg) => {
        const lum = (rgb) => {
          const nums = rgb.match(/\d+(?:\.\d+)?/g).slice(0, 3).map((v) => Number(v) / 255)
            .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
          return 0.2126 * nums[0] + 0.7152 * nums[1] + 0.0722 * nums[2];
        };
        const l1 = lum(fg), l2 = lum(bg);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const mainBg = () => getComputedStyle(document.querySelector('.main')).backgroundColor;
      const lightBgBefore = mainBg();
      assert('lightThemeIsDefaultInFreshSession', state.theme === 'light' && lightBgBefore === 'rgb(252, 252, 250)');

      el.themeToggleBtn.click();
      await sleep(160);
      const darkMainBg = mainBg();
      const darkEditorColor = getComputedStyle(el.editor).color;
      const darkSidebarBg = getComputedStyle(el.sidebar).backgroundColor;
      const activePreviewColor = getComputedStyle(el.notesList.querySelector('.note-item.active .note-preview')).color;
      assert('darkThemeAppliesColors', state.theme === 'dark'
        && document.documentElement.dataset.theme === 'dark'
        && el.themeToggleBtn.getAttribute('aria-pressed') === 'true'
        && !el.themeIconSun.hidden && el.themeIconMoon.hidden
        && darkMainBg === 'rgb(31, 31, 30)'
        && darkSidebarBg === 'rgb(24, 24, 23)'
        && darkMainBg !== lightBgBefore);
      assert('darkThemeTextContrastReadable', contrastRatio(darkEditorColor, darkMainBg) >= 10
        && contrastRatio(activePreviewColor, darkSidebarBg) >= 4.5);

      el.themeToggleBtn.click();
      assert('lightThemeRestoredOnToggleOff', state.theme === 'light'
        && document.documentElement.dataset.theme === 'light'
        && el.themeToggleBtn.getAttribute('aria-pressed') === 'false'
        && mainBg() === lightBgBefore
        && localStorage.getItem('minimal-notes-theme') === 'light');

      // Оставляем тёмную тему включённой перед перезагрузкой — проверим восстановление с диска.
      el.themeToggleBtn.click();
      await sleep(160);
      assert('darkThemeReadyForReloadPersistence', state.theme === 'dark' && mainBg() === darkMainBg);

      // 16. Поля и положение текста на странице: слева по умолчанию даже на широком окне + настройка
      const innerEl = document.querySelector('.editor-inner');
      const measureGaps = () => {
        const ir = innerEl.getBoundingClientRect();
        const sr = el.editorScroll.getBoundingClientRect();
        const contentLeft = sr.left + el.editorScroll.clientLeft;
        const contentW = el.editorScroll.clientWidth;
        const cs = getComputedStyle(innerEl);
        return {
          leftGap: ir.left - contentLeft,
          rightGap: (contentLeft + contentW) - ir.right,
          topPad: parseFloat(cs.paddingTop) || 0,
          innerWidth: ir.width,
          contentW,
          maxWidth: cs.maxWidth
        };
      };

      applyPageLayout({ ...DEFAULT_PAGE_LAYOUT }, false);
      let g = measureGaps();
      assert('layoutDefaultIsLeftPosition', state.pageLayout.position === 'left'
        && state.pageLayout.left === 40 && state.pageLayout.width === 1200
        && Math.abs(g.leftGap - 40) <= 1);
      assert('layoutDefaultRespectsWidthAndMargins', Math.abs(g.innerWidth - Math.min(1200, g.contentW - 80)) <= 2);
      if (g.contentW > 1320) {
        const centerLeftGap = (g.contentW - Math.min(1200, g.contentW - 80)) / 2;
        assert('layoutWideWindowDoesNotCenterText', g.leftGap < 60 && g.leftGap < centerLeftGap - 30
          && Math.abs(g.innerWidth - 1200) <= 1);
      }

      // Кнопка «Поля» видна справа на панели и не обрезана горизонтальной прокруткой тулбара
      const tRect = el.toolbar.getBoundingClientRect();
      const btnRect = el.pageLayoutBtn.getBoundingClientRect();
      const themeRect = el.themeToggleBtn.getBoundingClientRect();
      assert('pageLayoutBtnVisibleWithoutToolbarOverflow',
        el.toolbar.scrollWidth <= el.toolbar.clientWidth + 1
        && btnRect.width > 0 && btnRect.left >= tRect.left && btnRect.right <= tRect.right + 1
        && themeRect.right <= tRect.right + 1);

      el.pageLayoutBtn.click();
      await sleep(20);
      const popRect = el.pageLayoutPopover.getBoundingClientRect();
      assert('layoutPopoverOpensInsideViewport', !el.pageLayoutPopover.hidden
        && el.pageLayoutBtn.getAttribute('aria-expanded') === 'true'
        && el.pageLayoutBtn.classList.contains('active')
        && popRect.left >= 0 && popRect.right <= window.innerWidth + 1
        && popRect.top >= 0 && popRect.bottom <= window.innerHeight + 1);

      el.layoutPosGroup.querySelector('[data-pos="center"]').click();
      await sleep(20);
      g = measureGaps();
      assert('layoutPositionCenterCentersColumn', state.pageLayout.position === 'center'
        && Math.abs(g.leftGap - g.rightGap) <= 2 && !el.pageLayoutPopover.hidden);

      el.layoutPosGroup.querySelector('[data-pos="right"]').click();
      el.layoutRightRange.value = '120';
      el.layoutRightRange.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(20);
      g = measureGaps();
      assert('layoutRightPositionAndSliderWork', state.pageLayout.position === 'right'
        && state.pageLayout.right === 120 && Math.abs(g.rightGap - 120) <= 1
        && el.layoutRightVal.textContent === '120 px');

      el.layoutPosGroup.querySelector('[data-pos="left"]').click();
      el.layoutLeftRange.value = '96';
      el.layoutLeftRange.dispatchEvent(new Event('input', { bubbles: true }));
      el.layoutTopRange.value = '64';
      el.layoutTopRange.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(20);
      g = measureGaps();
      assert('layoutLeftAndTopSlidersWork', state.pageLayout.left === 96 && state.pageLayout.top === 64
        && Math.abs(g.leftGap - 96) <= 1 && Math.abs(g.topPad - 64) <= 1
        && el.layoutLeftVal.textContent === '96 px' && el.layoutTopVal.textContent === '64 px');

      el.layoutWidthRange.value = '760';
      el.layoutWidthRange.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(20);
      g = measureGaps();
      assert('layoutWidthSliderWorks', state.pageLayout.width === 760
        && Math.abs(g.innerWidth - Math.min(760, g.contentW - 96 - 120)) <= 2
        && el.layoutWidthVal.textContent === '760 px');

      el.layoutFullWidthBtn.click();
      await sleep(20);
      g = measureGaps();
      assert('layoutFullWidthButtonRemovesMaxWidth', state.pageLayout.width === 0
        && g.maxWidth === 'none' && el.layoutWidthRange.disabled
        && Math.abs(g.innerWidth - (g.contentW - 96 - 120)) <= 2);

      el.layoutFullWidthBtn.click();
      await sleep(20);
      assert('layoutFullWidthToggleRestoresPreviousWidth', state.pageLayout.width === 760
        && !el.layoutWidthRange.disabled);

      el.layoutResetBtn.click();
      await sleep(20);
      g = measureGaps();
      assert('layoutResetButtonRestoresDefaults', state.pageLayout.left === 40 && state.pageLayout.right === 40
        && state.pageLayout.top === 32 && state.pageLayout.width === 1200 && state.pageLayout.position === 'left'
        && el.layoutLeftRange.value === '40' && Math.abs(g.leftGap - 40) <= 1);

      // Закрытие по Escape и открытие/закрытие по клику вне окна
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      assert('layoutPopoverClosesOnEscape', el.pageLayoutPopover.hidden
        && el.pageLayoutBtn.getAttribute('aria-expanded') === 'false');

      el.pageLayoutBtn.click();
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      assert('layoutPopoverClosesOnOutsideClick', el.pageLayoutPopover.hidden);

      // В браузере Ctrl+Shift+M работает напрямую (в Electron это делает пункт меню «Формат»)
      if (!hasDesktop) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        const openedByKey = !el.pageLayoutPopover.hidden;
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        assert('layoutShortcutCtrlShiftMInBrowser', openedByKey && el.pageLayoutPopover.hidden);
      }

      // Оставляем отличительные пользовательские поля для проверки сохранения после перезагрузки
      applyPageLayout({ left: 56, right: 72, top: 48, width: 680, position: 'left' }, false);

      // 17. Обновления: IPC-мост, кнопка версии и экран состояний окна обновления (без сетевых вызовов)
      if (hasDesktop && window.notesAPI.checkUpdates) {
        const ver = await window.notesAPI.getVersion();
        assert('appVersionIpcWorks', typeof ver === 'string' && /^\d+\.\d+\.\d+$/.test(ver));
        assert('updateBridgeMethodsExist', ['checkUpdates', 'downloadUpdate', 'applyUpdate', 'cancelUpdateDownload', 'restartApp', 'quitForUpdate', 'onUpdateProgress', 'onUpdateEvent']
          .every((k) => typeof window.notesAPI[k] === 'function'));
        await sleep(20);
        assert('updateVersionButtonVisible', !el.updateBtn.hidden && el.updateBtn.textContent === 'v' + ver);
      }

      updateUi.info = {
        currentVersion: '1.2.0',
        latestVersion: '9.9.9',
        mode: 'source',
        notes: 'Новые поля и встроенные обновления',
        updateAvailable: true,
        downloadBytes: 250000
      };
      updateUi.status = 'available';
      updateUi.error = '';
      el.updateModalBackdrop.hidden = false;
      renderUpdateModal();
      assert('updateModalAvailableStateRenders', el.updateModalTitle.textContent.includes('Доступна')
        && el.updateModalBody.textContent.includes('9.9.9')
        && !el.updateActionBtn.hidden && el.updateActionBtn.textContent.includes('9.9.9')
        && !el.updateNotes.hidden && el.updateNotes.textContent.includes('Новые поля'));

      updateUi.status = 'downloading';
      updateUi.progress = { percent: 42, text: 'Скачивание обновления… 42%' };
      renderUpdateModal();
      assert('updateModalProgressAndCancelRender', !el.updateProgressWrap.hidden
        && el.updateProgressFill.style.width === '42%'
        && el.updateActionBtn.textContent === 'Отмена' && !el.updateActionBtn.classList.contains('primary-btn')
        && !el.updateCloseBtn.disabled);

      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      renderUpdateBtn();
      assert('escapeHidesUpdateModalWithoutLosingDownload', el.updateModalBackdrop.hidden
        && updateUi.status === 'downloading'
        && (!hasDesktop || el.updateBtn.textContent.includes('42%')));

      updateUi.status = 'idle';
      updateUi.info = null;
      el.updateModalBackdrop.hidden = true;
      renderUpdateBtn();
      assert('updateUiCleanlyResetAfterTest', el.updateModalBackdrop.hidden
        && (hasDesktop ? el.updateBtn.textContent === 'v' + appVersion && !el.updateBtn.classList.contains('has-update') : el.updateBtn.hidden));

      // Сохраняем финальное состояние на диск перед перезагрузкой
      hideToast();
      closeContextMenu();
      state.activeId = alignNote.id;
      renderList();
      loadEditor();
      el.editor.dataset.loadedFor = state.activeId;
      updateToolbarStates();
      syncCurrentFromEditor();
      const savedOk = await persistNow();
      assert('persistToDiskOk', savedOk);

      sessionStorage.setItem('__smokeExpected', JSON.stringify({
        notes: state.notes.map((n) => ({ id: n.id, html: n.html })),
        activeId: state.activeId,
        theme: state.theme,
        groupingEnabled: state.groupingEnabled,
        customTitle: alignNote.title,
        groupName: alignNote.group,
        pageLayout: { ...state.pageLayout }
      }));
    } catch (err) {
      errors.push('Exception: ' + (err && err.stack ? err.stack : String(err)));
    }

    return { ok: errors.length === 0, checks, errors };
  };

  window.__NOTES_AFTER_RELOAD__ = () => {
    const expected = JSON.parse(sessionStorage.getItem('__smokeExpected') || '{"notes":[],"activeId":null}');
    const activeNote = getActiveNote();
    const paragraphs = el.editor.querySelectorAll('p');
    const firstP = paragraphs[0] || null;
    const secondP = paragraphs[1] || null;
    const activeTitleEl = el.notesList.querySelector('.note-item.active .note-title');
    const expL = expected.pageLayout || DEFAULT_PAGE_LAYOUT;
    const ir = document.querySelector('.editor-inner').getBoundingClientRect();
    const sr = el.editorScroll.getBoundingClientRect();
    const contentLeft = sr.left + el.editorScroll.clientLeft;
    const contentW = el.editorScroll.clientWidth;
    const leftGap = ir.left - contentLeft;
    const rightGap = (contentLeft + contentW) - ir.right;
    const expLeftGap = expL.position === 'left' ? expL.left : expL.position === 'right' ? contentW - expL.right - expL.width : (contentW - expL.width) / 2;

    const uiChecks = {
      baseContentRestored: el.editor.dataset.loadedFor === expected.activeId
        && state.activeId === expected.activeId
        && state.notes.length === expected.notes.length
        && state.notes.some((n) => n.html.includes('Купить хлеб') && n.html.includes('<mark>') && n.html.includes('<ul>')),
      manualTitleRestored: !!activeNote && activeNote.title === expected.customTitle
        && !!activeTitleEl && activeTitleEl.textContent === expected.customTitle,
      groupingStateRestored: state.groupingEnabled === expected.groupingEnabled
        && el.toggleGroupingBtn.getAttribute('aria-pressed') === String(expected.groupingEnabled)
        && el.notesList.querySelectorAll('.note-group').length >= 2
        && !!activeNote && activeNote.group === expected.groupName
        && !!el.notesList.querySelector('.note-group[data-group="' + expected.groupName + '"] .note-item.active'),
      alignmentRestored: !!activeNote && !!firstP && !!secondP
        && getComputedStyle(firstP).textAlign === 'right'
        && getComputedStyle(secondP).textAlign === 'center'
        && /text-align:\s*right/.test(activeNote.html),
      themeRestored: state.theme === expected.theme
        && document.documentElement.dataset.theme === expected.theme
        && getComputedStyle(document.querySelector('.main')).backgroundColor === 'rgb(31, 31, 30)'
        && el.themeToggleBtn.getAttribute('aria-pressed') === 'true',
      pageLayoutRestored: !!state.pageLayout
        && state.pageLayout.left === expL.left
        && state.pageLayout.right === expL.right
        && state.pageLayout.top === expL.top
        && state.pageLayout.width === expL.width
        && state.pageLayout.position === expL.position
        && Math.abs(leftGap - expLeftGap) <= 2
        && Math.abs(ir.width - Math.min(expL.width, contentW - expL.left - expL.right)) <= 2
        && Math.abs(rightGap - (contentW - leftGap - ir.width)) <= 2
        && Math.abs((parseFloat(getComputedStyle(document.querySelector('.editor-inner')).paddingTop) || 0) - expL.top) <= 1
        && JSON.parse(localStorage.getItem('minimal-notes-page-layout') || '{}').left === expL.left
    };
    const uiRestored = Object.values(uiChecks).every(Boolean);
    return {
      ok: uiRestored,
      uiRestored,
      uiChecks,
      layoutMetrics: { leftGap: Math.round(leftGap * 10) / 10, rightGap: Math.round(rightGap * 10) / 10, width: Math.round(ir.width * 10) / 10, contentW },
      expected: expected.notes,
      expectedTheme: expected.theme,
      expectedGrouping: expected.groupingEnabled,
      expectedLayout: expL,
      expectedActiveMeta: { id: expected.activeId, title: expected.customTitle, group: expected.groupName }
    };
  };

  init();
})();
