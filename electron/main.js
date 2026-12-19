const { app, BrowserWindow, Menu, ipcMain, protocol, shell } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');

const SCHEME = 'moyue';
const APP_HOST = 'app';
const SUPPORTED_EXTENSIONS = new Set(['.epub', '.mobi', '.azw', '.azw3', '.pdf']);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
};

const FILE_HANDLERS = {
  epub: 'Moyue.EPUB',
  mobi: 'Moyue.MOBI',
  azw: 'Moyue.AZW',
  azw3: 'Moyue.AZW3',
  pdf: 'Moyue.PDF',
};

const webRoot = path.join(__dirname, '..', 'app');
let mainWindow = null;
let rendererReady = false;
let pendingPaths = [];
let debuggerAttached = false;

function runReg(args) {
  return new Promise(resolve => {
    execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), args, { windowsHide: true }, error => {
      resolve(!error);
    });
  });
}

async function registerFileHandlers() {
  const exe = process.execPath;
  const exeName = path.basename(exe);
  const marker = path.join(userDataPath, 'file-handlers.json');
  try {
    const saved = JSON.parse(fs.readFileSync(marker, 'utf8'));
    if (saved.exe === exe) return;
  } catch { /* first run, or app moved */ }
  const command = `"${exe}" "%1"`;
  const icon = `"${exe}",0`;
  const caps = 'HKCU\\Software\\MoyueReader\\Capabilities';
  try {
    await runReg(['add', 'HKCU\\Software\\RegisteredApplications', '/v', 'Moyue', '/t', 'REG_SZ', '/d', 'Software\\MoyueReader\\Capabilities', '/f']);
    await runReg(['add', caps, '/v', 'ApplicationName', '/t', 'REG_SZ', '/d', '墨阅', '/f']);
    await runReg(['add', caps, '/v', 'ApplicationDescription', '/t', 'REG_SZ', '/d', '本地 EPUB / MOBI / PDF 阅读器', '/f']);
    await runReg(['add', caps, '/v', 'ApplicationIcon', '/t', 'REG_SZ', '/d', icon, '/f']);
    await runReg(['add', `${caps}\\FileAssociations`, '/v', '.epub', '/t', 'REG_SZ', '/d', 'Moyue.EPUB', '/f']);
    for (const [ext, progId] of Object.entries(FILE_HANDLERS)) {
      const base = `HKCU\\Software\\Classes\\${progId}`;
      await runReg(['add', `${caps}\\FileAssociations`, '/v', `.${ext}`, '/t', 'REG_SZ', '/d', progId, '/f']);
      await runReg(['add', base, '/ve', '/t', 'REG_SZ', '/d', `${ext.toUpperCase()} 电子书`, '/f']);
      await runReg(['add', `${base}\\DefaultIcon`, '/ve', '/t', 'REG_SZ', '/d', icon, '/f']);
      await runReg(['add', `${base}\\shell`, '/ve', '/t', 'REG_SZ', '/d', 'open', '/f']);
      await runReg(['add', `${base}\\shell\\open`, '/ve', '/t', 'REG_SZ', '/d', '用墨阅打开', '/f']);
      await runReg(['add', `${base}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', command, '/f']);
      await runReg(['add', `HKCU\\Software\\Classes\\.${ext}\\OpenWithProgids`, '/v', progId, '/t', 'REG_SZ', '/d', '', '/f']);
    }
    const appKey = `HKCU\\Software\\Classes\\Applications\\${exeName}`;
    await runReg(['add', appKey, '/v', 'FriendlyAppName', '/t', 'REG_SZ', '/d', '墨阅', '/f']);
    await runReg(['add', `${appKey}\\DefaultIcon`, '/ve', '/t', 'REG_SZ', '/d', icon, '/f']);
    await runReg(['add', `${appKey}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', command, '/f']);
    for (const ext of Object.keys(FILE_HANDLERS)) {
      await runReg(['add', `${appKey}\\SupportedTypes`, '/v', `.${ext}`, '/t', 'REG_SZ', '/d', '', '/f']);
    }
    try { fs.writeFileSync(marker, JSON.stringify({ exe })); } catch { /* non-fatal */ }
  } catch (error) {
    console.warn('File association registration skipped:', error?.message || error);
  }
}

function cleanArg(value) {
  return String(value || '').trim().replace(/^"(.*)"$/, '$1');
}

function existingBookPaths(argv) {
  const found = [];
  for (const value of argv || []) {
    const candidate = cleanArg(value);
    if (!candidate || candidate.startsWith('-')) continue;
    const ext = path.extname(candidate).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(ext)) continue;
    try {
      const absolute = path.resolve(candidate);
      if (fs.statSync(absolute).isFile()) found.push(absolute);
    } catch { /* ignore non-file arguments */ }
  }
  return [...new Set(found)];
}

function queuePaths(paths) {
  for (const file of paths) {
    if (!pendingPaths.includes(file)) pendingPaths.push(file);
  }
}

async function injectFiles(paths) {
  const files = (paths || []).filter(file => {
    try { return SUPPORTED_EXTENSIONS.has(path.extname(file).toLowerCase()) && fs.statSync(file).isFile(); }
    catch { return false; }
  });
  if (!files.length) return false;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (!rendererReady) { queuePaths(files); return true; }

  try {
    const wc = mainWindow.webContents;
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      debuggerAttached = true;
    }
    if (debuggerAttached) {
      try { await wc.debugger.sendCommand('DOM.enable'); } catch { /* already enabled */ }
      const documentNode = await wc.debugger.sendCommand('DOM.getDocument', { depth: 1 });
      const input = await wc.debugger.sendCommand('DOM.querySelector', {
        nodeId: documentNode.root.nodeId,
        selector: '#file-input',
      });
      if (!input || !input.nodeId) throw new Error('file input not found');
      await wc.debugger.sendCommand('DOM.setFileInputFiles', { files, nodeId: input.nodeId });
      await wc.executeJavaScript(
        "document.querySelector('#file-input').dispatchEvent(new Event('change', { bubbles: true }))",
        true,
      );
      mainWindow.show();
      mainWindow.focus();
      return true;
    }
  } catch (error) {
    console.error('Could not pass file to renderer:', error);
  }
  return false;
}

async function openPendingFiles() {
  if (!rendererReady || !pendingPaths.length) return;
  const files = pendingPaths.splice(0, pendingPaths.length);
  const ok = await injectFiles(files);
  if (!ok) queuePaths(files);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#f4efe4',
    title: '墨阅 · 标注版',
    icon: path.join(webRoot, 'assets', 'app.ico'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      spellcheck: false,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${SCHEME}://${APP_HOST}/`)) event.preventDefault();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    // The renderer sends `renderer-ready` after its IndexedDB/UI initialization.
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; rendererReady = false; });

  mainWindow.loadURL(`${SCHEME}://${APP_HOST}/index.html`);
}

async function serveApp(request) {
  try {
    const url = new URL(request.url);
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); }
    catch { pathname = url.pathname; }
    if (pathname === '/' || pathname === '') pathname = '/index.html';
    const relative = pathname.replace(/^\/+/, '');
    const target = path.normalize(path.join(webRoot, relative));
    const root = path.normalize(webRoot + path.sep).toLowerCase();
    if (!target.toLowerCase().startsWith(root)) {
      return new Response('Forbidden', { status: 403 });
    }
    const stat = await fsp.stat(target);
    if (!stat.isFile()) return new Response('Not Found', { status: 404 });
    const data = await fsp.readFile(target);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'Content-Length': String(data.length),
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return new Response('Not Found', { status: 404 });
  }
}

app.setAppUserModelId('com.moyue.reader');
let userDataPath = process.env.MOYUE_USER_DATA || path.join(app.getPath('appData'), 'MoyueReader');
try {
  fs.mkdirSync(userDataPath, { recursive: true });
} catch {
  userDataPath = path.join(app.getPath('temp'), 'MoyueReader');
  try { fs.mkdirSync(userDataPath, { recursive: true }); } catch { /* use Electron default */ }
}
app.setPath('userData', userDataPath);
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  pendingPaths = existingBookPaths(process.argv);

  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
  ]);

  app.on('second-instance', (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    const files = existingBookPaths(argv);
    if (files.length) injectFiles(files);
  });

  app.whenReady().then(async () => {
    protocol.handle(SCHEME, serveApp);
    ipcMain.on('renderer-ready', () => {
      rendererReady = true;
      openPendingFiles();
    });
    ipcMain.handle('open-path', async (_event, filePath) => {
      if (!filePath || typeof filePath !== 'string') return false;
      return injectFiles([path.resolve(cleanArg(filePath))]);
    });
    ipcMain.handle('open-default-apps', async () => {
      try { await shell.openExternal('ms-settings:defaultapps'); return true; }
      catch { return false; }
    });
    createWindow();
    registerFileHandlers().catch(() => {});
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch(error => console.error('Moyue startup failed', error));

  app.on('window-all-closed', () => app.quit());
}
