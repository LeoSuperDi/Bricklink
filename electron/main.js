// BrickVault desktop shell: runs the local server inside the app and shows it in a native window.
import { app, BrowserWindow, Menu, shell, safeStorage, session, dialog } from 'electron';
import { startServer } from '../src/server.js';
import { checkForUpdates, startUpdateChecks } from './updater.js';

let mainWindow = null;
let backend = null;

// API keys are encrypted with the macOS Keychain (safeStorage) before they hit disk.
const codec = {
  encrypt: (s) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(s).toString('base64') : Buffer.from(s).toString('base64')),
  decrypt: (b64) => (safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(b64, 'base64')) : Buffer.from(b64, 'base64').toString()),
};

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'BrickVault',
    titleBarStyle: 'hiddenInset',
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
        { label: 'Get a Rebrickable API key', click: () => shell.openExternal('https://rebrickable.com/api/') },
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
    backend = await startServer({ port: 0, dataDir: app.getPath('userData'), codec });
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
