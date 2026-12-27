import { expect, test, type Puffin } from './driver.ts';

interface Shown {
  title: string;
  body: string;
  isSilent: boolean;
  isClosed: boolean;
}

/** Keeps what would be shown, and shows nothing. A hidden app never shows one. */
const listen = ({ app }: Puffin) =>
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

const shown = ({ app }: Puffin): Promise<Shown[]> =>
  app.evaluate(() => {
    const { shown, closed } = globalThis as unknown as { shown: Electron.Notification[]; closed: Set<Electron.Notification> };
    return shown.map((one) => ({ title: one.title, body: one.body, isSilent: one.silent, isClosed: closed.has(one) }));
  });

const last = async (puffin: Puffin) => (await shown(puffin)).at(-1);

/** The window of a test never really has the focus. */
const isInFront = ({ app }: Puffin, isFront: boolean) =>
  app.evaluate(({ BrowserWindow }, name) => void BrowserWindow.getAllWindows()[0]!.emit(name), isFront ? 'focus' : 'blur');

const does = ({ app }: Puffin, name: string) =>
  app.evaluate((_, name) => void (globalThis as unknown as { shown: Electron.Notification[] }).shown.at(-1)!.emit(name), name);

test('a notification comes while you look elsewhere, goes when the chat is opened, and a click opens the chat', async ({ garden }) => {
  await listen(garden);
  await isInFront(garden, true);
  await garden.send('approval');
  await expect(garden.view.getByRole('region', { name: 'Approval' })).toBeVisible();

  // In front, but the chat is not in view.
  await garden.newChat();
  await garden.send('Ask me a question');
  await expect(garden.view.getByText('Which days should the warning cover?')).toBeVisible();
  await garden.newChat();
  await garden.page.waitForTimeout(1200);
  expect(await shown(garden)).toEqual([]); // You saw both.

  await isInFront(garden, false);
  await garden.say('Hello');
  await expect.poll(() => last(garden)).toEqual({ title: 'Hello', body: 'Done', isSilent: true, isClosed: false });
  await isInFront(garden, true);
  await expect.poll(async () => (await last(garden))!.isClosed).toBe(true); // It is in view.

  garden.holdAfter('This is');
  await garden.send('long');
  await garden.wrote('This is');
  await garden.newChat();
  garden.goOn();
  await expect.poll(async () => (await shown(garden)).length, { timeout: 20_000 }).toBe(2);
  await does(garden, 'click');
  await expect(garden.view.locator('.bubble').first()).toHaveText('Hello');
  await expect.poll(async () => (await last(garden))!.isClosed).toBe(true);
});

test('with the window closed the app goes on: several are one, it says no command, and an answer takes it away', async ({ garden }) => {
  await listen(garden);
  await garden.send('approval one');
  await garden.newChat();
  await garden.send('approval two');
  test.skip(process.platform !== 'darwin', 'Elsewhere the app ends with its window.');
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(() => last(garden)).toMatchObject({ title: '2 chats need you', body: 'approval one: Asks for approval\napproval two: Asks for approval' });
  await does(garden, 'click');
  await expect(garden.view.locator('.bubble')).toHaveText('approval one');
  expect(garden.app.windows()).toHaveLength(1); // The same page, so nothing in it was lost.
  await garden.asked();
  await garden.view.getByRole('button', { name: 'Allow once' }).click();
  await garden.finished();
});

test('one switch turns it off, and the settings say when the system does not allow it', async ({ garden }) => {
  await listen(garden);
  await garden.say('Hello');
  await expect.poll(() => last(garden)).toMatchObject({ body: 'Done' });
  await does(garden, 'failed');
  await garden.palette('notifications');
  await expect(garden.view.getByRole('status')).toContainText('Allow notifications for Puffin in System Settings');
  await garden.view.getByRole('switch', { name: 'Show notifications' }).press('Space');
  await expect(garden.view.getByRole('status')).toHaveCount(0);
  await expect.poll(async () => (await last(garden))!.isClosed).toBe(true);
  await garden.newChat();
  await garden.say('Hello again');
  await garden.page.waitForTimeout(1200);
  expect(await shown(garden)).toHaveLength(1);
});
