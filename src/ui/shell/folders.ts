import { createStore } from '../lib/store.ts';

// Choosing a folder of the computer that the engine is on: with the dialog of its system in its own window, and with
// one of ours from another device.

/** What is being chosen now. `done` ends it, with null when the user cancels. */
export const folderAsk = createStore<{ title: string; done: (path: string | null) => void } | null>(null);

/** `what` begins the title of our own dialog, which goes on with the name of the computer. */
export function chooseFolder(what = 'Open a folder'): Promise<string | null> {
  if (window.puffin.here.folderDialog) return window.puffin.chooseFolder();
  folderAsk.get()?.done(null);
  return new Promise((resolve) => {
    const ask = {
      title: `${what} on ${window.puffin.here.mac}`,
      done: (path: string | null) => {
        if (folderAsk.get() === ask) folderAsk.set(null);
        resolve(path);
      },
    };
    folderAsk.set(ask);
  });
}
