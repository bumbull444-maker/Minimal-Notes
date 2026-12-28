const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdater } = require('./updater');

const isSmokeTest = process.argv.includes('--smoke-test');
const isScreenshot = process.argv.includes('--screenshot');

// Тестовые и демо-режимы работают во временной папке и не трогают настоящие заметки пользователя.
const dataDirArg = process.argv.find((a) => a.startsWith('--user-data-dir='));
const customDataDir = dataDirArg ? dataDirArg.slice('--user-data-dir='.length) : process.env.NOTES_USER_DATA_DIR;
if (customDataDir) {
  app.setPath('userData', path.resolve(customDataDir));
} else if (isSmokeTest || isScreenshot) {
  const tag = isSmokeTest ? 'minimal-notes-smoke' : 'minimal-notes-shot';
  app.setPath('userData', path.join(os.tmpdir(), `${tag}-${process.pid}`));
} else {
  // Папка данных фиксирована: установленная версия, Portable.exe и npm start
  // открывают одни и те же заметки независимо от productName.
  app.setPath('userData', path.join(app.getPath('appData'), 'minimal-notes'));
}

const notesFile = () => path.join(app.getPath('userData'), 'notes.json');

function getInitialBackground() {
  try {
    if (fs.existsSync(notesFile())) {
      const data = JSON.parse(fs.readFileSync(notesFile(), 'utf8'));
      if (data && data.theme === 'dark') return '#1f1f1e';
    }
  } catch (_) {}
  return '#fcfcfa';
}

let mainWindow = null;
let lastState = null;

const updater = createUpdater({
  app,
  ipcMain,
  getWindow: () => mainWindow,
  modeOverride: process.env.NOTES_UPDATE_MODE || undefined
});
updater.registerIpc();

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 720,
    minWidth: 680,
    minHeight: 440,
    title: 'Заметки',
    icon: path.join(__dirname, 'icon.ico'),
    backgroundColor: getInitialBackground(),
    autoHideMenuBar: true,
    show: !isSmokeTest && !isScreenshot && process.env.NOTES_HIDDEN !== '1',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const loadOptions = isScreenshot ? { query: { demo: '1' } } : undefined;
  mainWindow.loadFile(path.join(__dirname, 'index.html'), loadOptions);
  mainWindow.on('closed', () => {
    updater.cancelActive();
    mainWindow = null;
  });

  mainWindow.webContents.on('console-message', (event) => {
    const message = typeof event === 'object' ? event.message : arguments[1];
    const level = typeof event === 'object' ? event.level : arguments[2];
    if (level === 3 || level === 'error') {
      console.error('[renderer]', message);
    }
  });

  if (isSmokeTest) {
    mainWindow.webContents.on('did-finish-load', async () => {
      // Первая загрузка запускает тесты; после перезагрузки страницы проверяем сохранность на диске.
      const url = new URL(mainWindow.webContents.getURL());
      if (url.searchParams.get('reloaded') === '1') {
        try {
          await mainWindow.webContents.executeJavaScript(
            'new Promise((resolve) => { const check = () => window.__NOTES_READY__ ? resolve(true) : setTimeout(check, 30); check(); })'
          );
          // Разворачиваем содержимое до 1920×1080 (имитация полноэкранного режима) и проверяем поля после перезапуска.
          mainWindow.setContentSize(1920, 1080);
          await new Promise((r) => setTimeout(r, 150));
          const check = await mainWindow.webContents.executeJavaScript('window.__NOTES_AFTER_RELOAD__()');
          const onDisk = JSON.parse(fs.readFileSync(notesFile(), 'utf8'));
          const expected = check.expected || [];
          const diskNotes = Array.isArray(onDisk.notes) ? onDisk.notes : [];
          check.diskExact = diskNotes.length === expected.length
            && expected.every((exp) => diskNotes.some((n) => n.id === exp.id && n.html === exp.html));
          check.themeExact = onDisk.theme === check.expectedTheme && onDisk.groupingEnabled === check.expectedGrouping;
          const meta = check.expectedActiveMeta;
          const metaNote = meta ? diskNotes.find((n) => n.id === meta.id) : null;
          check.metaExact = !!metaNote && metaNote.title === meta.title && metaNote.group === meta.group;
          const expL = check.expectedLayout;
          const diskL = onDisk.pageLayout;
          check.layoutDiskExact = !!diskL && !!expL && ['left', 'right', 'top', 'width', 'position'].every((k) => diskL[k] === expL[k]);
          delete check.expected;
          delete check.expectedTheme;
          delete check.expectedGrouping;
          delete check.expectedActiveMeta;
          delete check.expectedLayout;
          check.ok = check.ok && check.metaExact && check.layoutDiskExact;
          check.ok = check.ok && check.uiRestored && check.diskExact && check.themeExact;
          reportSmoke('SMOKE_RESULT:' + JSON.stringify(check), check.ok ? 0 : 1);
        } catch (err) {
          reportSmoke('SMOKE_RELOAD_ERROR:' + String(err && err.stack ? err.stack : err), 1);
        }
        return;
      }
      try {
        await mainWindow.webContents.executeJavaScript(
          'new Promise((resolve) => { const check = () => window.__NOTES_READY__ ? resolve(true) : setTimeout(check, 30); check(); })'
        );
        // Широкое окно (как развёрнутый / полноэкранный режим Full HD), чтобы проверить, что текст не висит по центру.
        mainWindow.setContentSize(1920, 1080);
        await new Promise((r) => setTimeout(r, 150));
        const result = await mainWindow.webContents.executeJavaScript('window.__NOTES_SMOKE__()');
        if (!result.ok) {
          reportSmoke('SMOKE_RESULT:' + JSON.stringify(result), 1);
          return;
        }
        // Перезагружаем интерфейс, чтобы проверить реальное восстановление из файла на диске.
        mainWindow.loadFile(path.join(__dirname, 'index.html'), { query: { reloaded: '1' } });
      } catch (err) {
        reportSmoke('SMOKE_ERROR:' + String(err && err.stack ? err.stack : err), 1);
      }
    });
  }

  // Служебная проверка после автоперезапуска при обновлении: записать версию процесса и выйти.
  const reportArg = process.argv.find((a) => a.startsWith('--report-version-to='));
  if (reportArg && !isSmokeTest) {
    const target = reportArg.slice('--report-version-to='.length);
    mainWindow.webContents.on('did-finish-load', async () => {
      try {
        await mainWindow.webContents.executeJavaScript(
          'new Promise((resolve) => { const check = () => window.__NOTES_READY__ ? resolve(true) : setTimeout(check, 30); check(); })'
        );
        const notesOnDisk = fs.existsSync(notesFile()) ? JSON.parse(fs.readFileSync(notesFile(), 'utf8')) : { notes: [] };
        fs.writeFileSync(target, JSON.stringify({
          ok: true,
          version: app.getVersion(),
          pid: process.pid,
          isPackaged: app.isPackaged,
          notesCount: Array.isArray(notesOnDisk.notes) ? notesOnDisk.notes.length : 0,
          theme: notesOnDisk.theme || null,
          pageLayout: notesOnDisk.pageLayout || null
        }), 'utf8');
        cleanupTempAndExit(0);
      } catch (err) {
        try { fs.writeFileSync(target, JSON.stringify({ ok: false, error: String(err) }), 'utf8'); } catch (_) {}
        cleanupTempAndExit(1);
      }
    });
  }

  if (isScreenshot) {
    mainWindow.webContents.on('did-finish-load', async () => {
      try {
        await mainWindow.webContents.executeJavaScript(
          'new Promise((resolve) => { const check = () => window.__NOTES_READY__ ? resolve(true) : setTimeout(check, 30); check(); })'
        );
        await new Promise((r) => setTimeout(r, 350));
        const image = await mainWindow.webContents.capturePage();
        const out = process.argv[process.argv.indexOf('--screenshot') + 1];
        const target = out && !out.startsWith('--') ? out : path.join(__dirname, 'screenshot.png');
        fs.writeFileSync(target, image.toPNG());
        console.log('SCREENSHOT_SAVED:' + target);
        cleanupTempAndExit(0);
      } catch (err) {
        console.error('SCREENSHOT_ERROR:', err);
        cleanupTempAndExit(1);
      }
    });
  }
}

function cleanupTempAndExit(code) {
  try {
    fs.rmSync(app.getPath('userData'), { recursive: true, force: true });
  } catch (_) {}
  app.exit(code);
  // Страховка, если Chromium задерживает выход.
  setTimeout(() => process.exit(code), 1500).unref();
}

function reportSmoke(line, code) {
  try { console.log(line); } catch (_) {}
  try {
    const arg = process.argv.find((a) => a.startsWith('--smoke-out='));
    const target = arg ? arg.slice('--smoke-out='.length) : process.env.NOTES_SMOKE_OUT;
    if (target) fs.writeFileSync(target, line + '\n', 'utf8');
  } catch (_) {}
  cleanupTempAndExit(code);
}

if (isSmokeTest) {
  setTimeout(() => {
    reportSmoke('SMOKE_TIMEOUT:Превышен лимит времени автотеста (45 с)', 2);
  }, 45000).unref();
}

function buildMenu() {
  const send = (action) => () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:action', action);
  };

  const template = [
    {
      label: 'Файл',
      submenu: [
        { label: 'Новая заметка', accelerator: 'CmdOrCtrl+N', click: send('note:new') },
        { label: 'Переименовать заметку', accelerator: 'F2', click: send('note:rename') },
        { label: 'Экспорт текущей заметки…', accelerator: 'CmdOrCtrl+Shift+E', click: send('note:export') },
        { type: 'separator' },
        { id: 'check-updates', label: 'Проверить обновления…', click: send('app:check-updates') },
        { type: 'separator' },
        { label: 'Выход', role: 'quit' }
      ]
    },
    {
      label: 'Правка',
      submenu: [
        { role: 'undo', label: 'Отменить' },
        { role: 'redo', label: 'Повторить' },
        { type: 'separator' },
        { role: 'cut', label: 'Вырезать' },
        { role: 'copy', label: 'Копировать' },
        { role: 'paste', label: 'Вставить' },
        { role: 'selectAll', label: 'Выделить всё' }
      ]
    },
    {
      label: 'Формат',
      submenu: [
        { label: 'По левому краю', accelerator: 'CmdOrCtrl+L', click: send('format:align-left') },
        { label: 'По центру', accelerator: 'CmdOrCtrl+E', click: send('format:align-center') },
        { label: 'По правому краю', accelerator: 'CmdOrCtrl+R', click: send('format:align-right') },
        { label: 'По ширине', accelerator: 'CmdOrCtrl+J', click: send('format:align-justify') },
        { type: 'separator' },
        { id: 'page-margins', label: 'Поля и ширина текста…', accelerator: 'CmdOrCtrl+Shift+M', click: send('format:margins') }
      ]
    },
    {
      label: 'Вид',
      submenu: [
        { label: 'Показать / скрыть список', accelerator: 'CmdOrCtrl+\\', click: send('view:sidebar') },
        { label: 'Тёмная тема', accelerator: 'CmdOrCtrl+Shift+D', click: send('theme:toggle') },
        { label: 'Группировать заметки', accelerator: 'CmdOrCtrl+Shift+G', click: send('group:toggle') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Полный экран' },
        { role: 'resetZoom', label: 'Масштаб 100%' },
        { role: 'zoomIn', label: 'Увеличить' },
        { role: 'zoomOut', label: 'Уменьшить' }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('notes:load', () => {
  try {
    if (!fs.existsSync(notesFile())) return null;
    return JSON.parse(fs.readFileSync(notesFile(), 'utf8'));
  } catch (err) {
    console.error('Не удалось прочитать заметки:', err);
    return null;
  }
});

ipcMain.handle('notes:save', (_event, data) => {
  lastState = data;
  writeJsonAtomic(notesFile(), data);
  return { ok: true, savedAt: Date.now() };
});

ipcMain.handle('notes:export', async (_event, { defaultName, text, markdown }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Экспорт заметки',
    defaultPath: path.join(app.getPath('documents'), `${defaultName || 'заметка'}.md`),
    filters: [
      { name: 'Markdown', extensions: ['md'] },
      { name: 'Текстовый файл', extensions: ['txt'] }
    ]
  });
  if (result.canceled || !result.filePath) return null;
  const isTxt = path.extname(result.filePath).toLowerCase() === '.txt';
  fs.writeFileSync(result.filePath, isTxt ? text : markdown, 'utf8');
  return result.filePath;
});

app.whenReady().then(() => {
  if (!isSmokeTest && !isScreenshot) {
    buildMenu();
    // Тихая проверка обновлений в фоне: через несколько секунд после старта и затем раз в 6 часов.
    setTimeout(() => updater.checkSilently(), 4000).unref();
    setInterval(() => updater.checkSilently(), 6 * 60 * 60 * 1000).unref();
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (lastState && !isSmokeTest && !isScreenshot) {
    try {
      writeJsonAtomic(notesFile(), lastState);
    } catch (err) {
      console.error('Не удалось сохранить заметки при выходе:', err);
    }
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
