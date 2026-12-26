import type { Change } from '../../src/protocol/index.ts';
import type { Puffin } from './driver.ts';

// For what the fake agent cannot play: the test says something to the window in the place of the engine.

type Hooked = typeof globalThis & { connection: number; seq: number };

/** Lets the test speak as the engine. */
export async function hook({ app, page }: Puffin) {
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const all = globalThis as Hooked;
    ipcMain.on('engine:connect', (_, connection: number) => (all.connection = connection));
    const contents = BrowserWindow.getAllWindows()[0]!.webContents;
    const send = contents.send.bind(contents);
    contents.send = (channel: string, ...rest: unknown[]) => {
      const { seq } = (rest[1] ?? {}) as { seq?: number };
      if (channel === 'engine:event' && seq !== undefined) all.seq = seq;
      send(channel, ...rest);
    };
  });
  await page.reload();
}

export const tell = ({ app }: Puffin, change: Change) =>
  app.evaluate(({ BrowserWindow }, change) => {
    const { connection, seq } = globalThis as Hooked;
    BrowserWindow.getAllWindows()[0]!.webContents.send('engine:event', connection, { type: 'change', seq, change });
  }, change);
