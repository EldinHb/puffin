import { expect, test } from './driver.ts';
import { does, isInFront, last, listen, shown } from './notifications.ts';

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
  await garden.view.getByRole('switch', { name: 'For chats that you started' }).press('Space');
  await expect(garden.view.getByRole('status')).toHaveCount(1); // The summaries need it too.
  await garden.view.getByRole('switch', { name: 'Summaries' }).press('Space');
  await expect(garden.view.getByRole('status')).toHaveCount(0);
  await expect.poll(async () => (await last(garden))!.isClosed).toBe(true);
  await garden.newChat();
  await garden.say('Hello again');
  await garden.page.waitForTimeout(1200);
  expect(await shown(garden)).toHaveLength(1);
});
