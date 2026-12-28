const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const isSmokeTest = process.argv.includes('--smoke-test');
const isScreenshot = process.argv.includes('--screenshot');

// Тестовые и демо-режимы работают во временной папке и не трогают настоящие заметки пользователя.
if (isSmokeTest || isScreenshot) {
  const tag = isSmokeTest ? 'minimal-notes-smoke' : 'minimal-notes-shot';
  app.setPath('userData', path.join(os.tmpdir(), `${tag}-${process.pid}`));
} else {
  // Папка данных фиксирована: установленная версия, Portable.exe и npm start
  // открывают одни и те же заметки независимо от productName.
  app.setPath('userData', path.join(app.getPath('appData'), 'minimal-notes'));
}

const notesFile = () => path.join(app.getPath('userData'), 'notes.json');

let mainWindow = null;
let lastState = null;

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
    backgroundColor: '#fcfcfa',
    autoHideMenuBar: true,
    show: !isSmokeTest,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const loadOptions = isScreenshot ? { query: { demo: '1' } } : undefined;
  mainWindow.loadFile(path.join(__dirname, 'index.html'), loadOptions);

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
          const check = await mainWindow.webContents.executeJavaScript('window.__NOTES_AFTER_RELOAD__()');
          const onDisk = JSON.parse(fs.readFileSync(notesFile(), 'utf8'));
          const expected = check.expected || [];
          const diskNotes = Array.isArray(onDisk.notes) ? onDisk.notes : [];
          check.diskExact = diskNotes.length === expected.length
            && expected.every((exp) => diskNotes.some((n) => n.id === exp.id && n.html === exp.html));
          delete check.expected;
          check.ok = check.ok && check.uiRestored && check.diskExact;
          console.log('SMOKE_RESULT:' + JSON.stringify(check));
          cleanupTempAndExit(check.ok ? 0 : 1);
        } catch (err) {
          console.error('SMOKE_RELOAD_ERROR:', err && err.stack ? err.stack : err);
          cleanupTempAndExit(1);
        }
        return;
      }
      try {
        await mainWindow.webContents.executeJavaScript(
          'new Promise((resolve) => { const check = () => window.__NOTES_READY__ ? resolve(true) : setTimeout(check, 30); check(); })'
        );
        const result = await mainWindow.webContents.executeJavaScript('window.__NOTES_SMOKE__()');
        if (!result.ok) {
          console.log('SMOKE_RESULT:' + JSON.stringify(result));
          cleanupTempAndExit(1);
          return;
        }
        // Перезагружаем интерфейс, чтобы проверить реальное восстановление из файла на диске.
        mainWindow.loadFile(path.join(__dirname, 'index.html'), { query: { reloaded: '1' } });
      } catch (err) {
        console.error('SMOKE_ERROR:', err && err.stack ? err.stack : err);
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
        { label: 'Экспорт текущей заметки…', accelerator: 'CmdOrCtrl+Shift+E', click: send('note:export') },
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
      label: 'Вид',
      submenu: [
        { label: 'Показать / скрыть список', accelerator: 'CmdOrCtrl+\\', click: send('view:sidebar') },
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
  if (!isSmokeTest && !isScreenshot) buildMenu();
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
