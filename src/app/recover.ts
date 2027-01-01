import { dialog, type BrowserWindow } from 'electron';
import { PRODUCT } from '../protocol/index.ts';

/** After this many times within the time below, loading the page again does not help. */
const MOST = 3;
const WITHIN = 60_000;

/**
 * When the process of the page is gone, the window would stay blank. This loads the page again; the
 * layout and drafts are saved, and the engine and its agents go on meanwhile. `failing` is for when that does not help.
 */
export function recoverPage(window: BrowserWindow, load: () => void, failing: () => void) {
  let losses: number[] = [];
  window.webContents.on('render-process-gone', (_, { reason }) => {
    if (reason === 'clean-exit' || window.isDestroyed()) return;
    console.error(`The page is gone: ${reason}`);
    const now = Date.now();
    losses = [...losses.filter((at) => now - at < WITHIN), now];
    if (losses.length <= MOST) return load();
    failing();
  });
}

/** For our own window. */
export function offerToQuit(window: BrowserWindow, load: () => void, quit: () => void) {
  void dialog
    .showMessageBox(window, {
      type: 'error',
      message: `The window of ${PRODUCT} keeps failing.`,
      detail: 'Your chats are safe, and agents go on with what they were doing. Quit and start it again. If that does not help, restart the computer.',
      buttons: ['Quit', 'Try once more'],
      defaultId: 0,
      cancelId: 0,
    })
    .then(({ response }) => {
      if (response !== 1) return quit();
      if (!window.isDestroyed()) load();
    });
}
