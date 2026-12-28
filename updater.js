// Встроенное обновление приложения прямо из программы (без ручного скачивания установщика).
// Поддерживает три режима запуска:
//   - source   : запуск через electron.exe из папки исходников — обновляет файлы приложения и перезапускает его;
//   - nsis     : установленная через Setup.exe версия — скачивает новый Setup.exe и ставит тихо (/S);
//   - portable : Portable.exe — подменяет exe-файл после выхода приложения и снова запускает его.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Transform } = require('stream');
const { pipeline } = require('stream').promises;

const OWNER = 'bumbull444-maker';
const REPO = 'Minimal-Notes';
const API_LATEST_URL = `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`;
const WEB_LATEST_URL = `https://github.com/${OWNER}/${REPO}/releases/latest`;
const RELEASES_DOWNLOAD_BASE = `https://github.com/${OWNER}/${REPO}/releases/download`;
const RAW_BASE = `https://raw.githubusercontent.com/${OWNER}/${REPO}`;

// package.json идёт последним — версия переключается только когда все файлы уже записаны.
const SOURCE_FILES = ['main.js', 'updater.js', 'preload.js', 'app.js', 'index.html', 'styles.css', 'icon.ico', 'package.json'];
const USER_AGENT = 'Minimal-Notes-Updater';

function normalizeVersion(v) {
  return String(v || '').trim().replace(/^v/i, '').split('-')[0];
}

function compareVersions(a, b) {
  const pa = normalizeVersion(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = normalizeVersion(b).split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length, 4);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

function isAllowedHttpsUrl(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch (_) { return false; }
  if (u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return h === 'github.com'
    || h === 'api.github.com'
    || h === 'raw.githubusercontent.com'
    || h.endsWith('.githubusercontent.com');
}

function isAbortError(err, signal) {
  return !!(signal && signal.aborted) || (err && err.name === 'AbortError');
}

function cancelledError() {
  const err = new Error('Загрузка отменена');
  err.cancelled = true;
  return err;
}

function requestRaw(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    if (!isAllowedHttpsUrl(urlStr)) {
      reject(new Error('Недопустимый адрес загрузки (разрешены только серверы GitHub)'));
      return;
    }
    const req = https.request(urlStr, {
      method: 'GET',
      signal: opts.signal || undefined,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: opts.accept || 'application/octet-stream'
      }
    });
    req.setTimeout(opts.timeoutMs || 45000, () => {
      req.destroy(new Error('Превышено время ожидания ответа сервера'));
    });
    req.on('response', (res) => resolve({ res, req }));
    req.on('error', (err) => reject(isAbortError(err, opts.signal) ? cancelledError() : err));
    req.end();
  });
}

async function openStream(urlStr, opts = {}, redirectsLeft = 5) {
  const { res, req } = await requestRaw(urlStr, opts);
  const code = res.statusCode || 0;
  if (code >= 301 && code <= 308 && res.headers.location) {
    res.resume();
    if (redirectsLeft <= 0) throw new Error('Слишком много перенаправлений при загрузке');
    const nextUrl = new URL(res.headers.location, urlStr).toString();
    return openStream(nextUrl, opts, redirectsLeft - 1);
  }
  if (code < 200 || code >= 300) {
    res.resume();
    throw new Error('Сервер вернул ошибку HTTP ' + code);
  }
  return { res, req };
}

async function fetchJson(urlStr, opts = {}) {
  try {
    const { res } = await openStream(urlStr, { ...opts, accept: 'application/vnd.github+json' });
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw new Error('Слишком большой ответ от сервера');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    if (isAbortError(err, opts.signal)) throw cancelledError();
    throw err;
  }
}

async function requestRedirectLocation(urlStr, opts = {}) {
  const { res } = await requestRaw(urlStr, opts);
  const code = res.statusCode || 0;
  const location = res.headers.location || '';
  res.resume();
  if (code < 300 || code >= 400 || !location) {
    throw new Error('Сервер не вернул адрес последнего релиза (HTTP ' + code + ')');
  }
  return new URL(location, urlStr).toString();
}

async function downloadToFile(urlStr, destPath, opts = {}) {
  const signal = opts.signal || null;
  const maxBytes = opts.maxBytes || 500 * 1024 * 1024;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const partPath = destPath + '.part';
  const { res } = await openStream(urlStr, { signal, timeoutMs: opts.timeoutMs || 60000 });

  const headerSize = parseInt(res.headers['content-length'] || '0', 10) || 0;
  const expectedSize = opts.expectedSize > 0 ? opts.expectedSize : 0;
  const total = expectedSize || headerSize || 0;
  const hash = crypto.createHash('sha256');

  let received = 0;
  let firstBytes = null;
  const meter = new Transform({
    transform(chunk, _enc, cb) {
      if (!firstBytes) firstBytes = chunk.subarray(0, 2);
      received += chunk.length;
      if (received > maxBytes) return cb(new Error('Файл обновления неожиданно большой'));
      hash.update(chunk);
      if (opts.onProgress) {
        try { opts.onProgress({ received, total }); } catch (_) {}
      }
      cb(null, chunk);
    }
  });

  try {
    await pipeline(res, meter, fs.createWriteStream(partPath, { flags: 'w' }), signal ? { signal } : {});

    if (expectedSize && received !== expectedSize) {
      throw new Error('Размер скачанного файла не совпадает с ожидаемым');
    }
    if (!expectedSize && headerSize && received !== headerSize) {
      throw new Error('Файл скачался не полностью');
    }
    const digestHex = hash.digest('hex').toLowerCase();
    if (opts.expectedSha256 && digestHex !== String(opts.expectedSha256).toLowerCase()) {
      throw new Error('Контрольная сумма скачанного файла не совпала');
    }
    if (opts.expectExe) {
      if (!firstBytes || firstBytes[0] !== 0x4d || firstBytes[1] !== 0x5a || received < 1024 * 1024) {
        throw new Error('Скачанный файл не является установщиком Windows');
      }
    }
    fs.renameSync(partPath, destPath);
    return { size: received, sha256: digestHex };
  } catch (err) {
    try { fs.unlinkSync(partPath); } catch (_) {}
    if (isAbortError(err, signal)) throw cancelledError();
    throw err;
  }
}

function detectMode(isPackaged, env = process.env) {
  if (!isPackaged) return 'source';
  if (env.PORTABLE_EXECUTABLE_FILE) return 'portable';
  return 'nsis';
}

async function checkForUpdates(currentVersion) {
  try {
    const data = await fetchJson(API_LATEST_URL, { timeoutMs: 25000 });
    const tag = String(data.tag_name || '').trim();
    const latestVersion = normalizeVersion(tag);
    if (!tag || !latestVersion) throw new Error('Пустой тег релиза');
    const assets = Array.isArray(data.assets) ? data.assets.map((a) => ({
      name: String(a.name || ''),
      url: String(a.browser_download_url || ''),
      size: Number(a.size) || 0,
      sha256: typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : ''
    })) : [];
    return {
      ok: true,
      source: 'api',
      tag,
      latestVersion,
      currentVersion: normalizeVersion(currentVersion),
      updateAvailable: compareVersions(latestVersion, currentVersion) > 0,
      notes: String(data.body || '').trim().slice(0, 3000),
      assets
    };
  } catch (apiErr) {
    // Резервный путь без лимита GitHub API — читаем редирект страницы /releases/latest.
    try {
      const loc = await requestRedirectLocation(WEB_LATEST_URL, { timeoutMs: 20000 });
      const m = loc.match(/\/releases\/tag\/([^/?#]+)/);
      if (!m) throw new Error('Не удалось определить версию последнего релиза');
      const tag = decodeURIComponent(m[1]);
      const latestVersion = normalizeVersion(tag);
      const mkAsset = (name) => ({ name, url: `${RELEASES_DOWNLOAD_BASE}/${tag}/${name}`, size: 0, sha256: '' });
      return {
        ok: true,
        source: 'web',
        tag,
        latestVersion,
        currentVersion: normalizeVersion(currentVersion),
        updateAvailable: compareVersions(latestVersion, currentVersion) > 0,
        notes: '',
        assets: [mkAsset('MinimalNotes-Setup.exe'), mkAsset('MinimalNotes-Portable.exe')]
      };
    } catch (webErr) {
      return {
        ok: false,
        error: 'Не удалось проверить обновления. Проверьте подключение к интернету.',
        detail: String(webErr && webErr.message ? webErr.message : webErr)
      };
    }
  }
}

function formatMb(bytes) {
  if (!bytes || bytes <= 0) return '';
  return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' МБ';
}

function estimateDownloadBytes(mode, info, appPath) {
  if (mode === 'source') {
    try {
      return SOURCE_FILES.reduce((sum, f) => sum + fs.statSync(path.join(appPath, f)).size, 0);
    } catch (_) {
      return 350 * 1024;
    }
  }
  const assetName = mode === 'nsis' ? 'MinimalNotes-Setup.exe' : 'MinimalNotes-Portable.exe';
  const a = (info.assets || []).find((x) => x.name === assetName);
  return a && a.size ? a.size : 0;
}

function validateSourceFile(name, filePath, expectedVersion) {
  const content = fs.readFileSync(filePath);
  if (!content || content.length === 0) throw new Error('Пустой файл обновления: ' + name);
  if (name === 'package.json') {
    const pkg = JSON.parse(content.toString('utf8'));
    if (pkg.version !== expectedVersion) {
      throw new Error(`В релизе версия package.json (${pkg.version}) не совпадает с версией релиза (${expectedVersion})`);
    }
    return;
  }
  if (name === 'icon.ico') {
    if (content[0] !== 0 || content[1] !== 0) throw new Error('Файл значка повреждён');
    return;
  }
  const text = content.toString('utf8');
  if (/^404: Not Found/i.test(text.trim()) || text.length < 100) {
    throw new Error('Файл обновления не найден или повреждён: ' + name);
  }
  const markers = {
    'main.js': 'createWindow',
    'updater.js': 'SOURCE_FILES',
    'preload.js': 'contextBridge',
    'app.js': '__NOTES_READY__',
    'index.html': 'id="editor"',
    'styles.css': '.editor'
  };
  if (markers[name] && !text.includes(markers[name])) {
    throw new Error('Файл обновления имеет неожиданное содержимое: ' + name);
  }
}

async function downloadForMode({ mode, info, appPath, onProgress, signal }) {
  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), `minimal-notes-update-${info.latestVersion}-`));

  if (mode === 'source') {
    let totalBytes = 0;
    try {
      for (let i = 0; i < SOURCE_FILES.length; i++) {
        const file = SOURCE_FILES[i];
        const url = `${RAW_BASE}/${encodeURIComponent(info.tag)}/${file}`;
        const res = await downloadToFile(url, path.join(stagingDir, file), {
          signal,
          maxBytes: 25 * 1024 * 1024,
          timeoutMs: 45000,
          onProgress: (p) => {
            if (!onProgress) return;
            const frac = p.total ? p.received / p.total : 0.5;
            onProgress({
              percent: Math.min(99, Math.round(((i + frac) / SOURCE_FILES.length) * 100)),
              text: `Загрузка файлов приложения (${i + 1} из ${SOURCE_FILES.length})…`
            });
          }
        });
        totalBytes += res.size;
        validateSourceFile(file, path.join(stagingDir, file), info.latestVersion);
      }
      if (onProgress) onProgress({ percent: 100, text: 'Файлы обновления проверены' });
      return { mode, dir: stagingDir, files: [...SOURCE_FILES], version: info.latestVersion, tag: info.tag, sizeBytes: totalBytes };
    } catch (err) {
      try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (_) {}
      throw err;
    }
  }

  const assetName = mode === 'nsis' ? 'MinimalNotes-Setup.exe' : 'MinimalNotes-Portable.exe';
  const asset = (info.assets || []).find((a) => a.name === assetName) || {
    name: assetName,
    url: `${RELEASES_DOWNLOAD_BASE}/${info.tag}/${assetName}`,
    size: 0,
    sha256: ''
  };
  try {
    const destPath = path.join(stagingDir, assetName);
    const res = await downloadToFile(asset.url, destPath, {
      signal,
      expectedSize: asset.size || 0,
      expectedSha256: asset.sha256 || '',
      expectExe: true,
      maxBytes: 500 * 1024 * 1024,
      timeoutMs: 120000,
      onProgress: (p) => {
        if (!onProgress) return;
        const percent = p.total ? Math.min(99, Math.round((p.received / p.total) * 100)) : Math.min(99, Math.round((p.received / (90 * 1024 * 1024)) * 100));
        const left = p.total ? formatMb(p.total) : formatMb(p.received);
        onProgress({
          percent,
          text: `Скачивание обновления… ${p.total ? Math.round((p.received / p.total) * 100) + '% · ' : ''}${formatMb(p.received)}${left && p.total ? ' из ' + left : ''}`
        });
      }
    });
    if (onProgress) onProgress({ percent: 100, text: 'Установщик скачан и проверен' });
    return { mode, filePath: destPath, version: info.latestVersion, tag: info.tag, sizeBytes: res.size };
  } catch (err) {
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch (_) {}
    throw err;
  }
}

// Транзакционная замена файлов: бэкап каждого заменяемого файла, атомарная запись через временный файл
// и полный откат, если хотя бы один шаг не удался.
function applySourceFiles(appPath, download) {
  if (!download || download.mode !== 'source' || !download.dir) {
    throw new Error('Нет подготовленных файлов обновления');
  }
  for (const file of download.files) {
    const src = path.join(download.dir, file);
    if (!fs.existsSync(src)) throw new Error('Файл обновления пропал до установки: ' + file);
    validateSourceFile(file, src, download.version);
  }

  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'minimal-notes-backup-'));
  const replaced = [];
  try {
    for (const file of download.files) {
      const dest = path.join(appPath, file);
      const backupPath = path.join(backupDir, file);
      if (fs.existsSync(dest)) {
        fs.copyFileSync(dest, backupPath);
      } else {
        // Помечаем, что файла раньше не было — при откате его нужно удалить.
        fs.writeFileSync(backupPath + '.missing', '1');
      }

      const tmpDest = dest + '.updating';
      fs.copyFileSync(path.join(download.dir, file), tmpDest);
      try {
        fs.renameSync(tmpDest, dest);
      } catch (_) {
        fs.copyFileSync(tmpDest, dest);
        try { fs.unlinkSync(tmpDest); } catch (_) {}
      }
      replaced.push(file);
    }

    const writtenPkg = JSON.parse(fs.readFileSync(path.join(appPath, 'package.json'), 'utf8'));
    if (writtenPkg.version !== download.version) {
      throw new Error('После установки версия приложения не изменилась');
    }
  } catch (err) {
    // Откатываем уже заменённые файлы в обратном порядке.
    for (const file of replaced.reverse()) {
      try {
        const dest = path.join(appPath, file);
        const backupPath = path.join(backupDir, file);
        if (fs.existsSync(backupPath + '.missing')) {
          fs.unlinkSync(dest);
        } else if (fs.existsSync(backupPath)) {
          fs.copyFileSync(backupPath, dest);
        }
      } catch (_) {}
    }
    throw new Error('Не удалось заменить файлы приложения: ' + (err && err.message ? err.message : err));
  } finally {
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(download.dir, { recursive: true, force: true }); } catch (_) {}
  }
  return { ok: true, version: download.version };
}

// Экранирование одинарными кавычками PowerShell; передача скрипта через -EncodedCommand (UTF-16LE)
// полностью исключает проблемы кодировок с кириллическими путями и кавычками.
function psQuote(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function buildNsisScript({ setupPath, ownerPid, appExePath, appProcessName }) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$setup = ${psQuote(setupPath)}`,
    `$appExe = ${psQuote(appExePath)}`,
    `$appProc = ${psQuote(appProcessName)}`,
    `$ownerPid = ${Number(ownerPid) || 0}`,
    'for ($i = 0; $i -lt 120; $i++) { if (-not (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 250 }',
    'Start-Sleep -Milliseconds 600',
    'Start-Process -FilePath $setup -ArgumentList \'/S\' -Wait',
    'Start-Sleep -Milliseconds 1500',
    'if (-not (Get-Process -Name $appProc -ErrorAction SilentlyContinue)) { Start-Process -FilePath $appExe }',
    'Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue',
    '$updDir = Split-Path -Parent $setup',
    'Remove-Item -LiteralPath $updDir -Force -ErrorAction SilentlyContinue'
  ].join('\r\n');
}

function buildPortableScript({ newExePath, targetExePath, ownerPid }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$src = ${psQuote(newExePath)}`,
    `$dst = ${psQuote(targetExePath)}`,
    `$ownerPid = ${Number(ownerPid) || 0}`,
    'for ($i = 0; $i -lt 160; $i++) { if (-not (Get-Process -Id $ownerPid -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 250 }',
    'Start-Sleep -Milliseconds 600',
    'for ($k = 0; $k -lt 20; $k++) { try { Copy-Item -LiteralPath $src -Destination $dst -Force; break } catch { Start-Sleep -Milliseconds 500 } }',
    'if (-not (Test-Path -LiteralPath $dst)) { exit 1 }',
    'Start-Process -FilePath $dst',
    'Remove-Item -LiteralPath $src -Force -ErrorAction SilentlyContinue',
    '$dir = Split-Path -Parent $src',
    'Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue'
  ].join('\r\n');
}

function spawnDetachedPowerShell(script) {
  const child = spawn('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden',
    '-EncodedCommand', encodePowerShell(script)
  ], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  return child.pid;
}

// Контроллер IPC для главного процесса Electron.
function createUpdater({ app, ipcMain, getWindow, modeOverride }) {
  let lastInfo = null;
  let lastDownload = null;
  let activeController = null;

  const currentMode = () => modeOverride || detectMode(app.isPackaged);

  function sendProgress(payload) {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      try { win.webContents.send('update:progress', payload); } catch (_) {}
    }
  }

  function publicInfo(info) {
    const mode = currentMode();
    return {
      currentVersion: info.currentVersion,
      latestVersion: info.latestVersion,
      tag: info.tag,
      updateAvailable: info.updateAvailable,
      notes: info.notes,
      mode,
      downloadBytes: info.updateAvailable ? estimateDownloadBytes(mode, info, app.getAppPath()) : 0
    };
  }

  async function doCheck() {
    const res = await checkForUpdates(app.getVersion());
    if (res.ok) {
      const previousVersion = lastInfo && lastInfo.latestVersion;
      lastInfo = res;
      if (!lastDownload || lastDownload.version !== res.latestVersion) {
        lastDownload = null;
      }
      if (previousVersion && previousVersion !== res.latestVersion) lastDownload = null;
    }
    return res.ok
      ? { ok: true, info: publicInfo(res) }
      : { ok: false, error: res.error };
  }

  async function doDownload() {
    if (activeController) return { ok: false, error: 'Загрузка обновления уже выполняется' };
    if (!lastInfo || !lastInfo.updateAvailable) {
      const checked = await doCheck();
      if (!checked.ok) return checked;
      if (!checked.info.updateAvailable) {
        return { ok: false, upToDate: true, error: 'У вас уже последняя версия' };
      }
    }
    if (lastDownload && lastDownload.version === lastInfo.latestVersion) {
      return { ok: true, cached: true, mode: lastDownload.mode, version: lastDownload.version, sizeBytes: lastDownload.sizeBytes };
    }

    const controller = new AbortController();
    activeController = controller;
    try {
      lastDownload = await downloadForMode({
        mode: currentMode(),
        info: lastInfo,
        appPath: app.getAppPath(),
        signal: controller.signal,
        onProgress: (p) => sendProgress(p)
      });
      return { ok: true, mode: lastDownload.mode, version: lastDownload.version, sizeBytes: lastDownload.sizeBytes };
    } catch (err) {
      if (err && err.cancelled) return { ok: false, cancelled: true, error: 'Загрузка отменена' };
      return { ok: false, error: 'Не удалось скачать обновление: ' + (err && err.message ? err.message : err) };
    } finally {
      activeController = null;
    }
  }

  async function doApply() {
    if (activeController) return { ok: false, error: 'Дождитесь окончания скачивания' };
    if (!lastDownload) return { ok: false, error: 'Обновление ещё не скачано' };
    try {
      if (lastDownload.mode === 'source') {
        applySourceFiles(app.getAppPath(), lastDownload);
        lastDownload = null;
        return { ok: true, restartNeeded: true };
      }
      if (lastDownload.mode === 'nsis') {
        const setupPath = lastDownload.filePath;
        const script = buildNsisScript({
          setupPath,
          ownerPid: process.pid,
          appExePath: process.execPath,
          appProcessName: path.basename(process.execPath, '.exe')
        });
        spawnDetachedPowerShell(script);
        lastDownload = null;
        return { ok: true, restartNeeded: false, externalInstaller: true };
      }
      if (lastDownload.mode === 'portable') {
        const targetExePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
        const script = buildPortableScript({
          newExePath: lastDownload.filePath,
          targetExePath,
          ownerPid: process.pid
        });
        spawnDetachedPowerShell(script);
        lastDownload = null;
        return { ok: true, restartNeeded: false, externalInstaller: true };
      }
      return { ok: false, error: 'Неизвестный режим установки обновления' };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  function registerIpc() {
    ipcMain.handle('app:get-version', () => app.getVersion());
    ipcMain.handle('update:check', () => doCheck());
    ipcMain.handle('update:download', () => doDownload());
    ipcMain.handle('update:apply', () => doApply());
    ipcMain.handle('update:cancel-download', () => {
      if (activeController) activeController.abort();
      return { ok: true };
    });
    ipcMain.handle('app:quit-for-update', () => {
      setTimeout(() => app.quit(), 150).unref();
      return { ok: true };
    });
    ipcMain.handle('update:restart-app', () => {
      setTimeout(() => {
        try {
          const args = process.argv.slice(1).filter((a) => !a.startsWith('--smoke') && a !== '--screenshot');
          app.relaunch({ args });
        } catch (_) {}
        app.quit();
      }, 120).unref();
      return { ok: true };
    });
  }

  async function checkSilently() {
    try {
      const res = await doCheck();
      if (res.ok && res.info && res.info.updateAvailable) {
        const win = getWindow();
        if (win && !win.isDestroyed()) {
          win.webContents.send('update:event', { type: 'available', info: res.info });
        }
      }
    } catch (_) {}
  }

  function cancelActive() {
    if (activeController) activeController.abort();
  }

  return { registerIpc, checkSilently, doCheck, doDownload, doApply, cancelActive, getLastInfo: () => lastInfo };
}

module.exports = {
  OWNER,
  REPO,
  SOURCE_FILES,
  normalizeVersion,
  compareVersions,
  detectMode,
  checkForUpdates,
  downloadToFile,
  downloadForMode,
  applySourceFiles,
  buildNsisScript,
  buildPortableScript,
  encodePowerShell,
  validateSourceFile,
  createUpdater
};
