// BrickVault desktop shell: runs the local server inside the app and shows it in a native window.
import { app, BrowserWindow, Menu, shell, safeStorage, session, dialog } from 'electron';
import crypto from 'node:crypto';
import { startServer } from '../src/server.js';
import { askForCode } from '../src/unlock.js';
import { short } from '../src/version.js';
import { checkForUpdates, startUpdateChecks } from './updater.js';

let mainWindow = null;
let backend = null;

// API keys are encrypted with the macOS Keychain (safeStorage) before they hit disk.
const codec = {
  encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
  decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
};

// Opens your data. When the Keychain can't (a new Mac, or access was refused), asks for the recovery code.
async function openBackend() {
  const token = crypto.randomBytes(32).toString('hex'); // only this app's window knows it
  const opts = { port: 0, dataDir: app.getPath('userData'), codec: safeStorage.isEncryptionAvailable() ? codec : null, token, desktop: { openFolder: (dir) => shell.openPath(dir) } };
  let started;
  try { started = await startServer(opts); } catch (e) {
    if (!e.locked) throw e;
    const ask = await askForCode(async (recoveryCode) => {
      try { started = await startServer({ ...opts, recoveryCode }); return true; } catch (err) { if (err.locked) return false; throw err; }
    });
    const win = new BrowserWindow({ width: 720, height: 560, title: 'Unlock BrickVault', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    win.loadURL(ask.url);
    const closed = new Promise((r) => { win.once('closed', () => r('closed')); });
    if (await Promise.race([ask.unlocked, closed]) === 'closed') { ask.close(); return null; }
    ask.close();
    setTimeout(() => { if (!win.isDestroyed()) win.close(); }, 500); // after the main window is up
  }
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${started.url}/*`] }, (d, cb) => cb({ requestHeaders: { ...d.requestHeaders, 'x-brickvault': token } }));
  return started;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'BrickVault',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 19 }, // centered in the app's own toolbar
    backgroundColor: '#ffffff',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  mainWindow.loadURL(backend.url);
  // External links (BrickLink, Rebrickable…) open in the default browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(backend.url)) { e.preventDefault(); shell.openExternal(url); }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

function buildMenu() {
  app.setAboutPanelOptions({ applicationVersion: short(app.getVersion()), version: '' });
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => checkForUpdates({ manual: true }) },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Show Data Folder', click: () => shell.showItemInFolder(backend.dataFile) },
        { label: 'Export Inventory (JSON)…', click: () => mainWindow?.webContents.downloadURL(`${backend.url}/api/export.json`) },
        { label: 'Export for BrickLink (XML)…', click: () => mainWindow?.webContents.downloadURL(`${backend.url}/api/export/bricklink.xml`) },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Brickognize', click: () => shell.openExternal('https://brickognize.com') },
        { label: 'Get a BrickLink API key', click: () => shell.openExternal('https://www.bricklink.com/v2/api/register_consumer.page') },
        { label: 'Get an Anthropic API key', click: () => shell.openExternal('https://console.anthropic.com/') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });

app.whenReady().then(async () => {
  try {
    const { dataFile } = await import('../src/db.js');
    backend = await openBackend();
    if (!backend) { app.quit(); return; }
    backend.dataFile = dataFile();
  } catch (e) {
    dialog.showErrorBox('BrickVault could not start', String(e?.stack || e));
    app.quit();
    return;
  }
  // Allow the webcam for the scanner (macOS will also ask the user once).
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(['media', 'clipboard-sanitized-write'].includes(permission)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => ['media', 'clipboard-sanitized-write'].includes(permission));
  buildMenu();
  createWindow();
  startUpdateChecks();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => backend?.close());
