import { chromium, type Browser, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Puffin } from './driver.ts';
import { watch } from './pull-lists.ts';

// The page for other devices on a phone and a tablet: a real browser with touch, the real engine and the fake agent.

const SHOTS = process.env.PUFFIN_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

/** A paired browser with a touch screen of this size. */
async function device(puffin: Puffin, browser: Browser, size: { width: number; height: number }, prepare?: (page: Page) => Promise<void>) {
  await puffin.ask('setRemote', { isOn: true });
  let address = '';
  await expect.poll(() => puffin.ask('startPairing', {}).then(({ link }) => (address = link), () => '')).toContain('#pair=');
  const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true });
  const asked: string[] = [];
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const typed: { type: string; text?: string; replaces?: number }[] = [];
  page.on('websocket', (socket) => socket.on('framesent', ({ payload }) => {
    const said = JSON.parse(String(payload)) as { method?: string; params?: { input?: (typeof typed)[number] } };
    asked.push(said.method ?? '');
    if (said.params?.input) typed.push(said.params.input);
  }));
  await prepare?.(page);
  await page.goto(address);
  await page.getByRole('textbox', { name: 'Name of this device' }).fill('Test phone');
  await page.getByRole('button', { name: 'Connect' }).tap();
  return { page, errors, asked, typed };
}

/** As a browser that lays a keyboard over the page does: only what is seen gets lower. */
const keyboard = (page: Page, height: number) =>
  page.evaluate((height) => {
    Object.defineProperty(visualViewport!, 'height', { configurable: true, get: () => innerHeight - height });
    visualViewport!.dispatchEvent(new Event('resize'));
  }, height);

/** Nothing leads sideways out of the screen. */
const fits = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

/** What a finger cannot hit well: less than 44 px, of all that can be seen and pressed. */
const small = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('#top button, #work .content button, #side button, #nav button, .menu button, .linebar button')]
      .filter((button) => button.checkVisibility({ visibilityProperty: true }) && !button.closest('[inert]') && !button.matches('.no, .switch, .link, .x'))
      .map((button) => ({ name: button.getAttribute('aria-label') ?? button.textContent, ...button.getBoundingClientRect().toJSON() as DOMRect }))
      .filter(({ width, height }) => width && (width < 43.5 || height < 43.5))
      .map(({ name, width, height }) => `${name} ${Math.round(width)}×${Math.round(height)}`),
  );

test('on a phone: the Inbox, an approval, a message, a diff and Accept', async ({ garden }) => {
  await garden.say('A job in the garden');
  await garden.newChat();
  await garden.box.fill('This needs approval');
  await garden.box.press('Enter');
  const browser = await chromium.launch();
  try {
    const { page, errors } = await device(garden, browser, { width: 390, height: 760 });
    const nav = page.getByRole('navigation', { name: 'Main' });
    const view = page.locator('.content[data-focus]');
    await expect(nav).toBeVisible();
    await expect(page.locator('#rail')).toBeHidden();

    // The Inbox, and what waits there.
    await nav.getByRole('button', { name: /^Inbox, 2 waiting for you/ }).tap();
    await fits(page);
    await shot(page, 'phone-inbox');
    await page.locator('#side .inrow', { hasText: 'Approve: Run a command' }).tap();
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
    await expect(page.locator('#side')).toBeHidden();
    const approval = view.getByRole('region', { name: 'Approval' });
    await expect(approval.locator('.answers button')).toHaveCount(3); // One row: no, once, and the rest.
    await page.waitForTimeout(700); // A press at once would be meant for what was there before.
    await shot(page, 'phone-approval');

    // The wider answers are in a sheet, which Back closes, as it then closes the tab.
    await approval.getByRole('button', { name: 'More answers' }).tap();
    const sheet = page.getByRole('menu', { name: 'More answers' });
    await expect(sheet.getByRole('menuitem', { name: /^Always allow/ })).toBeVisible();
    await shot(page, 'phone-answers');
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await approval.getByRole('button', { name: 'Allow once' }).tap();
    await expect(approval).toHaveCount(0);
    await page.goBack();
    await expect(page.locator('#side')).toBeVisible();

    // A message.
    await nav.getByRole('button', { name: 'Chats' }).tap();
    await page.locator('#side .item', { hasText: 'A job in the garden' }).first().tap();
    await expect(page.getByRole('heading', { level: 1, name: 'A job in the garden' })).toBeVisible();
    const box = view.getByRole('textbox', { name: 'Message' });
    await expect(box).not.toBeFocused(); // No keyboard comes by itself.
    await box.fill('And the greenhouse');
    // Turning it keeps what was typed.
    await page.setViewportSize({ width: 760, height: 390 });
    await expect(box).toHaveValue('And the greenhouse');
    await shot(page, 'phone-turned');
    await page.setViewportSize({ width: 390, height: 760 });
    await view.getByRole('button', { name: /^Send/ }).tap();
    await expect(view.locator('.bubble').last()).toHaveText('And the greenhouse');

    // The diff, where a tap chooses a line.
    const result = view.getByRole('region', { name: 'Result' });
    await expect(result).toBeVisible();
    await result.getByRole('button', { name: /warning\.ts/ }).tap();
    await expect(page.getByRole('heading', { level: 1, name: /^Changes: / })).toBeVisible();
    await view.locator('.ln.added').last().tap();
    const bar = page.getByRole('toolbar', { name: 'The chosen line' });
    await expect(bar).toContainText(/Line \d+/);
    await expect(bar.getByRole('button', { name: 'Say something' })).toBeVisible();
    await fits(page);
    expect(await small(page)).toEqual([]);
    await shot(page, 'phone-diff');
    await page.goBack();

    // Accept.
    await nav.getByRole('button', { name: 'Chats' }).tap();
    await page.locator('#side .item', { hasText: 'A job in the garden' }).first().tap();
    await expect(result.getByRole('button', { name: /^Accept into/ }).first()).toBeVisible();
    await shot(page, 'phone-result');
    await result.getByRole('button', { name: /^Accept into/ }).last().tap();
    await expect(view.getByText(/^Accepted into /)).toBeVisible();

    // The narrowest screen, in the dark.
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await fits(page);
    await expect(view.locator('.composer .mode')).toBeVisible();
    expect(await small(page)).toEqual([]);
    await shot(page, 'phone-narrow-dark');
    await nav.getByRole('button', { name: 'Find' }).tap();
    const find = page.getByRole('dialog', { name: 'Find anything' });
    await expect(find.getByRole('option', { name: /^Split/ })).toHaveCount(0);
    await shot(page, 'phone-find');
    await find.getByRole('button', { name: 'Cancel' }).tap();
    await nav.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: 'Git' }).tap();
    await expect(page.locator('#side')).toBeVisible();
    await fits(page);
    await shot(page, 'phone-git');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('on a phone: a terminal with the keys that a screen keyboard lacks, and a page of the browser', async ({ garden }) => {
  const browser = await chromium.launch();
  try {
    const { page, errors, asked, typed } = await device(garden, browser, { width: 390, height: 760 });
    const nav = page.getByRole('navigation', { name: 'Main' });
    const view = page.locator('.content[data-focus]');

    // The folder picker, with a keyboard over the page: its field stays on the screen.
    await nav.getByRole('button', { name: 'Find' }).tap();
    await page.getByRole('dialog', { name: 'Find anything' }).getByRole('combobox').fill('Open a folder');
    await page.getByRole('option', { name: /Open a folder/ }).first().tap();
    const folders = page.getByRole('dialog', { name: /^Open a folder on / });
    await folders.getByRole('textbox', { name: /type a path/i }).tap();
    await keyboard(page, 300);
    await expect.poll(async () => (await folders.boundingBox())!.y).toBeGreaterThanOrEqual(0);
    await expect(folders.getByRole('textbox', { name: /type a path/i })).toBeInViewport();
    await folders.getByRole('button', { name: 'Cancel' }).tap();
    await keyboard(page, 0);

    await nav.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: /New terminal/ }).first().tap();
    const keys = page.getByRole('toolbar', { name: 'Keys for the terminal' });
    const text = view.locator('.xterm-accessibility-tree');
    await expect(text).toContainText('garden %');
    await view.locator('.screen').tap();
    await page.keyboard.type('serve\n');
    await expect(text).toContainText('Listening on');
    await keys.getByRole('button', { name: 'Ctrl', exact: true }).tap();
    await expect(keys.getByRole('button', { name: 'Ctrl', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.type('c'); // With the held Control, which ends the program.
    await expect(text).toContainText('^C');
    await expect(keys.getByRole('button', { name: 'Ctrl', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await shot(page, 'phone-terminal');
    await page.getByRole('button', { name: 'More for this tab' }).tap();
    await page.getByRole('menuitem', { name: 'Show the text to copy' }).tap();
    await expect(page.getByRole('dialog', { name: 'The text to copy' })).toContainText('Listening on http://localhost:5173');
    await page.getByRole('button', { name: 'Close' }).tap();

    await nav.getByRole('button', { name: 'More' }).tap();
    await page.getByRole('menuitem', { name: /Browser/ }).last().tap();
    const address = page.getByRole('textbox', { name: 'Address' });
    await address.fill('localhost:3000');
    await address.press('Enter');
    const picture = page.getByRole('group', { name: /^Live picture of the page/ });
    await expect(picture.locator('img')).toBeVisible();
    await picture.tap({ position: { x: 100, y: 100 } });
    await fits(page);
    await shot(page, 'phone-browser');
    await page.getByRole('button', { name: 'More for this page' }).tap();
    await page.getByRole('menuitem', { name: 'Show the page as text' }).tap();
    await expect(view.getByRole('button', { name: /Share garden/ })).toBeVisible();
    expect(await small(page)).toEqual([]);
    await shot(page, 'phone-browser-text');
    // What it lists can be pressed.
    await view.getByRole('button', { name: /Share garden/ }).tap();
    await expect(view.getByRole('heading', { name: 'Shared' })).toBeVisible();
    await view.getByRole('button', { name: 'Show the picture' }).tap();
    await expect(picture.locator('img')).toBeVisible();
    // And the picture takes taps again: on the list of the page, which opens here.
    await page.waitForTimeout(700); // The picture has come.
    await picture.tap({ position: { x: 280, y: 378 } });
    await expect(page.locator('.menu').getByText('Tulips')).toBeVisible();
    await page.keyboard.press('Escape');

    // A field of the page: an emoji is taken back as one, and typing that was done with opens again at a tap.
    const type = page.getByRole('textbox', { name: 'Type in the page' });
    await picture.tap({ position: { x: 60, y: 378 } });
    await type.fill('a😀');
    await type.fill('a');
    await expect.poll(() => typed.filter(({ type: kind }) => kind === 'text').at(-1)).toMatchObject({ text: '', replaces: 1 });
    await page.getByRole('button', { name: 'Done typing' }).tap();
    await expect(type).toHaveCount(0);
    await page.waitForTimeout(700); // Not a second tap of a double one.
    await picture.tap({ position: { x: 60, y: 378 } });
    await expect(type).toHaveValue('');

    // The list of chats leaves the page, which stops its pictures; coming back follows it again.
    await nav.getByRole('button', { name: 'Chats' }).tap();
    await expect.poll(() => asked.filter((method) => /^(follow|leave)Page$/.test(method)).at(-1)).toBe('leavePage');
    await nav.getByRole('button', { name: 'Tabs' }).tap();
    await page.locator('.menu [aria-checked="true"]').first().tap();
    await expect.poll(() => asked.filter((method) => /^(follow|leave)Page$/.test(method)).at(-1)).toBe('followPage');
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('on a tablet the list lies over the work, and closes once something is opened', async ({ garden }) => {
  await garden.say('A job in the garden');
  const browser = await chromium.launch();
  try {
    const { page, errors } = await device(garden, browser, { width: 820, height: 1100 });
    const side = page.locator('#side');
    const chats = page.locator('#rail').getByRole('button', { name: /chats/i });
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
    await expect(side).toBeHidden();
    // A device that was just added begins with what waits.
    await expect(page.locator('.content[data-focus]').getByRole('heading', { name: 'A job in the garden' })).toBeVisible();
    await page.waitForTimeout(700); // What comes in has come.
    const close = (await page.locator('.tab[aria-selected=true] .x').first().boundingBox())!;
    expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
    const work = await page.locator('#work').boundingBox();
    await chats.tap();
    await expect(side).toBeVisible();
    expect(await page.locator('#work').boundingBox()).toEqual(work); // It keeps its width.
    await shot(page, 'tablet-list');
    await side.locator('.item', { hasText: 'A job in the garden' }).first().tap();
    await expect(side).toBeHidden();
    await expect(page.locator('.content[data-focus] .bubble').first()).toHaveText('A job in the garden');
    await chats.tap();
    await page.keyboard.press('Escape');
    await expect(side).toBeHidden();
    await fits(page);
    await shot(page, 'tablet-work');

    // With the sidebar at the right, the work stays.
    await page.locator('#rail').getByRole('button', { name: 'Settings' }).tap();
    await side.getByRole('button', { name: /^Appearance/ }).tap();
    await page.getByRole('group', { name: 'Side of the sidebar' }).getByRole('button', { name: 'Right' }).tap();
    await expect.poll(async () => (await page.locator('#work').boundingBox())!.width).toBeGreaterThan(700);
    await page.locator('#rail').getByRole('button', { name: /chats/i }).tap();
    await expect.poll(async () => { const box = (await side.boundingBox())!; return Math.round(box.x + box.width); }).toBe(820);
    await shot(page, 'tablet-list-right');
    await side.locator('.item', { hasText: 'A job in the garden' }).first().tap();

    // A screen keyboard that lies over the page: the reply box stays above it.
    const message = page.locator('.content[data-focus]').getByRole('textbox', { name: 'Message' });
    await message.tap();
    await keyboard(page, 400);
    await expect.poll(async () => { const box = (await message.boundingBox())!; return box.y + box.height; }).toBeLessThanOrEqual(700);
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('on a phone the card of a pull request names the Mac, and what it does waits for a connection', async ({ garden }) => {
  writeFileSync(join(garden.home, 'github-approved-words'), '');
  const title = 'Open the roof when it is warm';
  await watch(garden, title);
  await expect(garden.view).toContainText('Pushed and answered 1 comment', { timeout: 30_000 }); // Until then the agent is at it.
  await expect(garden.view.locator('.pullcard')).toContainText('Pull request 52: ready to merge', { timeout: 30_000 });
  const chatTitle = (await garden.page.getByRole('tab', { selected: true }).textContent())!.trim();
  const browser = await chromium.launch();
  try {
    let isLost = false;
    let cut = () => {};
    const lose = () => {
      isLost = true;
      cut();
    };
    const { page, errors } = await device(garden, browser, { width: 390, height: 760 }, (page) =>
      page.routeWebSocket(/\/socket$/, (socket) => {
        if (isLost) return void socket.close();
        socket.connectToServer();
        cut = () => void socket.close();
      }),
    );
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: /Chats/ }).tap();
    await page.locator('#side .item', { hasText: chatTitle }).first().tap();
    const card = page.locator('.content[data-focus] .pullcard');
    const merge = card.getByRole('button', { name: 'Merge pull request 52', exact: true });
    await expect(merge).toBeVisible();
    await expect(card).not.toContainText('this computer');
    await fits(page);
    await expect.poll(() => small(page)).toEqual([]); // Once it has come in.
    await shot(page, 'phone-pull');
    await page.waitForTimeout(700); // A press at once would be meant for what was there before.
    await merge.tap();
    const ask = card.getByRole('region', { name: 'Approval' });
    const yes = ask.getByRole('button', { name: /^Merge 52 into main/ });
    await expect(yes).toBeVisible();
    await expect(ask).not.toContainText('this computer');
    await fits(page);

    lose();
    await expect(yes).toHaveAttribute('aria-disabled', 'true');
    await ask.getByRole('button', { name: 'Cancel' }).tap();
    await expect(ask).toHaveCount(0);
    await expect(merge).toHaveAttribute('aria-disabled', 'true');
    await expect(card.getByRole('checkbox', { name: 'Delete the branch after the merge' })).toBeDisabled();
    isLost = false;
    await expect(merge).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
  }
});
