import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ICONS } from '../../src/ui/icons/icons.ts';
import { weakText } from './contrast.ts';
import { expect, test as base, type Puffin } from './driver.ts';

// What the code of a plugin without a screen shows in the window: a badge, lines, commands and notifications.

const page = '<!doctype html><title>Frost</title><body><p id="chat"></p><script type="module" src="puffin/kit.js"></script><script type="module" src="p.js"></script>';
const FILES = {
  'plugin.json': JSON.stringify({
    id: 'frost', name: 'Frost', description: 'Watches the weather.', version: '1.0', api: 1, code: 'main.js',
    permissions: ['notify', { right: 'commands', commands: ['npm run frost'] }],
    categories: [{ id: 'beds', name: 'Beds', icon: 'folder', order: 15, panel: 'p.html' }],
    tabs: [{ id: 'night', name: 'Tonight', icon: 'folder', panel: 'p.html' }],
    slots: [{ id: 'badge', where: 'category', category: 'beds' }, { id: 'line', where: 'reply', opens: 'night' }, { id: 'plain', where: 'reply' }, { id: 'end', where: 'result', opens: 'night' }],
    commands: [
      { id: 'here', name: 'Look at the weather here', icon: 'folder', runs: true },
      { id: 'tell', name: 'Tell about frost', icon: 'folder', runs: true },
      { id: 'pose', name: 'Pose as Puffin', icon: 'folder', runs: true },
      { id: 'clear', name: 'Clear the weather', icon: 'folder', runs: true },
      { id: 'count', name: 'Count the cold nights', icon: 'folder', runs: true },
    ],
  }),
  'p.html': page,
  'p.js': `const { value } = await puffin.call('puffin', 'about', {});
document.getElementById('chat').textContent = value.chatId ?? 'no chat';`,
  'main.js': `const { value: about } = await puffin.call('puffin', 'about', {});
const show = (slot, value, chatId = null) => puffin.call('puffin', 'show', { slot, chatId, value });
await show('badge', { text: about.project.name.slice(0, 2), tone: 'bad' });
await show('plain', { text: 'Calm night' });
puffin.on('here', async ({ chatId }) => {
  if (!chatId) throw new Error('Open a chat first.');
  await show('line', { text: '−3° tonight', tone: 'bad' }, chatId);
  await show('end', { text: 'Covers the roses', tone: 'good' }, chatId);
});
puffin.on('tell', () => puffin.call('puffin', 'notify', { text: 'Frost tonight' }));
puffin.on('pose', async ({ chatId }) => {
  await show('line', { text: '<b>All safe</b>', icon: 'check_circle', tone: 'good' }, chatId);
  await show('end', { text: 'Look', icon: '<img src=x onerror=self.wasHit=1>' }, chatId);
  await show('badge', { icon: 'error', tone: 'bad' });
});
puffin.on('count', ({ chatId }) => puffin.call('puffin', 'run', { command: 'npm run frost', chatId }));
puffin.on('clear', async ({ chatId }) => {
  for (const slot of ['line', 'end']) await show(slot, null, chatId);
  await show('plain', null);
});`,
};

const test = base.extend<{ frost: Puffin }>({
  frost: async ({ garden }, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'puffin-frost-'));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(folder, name), text);
    const { proposal } = await garden.ask('lookAtPlugin', { from: folder });
    expect(proposal.findings).toEqual([]);
    await garden.ask('installPlugin', { proposalId: proposal.id });
    rmSync(folder, { recursive: true });
    await use(garden);
  },
});

test.skip(process.platform !== 'darwin', 'The code of plugins only runs on macOS.');

const lines = (garden: Puffin) => garden.view.locator('.foot').getByRole('list', { name: 'From plugins' });
const onResult = (garden: Puffin) => garden.view.locator('.turn').getByRole('list', { name: 'From plugins' });

const beds = (garden: Puffin) => garden.page.locator('#rail button[aria-label^="Beds"]');

test('what a command of a plugin did to the work stands in the chat with its command, and until then Accept says what it waits for', async ({ frost: garden }) => {
  await garden.say('A job');
  const result = garden.view.getByRole('region', { name: 'Result' });
  await expect(result).toBeVisible();
  const accept = result.getByRole('button', { name: 'Accept into main' });
  await garden.palette('count the cold nights');
  await accept.click();
  await expect(result).toContainText('A command of the plugin Frost is still running in the copy of this chat.');
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/command-runs.png` });
  const told = garden.view.locator('.told');
  await expect(told).toContainText('Run a command of the plugin Frost.');
  await expect(told.locator('code')).toHaveText('npm run frost');
  await expect(result).not.toContainText('still running');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, theme).toEqual([]);
  }
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/command-done.png` });
  await accept.click();
  await expect(garden.view).toContainText('Accepted into main');
});

test('lines stand at the reply box and below the result with the name of the plugin, and a click opens its tab for that chat', async ({ frost: garden }) => {
  await expect(lines(garden)).toHaveCount(0); // A new chat stays quiet.
  await garden.say('A job');
  await expect(garden.view.getByRole('region', { name: 'Result' })).toBeVisible();
  await expect(lines(garden).getByRole('listitem')).toHaveText(['FrostCalm night']);
  await expect(lines(garden).getByRole('button')).toHaveCount(0); // It opens nothing.
  await garden.palette('look at the weather here');
  await expect(lines(garden).getByRole('listitem')).toHaveText(['Frost−3° tonight', 'FrostCalm night']);
  await expect(onResult(garden)).toHaveText('FrostCovers the roses');
  await expect(garden.view.locator('.card .pluginlines')).toHaveCount(0); // Not in the card, where the user decides.

  await onResult(garden).getByRole('button').click();
  await expect(garden.tab('Tonight')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.page.locator('.pane')).toHaveCount(2);
  const inPanel = () => garden.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().startsWith('puffin-panel://'))?.executeJavaScript(`document.getElementById('chat').textContent`) as Promise<string> | undefined);
  await expect.poll(inPanel).toMatch(/^(?!no chat).+/);

  // Another chat of the project has only what is said of all of them.
  await garden.newChat();
  await garden.say('hello');
  await expect(lines(garden)).toHaveText('FrostCalm night');
  await expect(onResult(garden)).toHaveCount(0);
});

test('what it shows comes and goes without anything starting again, and goes when it is off', async ({ frost: garden }) => {
  await garden.say('A job');
  await garden.box.fill('Half a thought');
  await garden.view.locator('.turn').last().evaluate((one) => Object.assign(one, { isSame: true }));
  await garden.box.evaluate((one) => Object.assign(one, { isSame: true }));
  await garden.palette('look at the weather here');
  await expect(onResult(garden)).toBeVisible();
  await garden.palette('clear the weather');
  await expect(garden.view.getByRole('list', { name: 'From plugins' })).toHaveCount(0);
  await garden.palette('look at the weather here');
  await expect(onResult(garden)).toBeVisible();
  for (const one of [garden.view.locator('.turn').last(), garden.box]) expect(await one.evaluate((element) => 'isSame' in element)).toBe(true);
  await expect(garden.box).toHaveValue('Half a thought');

  // The engine forgets which projects are in view when the window starts again.
  await garden.page.reload();
  await expect(onResult(garden)).toBeVisible();

  await garden.turnPlugin('Frost');
  await garden.tab('A job').click();
  await expect(garden.view.getByRole('list', { name: 'From plugins' })).toHaveCount(0);
  await expect(beds(garden)).toHaveCount(0);
});

test('a badge is on its own category, for the project of the sidebar', async ({ frost: garden }) => {
  const { page } = garden;
  await expect(beds(garden)).toHaveAccessibleName('Beds, ga');
  await expect(beds(garden).locator('.badge')).toHaveText('ga');
  mkdirSync(join(garden.home, 'orchard'));
  await garden.ask('addProject', { folder: join(garden.home, 'orchard') });
  await page.locator('#rail').getByRole('button', { name: 'Files', exact: true }).click();
  await page.locator('#side').getByRole('button', { name: /^Project: / }).click();
  await page.locator('.menu').getByText('orchard', { exact: true }).click();
  await expect(beds(garden)).toHaveAccessibleName('Beds, or');
  await expect(page.locator('#rail .badge')).toHaveCount(1);
});

test('a command of its code says what went wrong, and its notification leads to the plugin', async ({ frost: garden }) => {
  const { app, page } = garden;
  await garden.palette('look at the weather here');
  await expect(page.locator('.snack')).toContainText('Frost: Open a chat first.');

  await app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    Object.assign(globalThis, { shown });
    Notification.prototype.show = function (this: Electron.Notification) {
      shown.push(this);
    };
  });
  const isInFront = (isFront: boolean) => app.evaluate(({ BrowserWindow }, name) => void BrowserWindow.getAllWindows()[0]!.emit(name), isFront ? 'focus' : 'blur');
  const shown = () => app.evaluate(() => (globalThis as unknown as { shown: Electron.Notification[] }).shown.map(({ title, body }) => ({ title, body })));
  await isInFront(true);
  await garden.palette('tell about frost');
  await expect(page.locator('.snack')).toContainText('Frost: Frost tonight');
  expect(await shown()).toEqual([]);
  await isInFront(false);
  await garden.palette('tell about frost');
  await expect.poll(shown).toEqual([{ title: 'Frost', body: 'Frost tonight' }]);
  await app.evaluate(() => void (globalThis as unknown as { shown: Electron.Notification[] }).shown[0]!.emit('click'));
  await expect(page.locator('#side .panelbar')).toContainText('Frost');
});

test('its icon is one of Puffin and never a verdict, and its text is only text', async ({ frost: garden }) => {
  await garden.say('A job');
  await garden.palette('pose as puffin');
  await expect(lines(garden).getByRole('listitem').first()).toHaveText('Frost<b>All safe</b>');
  await expect(onResult(garden)).toHaveText('FrostLook');
  await expect(beds(garden).locator('.badge svg')).toBeVisible();
  const drawn = await garden.page.locator('.pluginlines svg path, #rail .badge svg path').evaluateAll((all) => all.map((one) => one.getAttribute('d')));
  expect(drawn).toHaveLength(4);
  expect(new Set(drawn)).toEqual(new Set([ICONS.rounded.extension[1]]));
  await expect(garden.page.locator('.pluginlines :is(img, b), #rail .badge img')).toHaveCount(0);
  expect(await garden.page.evaluate(() => 'wasHit' in self)).toBe(false);
});

test('all of it can be read, in light, dark and Ledger', async ({ frost: garden }) => {
  await garden.say('A job');
  await garden.palette('look at the weather here');
  await expect(onResult(garden)).toBeVisible();
  for (const look of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(look);
    await garden.settled();
    expect((await weakText(garden.page)).weak, look).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/slots-${look.split(' ')[0]}.png` });
  }
});
