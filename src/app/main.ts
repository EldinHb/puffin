import { app, BrowserWindow, dialog, ipcMain, session, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { join } from 'node:path';
import { PRODUCT, type ClientMessage } from '../protocol/index.ts';
import { EngineLink } from './engine-link.ts';
import { findHome } from './home.ts';

const home = findHome();
app.setPath('userData', home.folder);
app.setName(PRODUCT);

// Test runs set this, so that they do not take the screen or the keyboard.
const isHidden = process.env.PUFFIN_HIDDEN === '1';
if (isHidden) app.dock?.hide();

let window: BrowserWindow | null = null;
let link: EngineLink | null = null;

function openWindow() {
  window = new BrowserWindow({
    title: PRODUCT,
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: !isHidden,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: !isHidden,
    },
  });
  // The page never leaves itself and opens nothing. It may reload, as the development server does.
  window.webContents.on('will-navigate', (event) => {
    if (event.url !== event.initiator?.url) event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('closed', () => {
    link?.close();
    link = null;
    window = null;
  });

  const devServer = process.env.ELECTRON_RENDERER_URL;
  if (devServer && !app.isPackaged) void window.loadURL(devServer);
  else void window.loadFile(join(import.meta.dirname, '../renderer/index.html'));
}

/** Only our own page may talk to us, not a frame inside it. */
function isOurPage(event: IpcMainEvent | IpcMainInvokeEvent) {
  return window !== null && event.senderFrame === window.webContents.mainFrame;
}

ipcMain.on('engine:connect', (event, connection: number) => {
  if (!isOurPage(event)) return;
  link?.close(); // Of the page before a reload.
  link = new EngineLink(event.sender, home, connection);
});

ipcMain.on('engine:send', (event, connection: number, message: ClientMessage) => {
  if (isOurPage(event) && link?.connection === connection) link.send(message);
});

ipcMain.handle('choose-folder', async (event) => {
  if (!isOurPage(event) || !window) return null;
  const { filePaths } = await dialog.showOpenDialog(window, {
    buttonLabel: 'Open',
    properties: ['openDirectory', 'createDirectory'],
  });
  return filePaths[0] ?? null;
});

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((_, __, allow) => allow(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    openWindow();
  });
} else {
  app.quit();
}
