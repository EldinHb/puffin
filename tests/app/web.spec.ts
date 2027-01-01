import { chromium, type Browser, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Bridge } from '../../src/protocol/index.ts';
import { expect, test, type Puffin } from './driver.ts';

// The page that the engine serves to other devices, in a real browser, against the real engine and the fake agent.
// Tailscale is played, so the address is one of this computer.

const SHOTS = process.env.PUFFIN_SHOTS;

/** Turns remote use on in the app, and gives a pairing link. */
async function link(puffin: Puffin): Promise<string> {
  await puffin.ask('setRemote', { isOn: true });
  let address = '';
  await expect
    .poll(() => puffin.ask('startPairing', {}).then(({ link }) => (address = link), () => ''))
    .toContain('#pair=');
  return address;
}

/** A browser of its own, and what went wrong in its page. */
async function visit(browser: Browser, size = { width: 1280, height: 800 }) {
  const context = await browser.newContext({ viewport: size });
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // Before it is paired, a page asks who it is and hears “not you”, which a browser writes down.
    if (message.type() === 'error' && !message.text().includes('401')) errors.push(message.text());
  });
  return { context, page, errors };
}

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

const view = (page: Page) => page.locator('.content[data-focus]');
const send = async (page: Page, text: string) => {
  const box = view(page).getByRole('textbox', { name: 'Message' });
  await box.fill(text);
  await box.press('Enter');
};

test('a browser pairs, and then chats, answers, adds a file and uses a terminal', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    const address = await link(garden);
    const { page, errors } = await visit(browser);

    // The address was that of something else before, which kept things there.
    await page.goto(new URL('/manifest.webmanifest', address).href);
    await page.evaluate(() => localStorage.setItem('somebody-elses', 'theirs'));
    await page.goto(address);
    await expect(page.getByRole('heading', { name: 'Connect to 127.0.0.1' })).toBeVisible();
    await expect(page).toHaveURL(/\/$/); // The code is gone from the address.
    const kept = () => page.evaluate(() => Object.keys(localStorage));
    expect(await kept()).toEqual(['somebody-elses']);
    await shot(page, 'pair-light');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 360, height: 700 });
    await shot(page, 'pair-dark-narrow');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('textbox', { name: 'Name of this device' }).fill('Test browser');
    // Too many tries by anybody: the code of the link is kept, and works a moment later.
    await page.route('**/pair', (route) => route.fulfill({ status: 429, json: { ok: false, problem: { code: 'too-many', message: 'There were too many tries.', fix: 'Wait a minute, then try again.' } } }), { times: 1 });
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByText('There were too many tries. Wait a minute, then try again.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Code' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Connect' }).click();

    await expect(view(page).getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.whichmac')).toBeVisible();
    await expect(page).toHaveTitle(/: Puffin$/);

    // A message, and an approval.
    await send(page, 'This needs approval');
    const approval = view(page).getByRole('region', { name: 'Approval' });
    await expect(approval).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(700); // A press at once would be meant for what was there before.
    await shot(page, 'approval');
    await approval.getByRole('button', { name: /^Allow( once)?\b/ }).first().click();
    await expect(view(page).getByText(/^Worked for/).last()).toBeVisible({ timeout: 20_000 });

    // A file from this device.
    await view(page).getByRole('button', { name: /^Add files/ }).click();
    const chooser = page.waitForEvent('filechooser');
    const item = page.getByRole('menuitem', { name: /Files from this device/ });
    if (await item.count()) await item.click();
    await (await chooser).setFiles({ name: 'from-afar.txt', mimeType: 'text/plain', buffer: Buffer.from('Written on another device.\n') });
    await expect(view(page).getByText('from-afar.txt').first()).toBeVisible();
    await send(page, 'Here is a file');
    await expect(view(page).locator('.bubble').last()).toContainText('Here is a file', { timeout: 20_000 });
    await expect(view(page).getByText(/^Worked for/).last()).toBeVisible({ timeout: 20_000 });
    await view(page).getByRole('button', { name: /from-afar\.txt/ }).first().click();
    const look = page.getByRole('dialog', { name: /from-afar\.txt/ });
    await shot(page, 'file');
    const download = page.waitForEvent('download');
    await look.getByRole('link', { name: 'Download' }).or(look.getByRole('button', { name: 'Download' })).click();
    expect((await download).suggestedFilename()).toBe('from-afar.txt');
    await page.keyboard.press('Escape');
    await expect(look).toHaveCount(0);

    // The app on the computer sees the same chat, and the file in it.
    await expect(garden.page.locator('#side')).toContainText('This needs approval');

    // A terminal.
    await page.keyboard.press('Control+b');
    await page.keyboard.press('t');
    const terminal = view(page).locator('.xterm-accessibility-tree');
    await expect(terminal).toContainText('garden %', { timeout: 20_000 });
    await page.keyboard.type('from afar\n');
    await expect(terminal).toContainText('You typed: from afar');
    await shot(page, 'terminal');

    // It stays paired over a new load.
    await page.reload();
    await expect(terminal).toContainText('You typed: from afar', { timeout: 20_000 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 390, height: 760 });
    await page.waitForTimeout(700);
    await shot(page, 'dark-narrow');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Remote use is turned off on the computer, and on again.
    await garden.ask('setRemote', { isOn: false });
    await expect(page.getByRole('dialog', { name: /^Remote is off on / })).toBeVisible({ timeout: 20_000 });
    await shot(page, 'remote-off');
    expect(errors.filter((error) => !/WebSocket|ERR_CONNECTION|Failed to load resource/.test(error))).toEqual([]);
    errors.length = 0;
    await garden.ask('setRemote', { isOn: true });
    await expect(page.getByRole('dialog', { name: /^Remote is off on / })).toHaveCount(0, { timeout: 40_000 });

    // The device is removed on the computer, and what it kept is gone.
    const deviceId = await page.evaluate(async () => ((await (await fetch('/me')).json()) as { value: { deviceId: string } }).value.deviceId);
    // The new load fails, so what is kept has to be gone before it.
    expect((await kept()).filter((key) => key.startsWith('puffin:'))).not.toEqual([]);
    await page.route((url) => url.pathname === '/', (route) => route.abort());
    const load = page.waitForEvent('requestfailed', (one) => one.isNavigationRequest());
    await garden.ask('removeDevice', { deviceId });
    await load;
    await page.unrouteAll();
    await page.goto(new URL('/manifest.webmanifest', address).href);
    expect(await kept()).toEqual(['somebody-elses']);
    await page.goto(new URL('/', address).href);
    await expect(page.getByRole('heading', { name: 'This device was removed' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Type a new code' }).click();
    await expect(page.getByRole('textbox', { name: 'Code' })).toBeVisible();
    expect(await kept()).toEqual(['somebody-elses']);
    await shot(page, 'removed');
  } finally {
    await browser.close();
  }
});

test('a browser that emptied its storage has only its cookie left, and pairs again in the same place', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    const { page } = await visit(browser);
    await page.goto(await link(garden));
    await page.getByRole('textbox', { name: 'Name of this device' }).fill('Test browser');
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(view(page).getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Code' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('textbox', { name: 'Code' }).fill((await link(garden)).split('=')[1]!);
    await page.getByRole('textbox', { name: 'Name of this device' }).fill('Test browser'); // The name is still its own.
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(view(page).getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
  } finally {
    await browser.close();
  }
});

test('the built-in tools work from a browser, and what only the computer can do says so', async ({ puffin }) => {
  puffin.makeGit('garden-planner');
  await puffin.chooseFolder();
  mkdirSync(join(puffin.home, 'greenhouse'));
  const browser = await chromium.launch();
  try {
    const { page, errors } = await visit(browser);
    // The socket of the page goes through the test, which can cut it.
    let isCut = false;
    let cut = () => {};
    await page.routeWebSocket(/\/socket$/, (socket) => {
      if (isCut) return void socket.close();
      socket.connectToServer();
      cut = () => void socket.close();
    });
    await page.goto(await link(puffin));
    await page.getByRole('button', { name: 'Connect' }).click();
    const side = page.locator('#side');
    const rail = (name: string) => page.locator('#rail').getByRole('button', { name, exact: true });
    await expect(view(page).getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });

    // Files, with the editor. The fake engine plays the files, the search and git.
    await rail('Files').click();
    await side.getByText('README.md', { exact: true }).click();
    const editor = view(page).locator('.cm-content');
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.type('carrots');
    await expect(editor).toContainText('carrots');
    await page.keyboard.press('Meta+s');
    await expect(view(page).getByRole('button', { name: 'Save' })).toHaveCount(0);
    await shot(page, 'files');

    await rail('Search').click();
    await side.getByRole('textbox', { name: 'Search in files' }).fill('frost');
    await expect(side.getByRole('status')).toContainText(/\d+ lines? in \d+ files?/);

    await rail('Git').click();
    await side.getByRole('textbox', { name: 'What did you change?' }).fill('Beds');
    await shot(page, 'git');

    await rail('Board').click();
    await expect(side).not.toBeEmpty();
    await shot(page, 'board');
    await rail('Schedules').click();
    await expect(side).not.toBeEmpty();
    await shot(page, 'schedules');

    // The connection goes. Said in the title bar, and buttons that change work are off.
    await rail('Git').click();
    isCut = true;
    cut();
    const connection = page.locator('.connection');
    await expect(connection).toContainText('does not answer. Puffin keeps trying.');
    await expect(side.getByRole('button', { name: /^Commit/ })).toHaveAttribute('aria-disabled', 'true');
    await shot(page, 'offline');
    isCut = false;
    await connection.getByRole('button', { name: 'Try now' }).click();
    await expect(connection).toHaveCount(0);
    await expect(side.getByRole('button', { name: /^Commit/ })).not.toHaveAttribute('aria-disabled', 'true');

    // The browser of the computer, with the pages and their pictures.
    await rail('Projects and chats').click();
    await page.getByRole('button', { name: 'Open in this pane' }).click();
    await page.getByRole('menuitem', { name: /^Browser/ }).click();
    const address = view(page).getByRole('textbox', { name: 'Address' });
    await address.fill('localhost:3000/garden');
    await address.press('Enter');
    await expect(view(page).getByRole('button', { name: 'Load again' })).toBeEnabled();
    const seen = await page.evaluate(async () => {
      const { puffin } = window as unknown as { puffin: Bridge };
      const reply = await puffin.browse('pages', {});
      const one = reply.ok ? reply.value.pages.find(({ address }) => address.includes('/garden')) : undefined;
      if (!one) return null;
      return new Promise<{ width: number; height: number; isPicture: boolean } | string>((resolve) => {
        const followed = puffin.afar!.followPage(
          one.id,
          { width: 390, height: 600, scale: 1 },
          async ({ picture, width, height }) => {
            const image = new Image();
            image.src = picture;
            await image.decode();
            followed.end();
            resolve({ width, height, isPicture: image.naturalWidth > 0 });
          },
          ({ message }) => resolve(message),
        );
      });
    });
    expect(seen).toEqual({ width: 390, height: 600, isPicture: true });
    await shot(page, 'browser-tab');

    // What is not there from another device.
    await page.locator('#rail').getByRole('button', { name: 'Settings' }).click();
    await expect(side).not.toContainText('Browser');
    await side.getByRole('button', { name: /^Notifications/ }).click();
    await shot(page, 'notifications');


    // A folder of the computer, in a dialog of the page.
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('Open a folder');
    await page.keyboard.press('Enter');
    const folders = page.getByRole('dialog', { name: /^Open a folder on / });
    await folders.getByRole('button', { name: /greenhouse/ }).or(folders.getByRole('option', { name: /greenhouse/ })).first().click();
    await shot(page, 'folders');
    await folders.getByRole('button', { name: 'Open “greenhouse”' }).click();
    await expect(folders).toHaveCount(0);
    await expect(view(page).getByRole('button', { name: 'Project: greenhouse' })).toBeVisible();

    // "~" is the home folder of the computer, from wherever one is.
    const home = await page.evaluate(() => (window as unknown as { puffin: Bridge }).puffin.request('listFolders', { path: null }).then((reply) => (reply.ok ? reply.value.path : '')));
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('Open a folder');
    await page.keyboard.press('Enter');
    const field = folders.getByRole('textbox', { name: /type a path/i });
    await field.fill('/');
    await field.press('Enter');
    await expect(folders.locator('.folderpath code')).toHaveText('/');
    await field.fill('~');
    await field.press('Enter');
    await expect(folders.locator('.folderpath code')).toHaveText(home);
    await page.keyboard.press('Escape');

    // What is typed before the first list comes stays.
    await page.evaluate(() => {
      const { puffin } = window as unknown as { puffin: Bridge };
      const ask = puffin.request.bind(puffin);
      puffin.request = (async (...given: Parameters<typeof ask>) => {
        const reply = await ask(...given);
        if (given[0] === 'listFolders') await new Promise((resolve) => setTimeout(resolve, 1500));
        return reply;
      }) as typeof ask;
    });
    await page.keyboard.press('Meta+k');
    await page.keyboard.type('Open a folder');
    await page.keyboard.press('Enter');
    await field.fill('/');
    await expect(folders.locator('.folderpath code')).toHaveText(/./);
    await page.waitForTimeout(2000);
    await expect(field).toHaveValue('/');
    await page.keyboard.press('Escape');

    expect(errors.filter((error) => !/WebSocket|Failed to load resource/.test(error))).toEqual([]);
  } finally {
    await browser.close();
  }
});

const PLUGIN = {
  'plugin.json': JSON.stringify({
    id: 'garden-tools', name: 'Garden tools', description: 'For the garden.', version: '1.0', api: 1, permissions: [],
    categories: [{ id: 'beds', name: 'Beds', icon: 'folder', order: 15, panel: 'beds.html' }],
  }),
  'beds.html': '<!doctype html><title>Beds</title><body>Beds',
};

test('a plugin that the user added is not drawn from another device, and stays on', async ({ garden }) => {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-tools-')); // Puffin takes no plugin from a folder of its own.
  for (const [name, text] of Object.entries(PLUGIN)) writeFileSync(join(folder, name), text);
  const { proposal } = await garden.ask('lookAtPlugin', { from: folder });
  await garden.ask('installPlugin', { proposalId: proposal.id });
  rmSync(folder, { recursive: true });
  await expect(garden.page.locator('#rail').getByRole('button', { name: 'Beds' })).toBeVisible();

  const browser = await chromium.launch();
  try {
    const { page, errors } = await visit(browser);
    await page.goto(await link(garden));
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(view(page).getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
    await page.locator('#rail').getByRole('button', { name: 'Plugins', exact: true }).click();
    await expect(page.locator('#rail').getByRole('button', { name: 'Beds' })).toHaveCount(0);
    const row = page.locator('#side .item').filter({ hasText: 'Garden tools' });
    await expect(row).toContainText('Not drawn here');
    await row.click();
    await expect(view(page)).toContainText('Its own tabs and panels only show on');
    await expect(view(page).getByRole('switch', { name: 'Garden tools' })).toBeChecked();
    await shot(page, 'plugin');
    // The window on the computer has it as before.
    await expect(garden.page.locator('#rail').getByRole('button', { name: 'Beds' })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a page of the browser is one for all devices: also after the app there was closed, and while a chat can still come back', async ({ garden }) => {
  const pagesThere = () =>
    garden.page.evaluate(async () => {
      const reply = await (window as unknown as { puffin: Bridge }).puffin.browse('pages', {});
      return reply.ok ? reply.value.pages.map(({ address }) => address).filter(Boolean) : [];
    });
  const openBrowser = async (on: Page, at: string) => {
    await on.keyboard.press('Meta+k');
    await on.keyboard.type('Open a browser');
    await on.keyboard.press('Enter');
    const address = on.locator('.content[data-focus]').getByRole('textbox', { name: 'Address' });
    if (at) {
      await address.fill(at);
      await address.press('Enter');
    }
    await expect(address).toHaveValue(/localhost:3000\/garden/);
  };
  await garden.say('Hello');
  await openBrowser(garden.page, 'localhost:3000/garden');

  const browser = await chromium.launch();
  try {
    const { page, errors } = await visit(browser);
    await page.goto(await link(garden));
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.locator('#rail').getByRole('button', { name: 'Projects and chats' }).click({ timeout: 20_000 });
    await page.locator('#side .chatrow').filter({ hasText: 'Hello' }).locator('.item').click();
    const typed: Record<string, unknown>[] = [];
    page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
      const said = JSON.parse(String(payload)) as { method?: string; params?: { input?: Record<string, unknown> } };
      if (said.method === 'inputPage') typed.push(said.params!.input!);
    }));
    await page.reload(); // So that the socket is one that is listened to.
    await expect(page.locator('.whichmac')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('#side .chatrow').filter({ hasText: 'Hello' })).toBeVisible();
    await openBrowser(page, '');
    expect(await pagesThere()).toEqual(['http://localhost:3000/garden']);

    const picture = page.getByRole('group', { name: /^Live picture of the page/ });
    await expect(picture.locator('img')).toBeVisible();
    await picture.click({ position: { x: 20, y: 20 } });
    await expect(page.getByRole('textbox', { name: 'Typing in the page' })).toBeFocused();
    const keyboard = await page.context().newCDPSession(page);
    await keyboard.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
    await keyboard.send('Input.insertText', { text: 'にほん' });
    await page.keyboard.press('a');
    await expect.poll(() => typed.filter(({ type }) => type === 'key').map(({ key }) => key)).toEqual(['a']);
    expect(typed.filter(({ type }) => type === 'text').map(({ text }) => text)).toEqual(['にほん']);
    expect(typed.some(({ type }) => type === 'compose')).toBe(true);
    await expect(page.getByRole('textbox', { name: 'Typing in the page' })).toHaveValue('');

    // The app there closes, and the engine goes on for the device. The page comes back once, and not once for each.
    await garden.app.close();
    await expect.poll(() => page.evaluate(() => (window as unknown as { puffin: Bridge }).puffin.browse('pages', {}).then((reply) => (reply.ok ? '' : reply.problem.code)))).toBe('app-closed');
    // A device that has no tab with a page yet can ask for the app too, and gets its page once that is open.
    const other = await visit(browser);
    // The code comes from the device that is still there: one of the app would have ended with its window.
    const later = await page.evaluate(() => (window as unknown as { puffin: Bridge }).puffin.request('startPairing', {}).then((reply) => (reply.ok ? reply.value.link : reply.problem.message)));
    await other.page.goto(later);
    await other.page.getByRole('textbox', { name: 'Name of this device' }).fill('Other browser');
    await other.page.getByRole('button', { name: 'Connect' }).click();
    await expect(other.page.locator('.whichmac')).toBeVisible({ timeout: 20_000 });
    await other.page.keyboard.press('Meta+k');
    await other.page.keyboard.type('Open a browser');
    await other.page.keyboard.press('Enter');
    await other.page.getByRole('button', { name: 'Open Puffin there' }).click();
    // Here it cannot be opened from a device, so it is opened by hand.
    await expect(other.page.locator('.snack')).not.toContainText('Open Puffin there');
    await garden.open();
    await expect(view(other.page).getByRole('textbox', { name: 'Address' })).toBeVisible({ timeout: 20_000 });
    await expect.poll(pagesThere).toContain('http://localhost:3000/garden');
    await page.waitForTimeout(1000);
    expect(await pagesThere()).toEqual(['http://localhost:3000/garden']);
    await expect(view(page).getByRole('button', { name: 'Load again' })).toBeEnabled();

    // Its chat goes on the computer, where that can be undone for longer than a device would know of.
    await garden.page.locator('#side .chatrow').filter({ hasText: 'Hello' }).locator('.item').press('Delete');
    await expect(garden.page.getByRole('button', { name: 'Undo' })).toBeVisible();
    await page.waitForTimeout(3000);
    expect(await pagesThere()).toEqual(['http://localhost:3000/garden']);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a browser that cannot keep anything says so, and no code or device is lost to it', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    const address = await link(garden);
    const connect = async (page: Page) => {
      await page.goto(address);
      await page.getByRole('textbox', { name: 'Name of this device' }).fill('Full browser');
      await page.getByRole('button', { name: 'Connect' }).click();
    };

    // Blocked altogether: it says so, and does not load itself over and over.
    const blocked = await visit(browser);
    await blocked.page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('Blocked.', 'SecurityError'); } }));
    let loads = 0;
    blocked.page.on('load', () => loads++);
    await blocked.page.goto(address);
    await expect(blocked.page.getByRole('heading', { name: 'Puffin cannot start here' })).toBeVisible();
    await blocked.page.waitForTimeout(6000);
    expect(loads).toBe(1);

    // Full before pairing: nothing is sent, and the code stays good.
    const full = await visit(browser);
    await full.page.addInitScript(() => (Storage.prototype.setItem = () => { throw new DOMException('Full.', 'QuotaExceededError'); }));
    await connect(full.page);
    await expect(full.page.getByRole('status').or(full.page.locator('.pairpage')).first()).toContainText('does not let Puffin keep anything');

    // Full right after: the device takes itself away again, and the name is free.
    const filling = await visit(browser);
    await filling.page.addInitScript(() => {
      const set = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')!.value as (name: string, value: string) => void;
      Storage.prototype.setItem = function (name, value) {
        if (name === 'puffin-device') throw new DOMException('Full.', 'QuotaExceededError');
        set.call(this, name, value);
      };
    });
    await connect(filling.page);
    await expect(filling.page.locator('.pairpage')).toContainText('You need a new code.');
    await expect(filling.page.locator('.pairpage')).not.toContainText('Settings, Remote on');

    const later = await visit(browser);
    await later.page.goto(await link(garden));
    await later.page.getByRole('textbox', { name: 'Name of this device' }).fill('Full browser');
    await later.page.getByRole('button', { name: 'Connect' }).click();
    await expect(later.page.locator('.whichmac')).toBeVisible({ timeout: 20_000 });
  } finally {
    await browser.close();
  }
});

test('a tab that hears of its removal late leaves the pairing that another tab made since', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    const { context, page: old } = await visit(browser);
    // What the computer says to the old tab waits, as for a tab that the system put to sleep.
    const held: (() => void)[] = [];
    let isAsleep = false;
    await old.routeWebSocket(/\/socket$/, (socket) => {
      const server = socket.connectToServer();
      const pass = (deliver: () => unknown) => void (isAsleep ? held.push(() => void deliver()) : deliver());
      server.onMessage((message) => pass(() => socket.send(message)));
      server.onClose((code, reason) => pass(() => socket.close({ code, reason })));
    });
    const pair = async (page: Page, name: string) => {
      await page.goto(await link(garden));
      await page.getByRole('textbox', { name: 'Name of this device' }).fill(name);
      await page.getByRole('button', { name: 'Connect' }).click();
      await expect(page.locator('.whichmac')).toBeVisible({ timeout: 20_000 });
    };
    await pair(old, 'First');
    const { deviceId } = await old.evaluate(() => fetch('/me', { headers: { 'x-puffin-proof': localStorage.getItem('puffin-proof')! } }).then(async (reply) => ((await reply.json()) as { value: { deviceId: string } }).value));

    isAsleep = true;
    await garden.ask('removeDevice', { deviceId });
    const later = await context.newPage();
    await pair(later, 'Second');
    const kept = () => later.evaluate(() => [localStorage.getItem('puffin-proof'), localStorage.getItem('puffin-device')]);
    const before = await kept();

    const loaded = old.waitForEvent('load');
    isAsleep = false;
    held.splice(0).forEach((deliver) => deliver());
    await loaded;
    await expect(old.locator('.whichmac')).toBeVisible({ timeout: 20_000 }); // It goes on as the new device.
    expect(await kept()).toEqual(before);
    await later.reload();
    await expect(later.locator('.whichmac')).toBeVisible({ timeout: 20_000 });
  } finally {
    await browser.close();
  }
});

test('without a connection a message goes on its way and arrives once, and a dialog still closes', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    const { page } = await visit(browser);
    let isCut = false;
    let cut = () => {};
    await page.routeWebSocket(/\/socket$/, (socket) => {
      if (isCut) return void socket.close();
      socket.connectToServer();
      cut = () => void socket.close();
    });
    await page.goto(await link(garden));
    await page.getByRole('textbox', { name: 'Name of this device' }).fill('Train');
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(view(page).getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
    await send(page, 'Water the beans');
    await expect(view(page).locator('.bubble', { hasText: 'Water the beans' })).toHaveCount(1);
    const chat = page.getByRole('tab', { selected: true });
    const name = (await chat.getAttribute('aria-label')) ?? (await chat.textContent())!;

    await page.locator('#rail').getByRole('button', { name: 'Settings' }).click();
    await page.locator('#side').getByRole('button', { name: /^Remote/ }).click();
    await view(page).getByRole('button', { name: 'Add a device' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a device' });
    await expect(dialog.getByRole('img', { name: /QR code/ })).toBeVisible();
    isCut = true;
    cut();
    await expect(dialog).toContainText('the connection broke');
    await expect(dialog.getByRole('img', { name: /QR code/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    await page.getByRole('tab', { name }).first().click();
    await send(page, 'And the peas');
    await expect(view(page).getByRole('textbox', { name: 'Message' })).toHaveText('');
    await expect(page.locator('.connection')).toBeVisible(); // So it was written without one.
    isCut = false;
    await expect(page.locator('.connection')).toHaveCount(0, { timeout: 20_000 }); // It finds its way back by itself.
    const peas = view(page).locator('.bubble', { hasText: 'And the peas' });
    await expect(peas).toHaveCount(1);
    await page.reload();
    await expect(peas).toHaveCount(1, { timeout: 20_000 });
  } finally {
    await browser.close();
  }
});
