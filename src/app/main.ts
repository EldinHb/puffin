import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, Notification, powerMonitor, session, shell, webContents, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { desktop } from '../platform/index.ts';
import { PRODUCT, ProblemError, toProblem, type BrowserEvent, type BrowserMethod, type BrowserParams, type ClientMessage, type Notice, type PanelMethod, type PanelParams, type SystemEvent } from '../protocol/index.ts';
import { Browser, type AnyBrowser } from './browser/browser.ts';
import { FakeBrowser } from './browser/fake.ts';
import { lookupRule } from './browser/names.ts';
import { testNames } from './browser/test-names.ts';
import { EngineLink } from './engine-link.ts';
import { Panels, registerPanels } from './panels/panels.ts';
import { recoverPage } from './recover.ts';
import { Starts } from './starts.ts';
import { fileOf, NONE as NO_STILLS, stillsOf } from './stills.ts';
import { filesFolder } from '../system/data-folder.ts';
import { nameSafe, safe } from './safe.ts';
import { noDebugger } from '../system/node-settings.ts';
import { explained } from '../system/problems.ts';
import { findHome, type Home } from './home.ts';
import icon from '../../design/logo/puffin-icon.png?asset';

/** Without a data folder there is nothing to open a window for. */
function homeOrQuit(): Home {
  try {
    return findHome();
  } catch (error) {
    const { message, fix } = toProblem(explained(error));
    dialog.showErrorBox(`${PRODUCT} cannot start`, [message, fix].filter(Boolean).join('\n\n'));
    process.exit(1);
  }
}

const home = homeOrQuit();
app.setPath('userData', home.folder);
nameSafe(process.env.PUFFIN_HIDDEN === '1');
noDebugger(['inspect', 'inspect-brk'].some((name) => app.commandLine.hasSwitch(name))); // Asked for by whoever starts it, such as our tests. `process.argv` may not have it.
app.commandLine.appendSwitch('host-resolver-rules', lookupRule(desktop.proxySettings()));
registerPanels();

// Test runs set this, so that they do not take the screen or the keyboard.
const isHidden = process.env.PUFFIN_HIDDEN === '1';
if (isHidden) {
  app.dock?.hide();
  Notification.prototype.show = () => {};
}

/** Not from the source, where the system would open a bare Electron. And only on a Mac Puffin goes on without a window. */
const canOpenAtLogin = app.isPackaged && !isHidden && process.platform === 'darwin';

const devServer = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const isDevelopment = devServer !== undefined;
/** The address of our page, exactly. */
const page = devServer ? new URL(devServer).href : pathToFileURL(join(import.meta.dirname, '../renderer/index.html')).href;

const starts = new Starts(home.folder);
let window: BrowserWindow | null = null;
let link: EngineLink | null = null;
let browser: AnyBrowser | null = null;
let panels: Panels | null = null;
let notice: Notification | null = null;
let isFront = false;
let isQuitting = false;

function openWindow() {
  window = new BrowserWindow({
    title: PRODUCT,
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 480,
    show: false,
    // The page draws the bar itself; the system only adds its three buttons.
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 12, y: 11 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#171d1e' : '#e4eff1',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: !isHidden,
    },
  });
  // At login only the page is needed: it starts the engine and says when something needs the user.
  const isAtLogin = canOpenAtLogin && app.getLoginItemSettings().wasOpenedAtLogin;
  if (!isHidden && !isAtLogin) window.once('ready-to-show', () => window?.show());
  // The page never leaves itself and opens nothing. Only the development server may load it again.
  window.webContents.on('will-navigate', (event) => {
    if (!isDevelopment || event.url !== page || !event.isMainFrame) event.preventDefault();
  });
  window.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame) event.preventDefault();
  });
  window.webContents.on('will-redirect', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.on('focus', () => setFront(true));
  window.on('blur', () => setFront(false));
  window.on('hide', () => setFront(false));
  // On a Mac an app goes on without a window. The page stays, so that it can still say when an agent needs the user.
  window.on('close', (event) => {
    if (process.platform !== 'darwin' || isQuitting || !window) return;
    event.preventDefault();
    if (!window.isFullScreen()) return window.hide();
    window.once('leave-full-screen', () => window?.hide()); // Otherwise its empty space stays.
    window.setFullScreen(false);
  });
  const tellBrowser = (event: BrowserEvent) => window?.webContents.send('browser', event);
  // With the fake agent it is played, unless a test wants the real one.
  if (home.agent === 'fake' && process.env.PUFFIN_BROWSER !== 'real') browser = new FakeBrowser(tellBrowser);
  else browser = new Browser(window, home.folder, tellBrowser, app.isPackaged || !isHidden ? undefined : testNames(process.env.PUFFIN_TEST_NAMES));
  panels = new Panels(window, join(home.folder, 'plugins'), () => link, (event) => window?.webContents.send('panel', event));
  // A page of the window that is not there cannot say where these go.
  const left = () => {
    starts.lost();
    browser?.hideAll();
    panels?.closeAll();
  };
  window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && left());
  window.webContents.on('render-process-gone', left);
  window.on('closed', () => {
    browser?.close();
    browser = null;
    panels?.closeAll();
    panels = null;
    link?.close();
    link = null;
    window = null;
  });

  const load = () => {
    starts.begin();
    void window?.loadURL(page);
  };
  recoverPage(window, load, () => app.quit());
  load();
}

function tell(event: SystemEvent) {
  window?.webContents.send('system', event);
}

function setFront(now: boolean) {
  isFront = now;
  tell({ type: 'front', isFront });
}

function bringForward() {
  if (!window || isHidden) return;
  if (window.isMinimized()) window.restore();
  window.show();
  app.focus({ steal: true });
}

/** There is one at most. The page decides when, and what it says. */
function showNotice(next: Notice | null) {
  notice?.close();
  notice = null;
  if (!next) return;
  const mine = new Notification({ title: next.title, body: next.text, silent: true });
  mine.on('show', () => tell({ type: 'notice-shown', isShown: true }));
  mine.on('failed', () => tell({ type: 'notice-shown', isShown: false }));
  mine.on('click', () => {
    bringForward();
    tell({ type: 'notice-clicked', opens: next.opens });
  });
  notice = mine; // The system forgets the click of one that nothing holds.
  mine.show();
}

/** Only our own page may talk to us: not a frame inside it, and nothing else that got into the window. */
function isOurPage(event: IpcMainEvent | IpcMainInvokeEvent) {
  return window !== null && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === page;
}

ipcMain.on('bare', (event) => {
  event.returnValue = starts.bare;
});

ipcMain.on('engine:connect', (event, connection: number) => {
  if (!isOurPage(event)) return;
  link?.close(); // Of the page before a reload.
  link = new EngineLink(event.sender, home, connection, {
    onProjects: (projectIds) => void browser?.keepOnly(projectIds),
    onWork: (work, tell) => browser?.work(work, tell),
    onLeft: () => browser?.engineLeft(),
    onGone: (chatId) => browser?.hide(chatId),
  }, (id, hash) => panels?.keepOnly(id, hash), starts.bare, safe, (address) => shell.openExternal(address), (job, tell) => panels?.try(job, tell));
});

ipcMain.on('engine:send', (event, connection: number, message: ClientMessage) => {
  if (isOurPage(event) && link?.connection === connection) link.send(message);
});

ipcMain.on('system:listen', (event) => {
  if (isOurPage(event)) tell({ type: 'front', isFront });
});

ipcMain.on('notify', (event, next: Notice | null) => {
  if (isOurPage(event)) showNotice(next);
});

ipcMain.handle('browse', async (event, method: BrowserMethod, params: BrowserParams<BrowserMethod>) => {
  try {
    if (!isOurPage(event) || !browser) throw new Error('Not from here.');
    return { ok: true, value: await browser.ask(method, params) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
});

ipcMain.handle('panel', async (event, method: PanelMethod, params: PanelParams<PanelMethod>) => {
  try {
    if (!isOurPage(event) || !panels) throw new Error('Not from here.');
    return { ok: true, value: await panels.ask(method, params) };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
});

ipcMain.handle('set-plugin-key', async (event, given: Parameters<EngineLink['putKey']>[0]) => {
  try {
    if (!isOurPage(event) || !link) throw new Error('Not from here.');
    await link.putKey(given);
    return { ok: true };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
});

ipcMain.handle('sign-in', async (event, what: 'begin' | 'came-back' | 'cancel', given: unknown) => {
  try {
    if (!isOurPage(event) || !link) throw new Error('Not from here.');
    if (what === 'begin') await link.signIn(given as Parameters<EngineLink['signIn']>[0]);
    else if (what === 'cancel') await link.cancelSignIn();
    else if (!(await link.cameBack(String(given).trim().slice(0, 20_000)))) throw new ProblemError('invalid', 'This is not the address of this sign-in.', 'Copy the whole address where the browser ended. It begins with http://localhost.');
    return { ok: true };
  } catch (error) {
    return { ok: false, problem: toProblem(error) };
  }
});

ipcMain.handle('restart-engine', (event) => (isOurPage(event) ? link?.restartEngine() : undefined));

ipcMain.handle('start-fresh', (event) => (isOurPage(event) ? link?.startFresh() : undefined));

ipcMain.handle('choose-folder', async (event) => {
  if (!isOurPage(event) || !window) return null;
  const { filePaths } = await dialog.showOpenDialog(window, {
    buttonLabel: 'Open',
    properties: ['openDirectory', 'createDirectory'],
  });
  return filePaths[0] ?? null;
});

ipcMain.handle('choose-files', async (event) => {
  if (!isOurPage(event) || !window) return [];
  return (await dialog.showOpenDialog(window, { buttonLabel: 'Add', properties: ['openFile', 'multiSelections'] })).filePaths;
});

ipcMain.handle('stills-of', (event, video: unknown) => (isOurPage(event) && home.folder ? stillsOf(String(video), filesFolder(home.folder)) : NO_STILLS));

ipcMain.handle('preview-file', (event, path: unknown) => {
  const file = isOurPage(event) && home.folder ? fileOf(String(path), filesFolder(home.folder)) : null;
  // It comes in front of everything, so not from a window that nobody sees.
  if (file && window?.isVisible()) window.previewFile(file);
  return file !== null;
});

ipcMain.handle('open-link', async (event, address: unknown) => {
  if (!isOurPage(event) || typeof address !== 'string' || !URL.canParse(address)) return;
  const { protocol, href } = new URL(address);
  if (['http:', 'https:', 'mailto:'].includes(protocol)) await shell.openExternal(href);
});

ipcMain.handle('show-in-finder', (event, path: unknown) => {
  if (isOurPage(event) && typeof path === 'string' && isAbsolute(path) && existsSync(path)) shell.showItemInFolder(path);
});

ipcMain.handle('opens-at-login', (event, isOn: unknown) => {
  if (!isOurPage(event) || !canOpenAtLogin) return null;
  if (typeof isOn === 'boolean') app.setLoginItemSettings({ openAtLogin: isOn });
  return app.getLoginItemSettings().openAtLogin;
});

// Without the standard menu, whose Reload and Close Window keys would throw work away by accident.
function setMenu() {
  // The page has a command with each of these ids. It gets the keys first, so nothing happens twice.
  const command = (id: string, label: string, accelerator?: string): MenuItemConstructorOptions => ({
    id,
    label,
    ...(accelerator && { accelerator }),
    click: () => window?.webContents.send('menu', id),
  });
  const view = [
    command('zoom-in', 'Zoom In', 'CommandOrControl+Plus'),
    command('zoom-out', 'Zoom Out', 'CommandOrControl+-'),
    command('actual-size', 'Actual Size', 'CommandOrControl+0'),
    { type: 'separator' as const },
    // A way out of a theme that makes the window hard to use.
    command('theme-standard', `Use ${PRODUCT}’s Own Look`),
  ];
  // The standard one, but for a panel, in which only the app can copy.
  const copies = (isCut: boolean): MenuItemConstructorOptions => ({
    label: isCut ? 'Cut' : 'Copy',
    accelerator: `CommandOrControl+${isCut ? 'X' : 'C'}`,
    click: () => {
      if (panels?.copy(isCut)) return;
      if (process.platform === 'darwin') Menu.sendActionToFirstResponder(isCut ? 'cut:' : 'copy:');
      else if (isCut) webContents.getFocusedWebContents()?.cut();
      else webContents.getFocusedWebContents()?.copy();
    },
  });
  const edit: MenuItemConstructorOptions[] = [
    { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
    copies(true), copies(false), { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }, { type: 'separator' },
    { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
  ];
  const forDevelopment: MenuItemConstructorOptions[] = isDevelopment ? [{ type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }] : [];
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([{ role: 'appMenu' }, { label: 'Edit', submenu: edit }, { label: 'View', submenu: [...view, ...forDevelopment] }, { role: 'windowMenu' }]),
  );
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', bringForward);
  app.on('activate', bringForward);
  app.on('before-quit', () => {
    isQuitting = true;
    starts.done();
    showNotice(null); // A click could no longer open the chat.
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(async () => {
    app.setName(PRODUCT);
    if (!app.isPackaged) app.dock?.setIcon(icon); // From the source the Dock would show the icon of Electron.
    // Copying text is the only thing the page may do. It cannot read the clipboard.
    const mayUse = (permission: string) => permission === 'clipboard-sanitized-write';
    session.defaultSession.setPermissionRequestHandler((_, permission, allow) => allow(mayUse(permission)));
    session.defaultSession.setPermissionCheckHandler((_, permission) => mayUse(permission));
    // A locked screen can leave the window in front.
    powerMonitor.on('lock-screen', () => setFront(false));
    powerMonitor.on('unlock-screen', () => setFront(window?.isFocused() ?? false));
    powerMonitor.on('resume', () => tell({ type: 'awake' }));
    setMenu();
    await starts.ask(isHidden ? () => Promise.resolve(process.env.PUFFIN_TEST_SHIFT === '1') : () => desktop.isShiftHeld());
    openWindow();
  });
} else {
  app.quit();
}
