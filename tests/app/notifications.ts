import type { Puffin } from './driver.ts';

interface Shown {
  title: string;
  body: string;
  isSilent: boolean;
  isClosed: boolean;
}

/** Keeps what would be shown, and shows nothing. A hidden app never shows one. */
export const listen = ({ app }: Puffin) =>
  app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    const closed = new Set<Electron.Notification>();
    Object.assign(globalThis, { shown, closed });
    Notification.prototype.show = function (this: Electron.Notification) {
      shown.push(this);
    };
    Notification.prototype.close = function (this: Electron.Notification) {
      closed.add(this);
    };
  });

export const shown = ({ app }: Puffin): Promise<Shown[]> =>
  app.evaluate(() => {
    const { shown, closed } = globalThis as unknown as { shown: Electron.Notification[]; closed: Set<Electron.Notification> };
    return shown.map((one) => ({ title: one.title, body: one.body, isSilent: one.silent, isClosed: closed.has(one) }));
  });

export const last = async (puffin: Puffin) => (await shown(puffin)).at(-1);

/** The window of a test never really has the focus. */
export const isInFront = ({ app }: Puffin, isFront: boolean) =>
  app.evaluate(({ BrowserWindow }, name) => void BrowserWindow.getAllWindows()[0]!.emit(name), isFront ? 'focus' : 'blur');

export const does = ({ app }: Puffin, name: string) =>
  app.evaluate((_, name) => void (globalThis as unknown as { shown: Electron.Notification[] }).shown.at(-1)!.emit(name), name);
