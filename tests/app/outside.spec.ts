import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test as base, type Puffin } from './driver.ts';

// A plugin from a folder in the window: its tab, category, button on code, settings, and the screens it stands in for.

const ID = 'garden-tools';
const page = (name: string) => `<!doctype html><title>${name}</title><body><button id="put">Put</button><p id="text"></p><script type="module" src="puffin/kit.js"></script><script type="module" src="tools.js"></script>`;
const FILES = {
  'plugin.json': JSON.stringify({
    id: ID, name: 'Garden tools', description: 'For the garden.', version: '1.0', api: 1,
    permissions: ['chats:draft', 'notify'],
    categories: [{ id: 'beds', name: 'Beds', icon: 'folder', order: 15, panel: 'beds.html' }],
    tabs: [{ id: 'plan', name: 'Plan', icon: 'folder', panel: 'plan.html' }],
    commands: [{ id: 'plan', name: 'Show the plan', icon: 'folder', opens: 'plan' }],
    blocks: [{ kinds: ['ts'], opens: 'plan' }],
    replaces: [{ screen: 'files', panel: 'beds.html' }, { screen: 'start', panel: 'beds.html' }, { screen: 'board', panel: 'beds.html' }],
    settings: [
      { id: 'metric', name: 'Use metres', type: 'switch', default: true },
      { id: 'rows', name: 'Rows', type: 'number', default: 4, min: 1, max: 9 },
      { id: 'title', name: 'Title', type: 'text', default: 'Beds' },
    ],
    layout: { rail: ['search'], hidden: ['git'], sidebar: 'right', density: 'compact' },
  }),
  'plan.html': page('Plan'),
  'beds.html': page('Beds'),
  'tools.js': `
    const { value: about } = await puffin.call('puffin', 'about', {});
    document.getElementById('text').textContent = about.text ?? '';
    self.about = about;
    puffin.watch('puffin', 'settings', {}, ({ values }) => { self.values = values; });
    document.getElementById('put').addEventListener('click', () => puffin.call('puffin', 'draft', { chatId: about.chatId, text: 'From the plan' }));
  `,
};

class Tools {
  constructor(readonly garden: Puffin) {}

  inside = (file: string, script: string): Promise<unknown> =>
    this.garden.app.evaluate(({ webContents }, [end, script]) => webContents.getAllWebContents().find((one) => one.getURL().startsWith('puffin-panel://') && one.getURL().endsWith(end))?.executeJavaScript(script), [file, script] as const);

  /** By the address of each, what lies on the window now. */
  views = () =>
    this.garden.app.evaluate(({ BrowserWindow, webContents }) => {
      const views = BrowserWindow.getAllWindows()[0]!.contentView.children as unknown as { webContents?: Electron.WebContents; getBounds(): Electron.Rectangle; getVisible(): boolean }[];
      const panels = webContents.getAllWebContents().filter((one) => one.getURL().startsWith('puffin-panel://'));
      return { open: panels.length, shown: views.filter((one) => one.webContents && panels.includes(one.webContents) && one.getVisible()).map((one) => ({ file: one.webContents!.getURL().split('/').at(-1), ...one.getBounds() })) };
    });

  isShown = (file: string) => expect.poll(async () => (await this.views()).shown.map((one) => one.file)).toEqual([file]);

  /** A real click in it, because only that is the user. */
  click = (file: string) =>
    this.garden.app.evaluate(({ webContents }, end) => {
      const own = webContents.getAllWebContents().find((one) => one.getURL().startsWith('puffin-panel://') && one.getURL().endsWith(end))!;
      for (const type of ['mouseDown', 'mouseUp'] as const) own.sendInputEvent({ type, x: 20, y: 18, button: 'left', clickCount: 1 });
    }, file);
}

const test = base.extend<{ tools: Tools }>({
  tools: async ({ garden }, use) => {
    const folder = mkdtempSync(join(tmpdir(), 'puffin-tools-'));
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(folder, name), text);
    const { proposal } = await garden.ask('lookAtPlugin', { from: folder });
    expect(proposal.findings).toEqual([]);
    await garden.ask('installPlugin', { proposalId: proposal.id });
    rmSync(folder, { recursive: true });
    await expect(garden.page.locator('#rail').getByRole('button', { name: 'Beds' })).toBeVisible();
    await use(new Tools(garden));
  },
});

const side = (garden: Puffin) => garden.page.locator('#side');
const railOf = (garden: Puffin) => garden.page.locator('#rail button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!.split(',')[0]));

test('a tab, a category and a command are there from the manifest, under a bar of Puffin, and go when it is off', async ({ garden, tools }) => {
  const { page } = garden;
  await garden.palette('show the plan');
  await expect(garden.tab('Plan')).toBeVisible();
  await expect(garden.view.locator('.panelbar')).toHaveText('Garden toolsPlugin');
  await tools.isShown('plan.html');
  // It lies exactly in its place, below the bar.
  const place = (await garden.view.locator('.webbody').boundingBox())!;
  const [view] = (await tools.views()).shown;
  for (const name of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(view![name] - place[name]), name).toBeLessThanOrEqual(1);

  // While something floats there it makes room, and it is the same one after it.
  await tools.inside('plan.html', 'self.mark = 1');
  await page.keyboard.press('Meta+k');
  await expect.poll(async () => (await tools.views()).shown).toEqual([]);
  await page.keyboard.press('Escape');
  await tools.isShown('plan.html');
  expect(await tools.inside('plan.html', 'self.mark')).toBe(1);

  await page.locator('#rail').getByRole('button', { name: 'Beds' }).click();
  await expect(side(garden).locator('.panelbar')).toContainText('Garden tools');
  await expect.poll(async () => (await tools.views()).shown.map((one) => one.file).sort()).toEqual(['beds.html', 'plan.html']);
  // The tab beside it did not begin again. A sidebar that is hidden shows nothing.
  expect(await tools.inside('plan.html', 'self.mark')).toBe(1);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-both.png` });
  // The pointer is still on the icon. Its tip would lie over the panel, so it does not come back after a click.
  await page.waitForTimeout(600);
  await expect(page.locator('.tip')).toHaveCount(0);
  await page.locator('#rail').getByRole('button', { name: 'Beds' }).click();
  await tools.isShown('plan.html');

  await garden.turnPlugin('Garden tools');
  await expect(garden.tab('Plan')).toHaveCount(0);
  await expect(page.locator('#rail').getByRole('button', { name: 'Beds' })).toHaveCount(0);
  await expect.poll(async () => (await tools.views()).open).toBe(0);
});

test('a panel is gone from the window when its chat, its tab or its plugin goes, also while something moves', async ({ garden, tools }) => {
  const { page } = garden;
  await garden.size(1100, 700);
  const isGone = async (name: string) => {
    await expect(garden.tab('Plan'), name).toHaveCount(0);
    await expect.poll(tools.views, { message: name }).toEqual({ open: 0, shown: [] });
    await page.waitForTimeout(500);
    expect(await tools.views(), name).toEqual({ open: 0, shown: [] });
  };
  const ways: [string, () => Promise<unknown>][] = [
    ['its chat', async () => {
      await page.locator('#side [data-chat]').first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: /^Remove/ }).click();
    }],
    ['the palette, which lies over it', () => garden.palette('close this tab')],
    ['straight after the palette went', async () => {
      await page.keyboard.press('Meta+k');
      await page.keyboard.press('Escape');
      await garden.paneKey('x');
    }],
    ['its plugin', () => garden.ask('setPlugin', { pluginId: ID, isOn: false })],
  ];
  for (const [name, way] of ways) {
    await garden.say('hello');
    await garden.palette('show the plan');
    await tools.isShown('plan.html');
    await way();
    await isGone(name);
  }
});

test('a button on code opens it beside the chat, and text for the reply box says whose it is and is not sent', async ({ garden, tools }) => {
  await garden.say('long');
  const open = garden.view.getByRole('button', { name: 'Open in Plan' });
  await open.scrollIntoViewIfNeeded();
  await open.click();
  await tools.isShown('plan.html');
  await expect(garden.page.locator('.pane')).toHaveCount(2);
  await expect.poll(() => tools.inside('plan.html', `document.getElementById('text').textContent`)).toContain('export function dayIn');
  await tools.click('plan.html');
  const box = garden.page.getByRole('textbox', { name: 'Message' });
  await expect(box).toHaveValue('From the plan');
  const from = garden.page.getByText('Some of this text is from the plugin Garden tools.');
  await expect(from).toBeVisible();
  await expect(garden.page.locator('.bubble')).toHaveCount(1);
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-block.png` });
  // Also after a restart, until the box is empty.
  await garden.page.reload();
  await expect(from).toBeVisible();
  await box.fill('');
  await expect(from).toHaveCount(0);
});

test('its settings are drawn by Puffin, reach it at once, and refuse what does not fit', async ({ garden, tools }) => {
  await garden.palette('show the plan');
  await tools.isShown('plan.html');
  const values = () => tools.inside('plan.html', 'self.values');
  await expect.poll(values).toEqual({ metric: true, rows: 4, title: 'Beds' });
  await garden.palette('garden tools settings');
  const { view } = garden;
  await expect(view.getByRole('heading', { name: 'Garden tools' })).toBeVisible();
  await view.getByRole('switch', { name: 'Use metres' }).click();
  await view.getByRole('textbox', { name: 'Title' }).fill('Roses');
  await view.getByRole('textbox', { name: 'Title' }).press('Enter');
  await view.getByRole('textbox', { name: 'Rows' }).fill('12');
  await view.getByRole('textbox', { name: 'Rows' }).press('Enter');
  await expect(view.getByRole('status')).toContainText('Type a number from 1 to 9. Until then 4 counts.');
  await expect.poll(values).toEqual({ metric: false, rows: 4, title: 'Roses' });
  await view.getByRole('textbox', { name: 'Rows' }).fill('7');
  await view.getByRole('textbox', { name: 'Rows' }).press('Enter');
  await expect.poll(values).toEqual({ metric: false, rows: 7, title: 'Roses' });
  await garden.settled();
  expect.soft((await weakText(garden.page)).weak).toEqual([]);
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-settings.png` });
});

test('it stands in for a screen only when the user says so, and one click gives the screen back', async ({ garden, tools }) => {
  const { page } = garden;
  await page.locator('#rail').getByRole('button', { name: 'Files' }).click();
  await expect(side(garden).locator('.panelbar')).toHaveCount(0);
  await garden.palette('plugins');
  await side(garden).locator('.item').filter({ hasText: 'Garden tools' }).click();
  await garden.view.getByRole('switch', { name: 'Use it in the place of Files' }).click();
  await garden.view.getByRole('switch', { name: 'Use it in the place of the start page' }).click();
  await page.locator('#rail').getByRole('button', { name: 'Files' }).click();
  await expect(side(garden).locator('.panelbar')).toContainText('Garden tools');
  await tools.isShown('beds.html');
  await side(garden).getByRole('button', { name: 'Use Puffin’s own' }).click();
  await expect(side(garden).locator('.panelbar')).toHaveCount(0);

  // The message box of a new chat is always Puffin's, and starting a chat there works.
  await garden.paneKey('c');
  await expect(garden.view.locator('.startpanel .panelbar')).toContainText('Garden tools');
  await expect(garden.box).toBeFocused();
  await tools.isShown('beds.html');
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-start.png` });
  await garden.say('hello');
  await expect(garden.view.locator('.startpanel')).toHaveCount(0);
  await garden.paneKey('c');
  await garden.view.getByRole('button', { name: 'Use Puffin’s own' }).click();
  await expect(garden.view.getByRole('heading', { name: 'What should we work on?' })).toBeVisible();
});

test('a layout counts with the look of the plugin, what the user chose comes first, and nothing in the panes starts again', async ({ garden, tools }) => {
  const { page } = garden;
  const token = (name: string) => page.evaluate((one) => document.documentElement.style.getPropertyValue(one), name);
  await garden.say('hello');
  await page.locator('.content[data-focus] .chat').evaluate((one) => ((one as HTMLElement).dataset.mark = 'same'));
  const before = await railOf(garden);
  await garden.palette('appearance');
  await page.locator('.theme').filter({ hasText: 'Garden tools' }).click();
  await expect(page.locator('body')).toHaveClass(/right/);
  await expect.poll(() => token('--row')).toBe('28px');
  expect((await railOf(garden)).slice(0, 2)).toEqual(['Inbox', 'Search']); // The Inbox stays first when a layout does not name it.
  expect(await railOf(garden)).not.toContain('Git');
  const [sidebar, work] = [(await side(garden).boundingBox())!, (await page.locator('#work').boundingBox())!];
  expect(sidebar.x).toBeGreaterThanOrEqual(work.x + work.width - 1);
  // The panel in it stays inside it at this side too.
  await page.locator('#rail').getByRole('button', { name: 'Beds' }).click();
  await tools.isShown('beds.html');
  const [panel] = (await tools.views()).shown;
  expect(panel!.x + panel!.width).toBeLessThanOrEqual(1440);
  expect(panel!.x).toBeGreaterThanOrEqual(work.x + work.width - 1);
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-layout.png` });

  // One that is hidden is still in the palette, and is in the rail while it is shown.
  await garden.palette('git');
  await expect(side(garden)).toHaveAccessibleName('Git');
  expect(await railOf(garden)).toContain('Git');

  // The user's own choice, with the keyboard. The focus goes along.
  const { view } = garden;
  await view.getByRole('button', { name: 'Left', exact: true }).click();
  await expect(page.locator('body')).not.toHaveClass(/right/);
  await expect.poll(() => token('--row')).toBe('28px');
  const down = view.getByRole('button', { name: 'Move Search down' });
  await down.focus();
  await down.press('Enter');
  await expect(down).toBeFocused();
  expect((await railOf(garden))[2]).toBe('Search');
  await page.reload();
  await expect(page.locator('body')).not.toHaveClass(/right/);
  await expect.poll(async () => (await railOf(garden))[2]).toBe('Search');
  await view.getByRole('button', { name: 'Use the layout of the theme' }).click();
  await expect(page.locator('body')).toHaveClass(/right/);
  await page.locator('.theme').first().click();
  await expect(page.locator('body')).not.toHaveClass(/right/);
  await expect.poll(() => token('--row')).toBe('32px');
  await expect.poll(async () => (await railOf(garden)).filter((one) => one !== 'Git')).toEqual(before.filter((one) => one !== 'Git'));
});

test('switching sides and spacing keeps every tab as it was', async ({ garden }) => {
  const { page } = garden;
  await garden.say('hello');
  await garden.box.fill('Not sent yet');
  await page.locator('.content[data-focus] .chat').evaluate((one) => ((one as HTMLElement).dataset.mark = 'same'));
  await garden.palette('appearance');
  for (const name of ['Right', 'Compact', 'Roomy', 'Left', 'Standard']) await garden.view.getByRole('button', { name, exact: true }).click();
  await expect(page.locator('[data-mark=same]')).toHaveCount(1);
  await expect(page.locator('[data-mark=same]').locator('textarea')).toHaveValue('Not sent yet'); // Behind the settings, so by its element.
});

test('a panel that ends says so in its place, with Reload and Turn off', async ({ garden, tools }) => {
  await garden.palette('show the plan');
  await tools.isShown('plan.html');
  await garden.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((one) => one.getURL().startsWith('puffin-panel://'))!.forcefullyCrashRenderer());
  const said = garden.view.getByRole('alert');
  await expect(said).toBeVisible();
  await expect(said.getByRole('button', { name: 'Turn off' })).toBeVisible();
  await garden.settled();
  expect.soft((await weakText(garden.page)).weak).toEqual([]);
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-ended.png` });
  await said.getByRole('button', { name: 'Reload' }).click();
  await tools.isShown('plan.html');
  await expect(said).toHaveCount(0);
});

test('a notification of a panel says whose it is, a click goes there, and in front it is only a line in the title bar', async ({ garden, tools }) => {
  const { app, page } = garden;
  await app.evaluate(({ Notification }) => {
    const shown: Electron.Notification[] = [];
    Object.assign(globalThis, { shown });
    Notification.prototype.show = function (this: Electron.Notification) {
      shown.push(this);
    };
  });
  const shown = () => app.evaluate(() => (globalThis as unknown as { shown: Electron.Notification[] }).shown.map(({ title, body }) => ({ title, body })));
  const isInFront = (isFront: boolean) => app.evaluate(({ BrowserWindow }, name) => void BrowserWindow.getAllWindows()[0]!.emit(name), isFront ? 'focus' : 'blur');
  const notify = (text: string) => tools.inside('plan.html', `puffin.call('puffin', 'notify', { text: '${text}' })`);
  await garden.palette('show the plan');
  await tools.isShown('plan.html');
  await isInFront(true);
  await notify('Water the roses');
  await expect(page.locator('.snack')).toContainText('Garden tools: Water the roses');
  await garden.newChat();
  await isInFront(false);
  await notify('Frost tonight');
  await expect.poll(shown).toEqual([{ title: 'Garden tools', body: 'Frost tonight' }]);
  await app.evaluate(() => void (globalThis as unknown as { shown: Electron.Notification[] }).shown[0]!.emit('click'));
  await expect(garden.tab('Plan')).toHaveAttribute('aria-selected', 'true');
});

test('it stands in for the board, and a restart keeps that', async ({ garden, tools }) => {
  const { page } = garden;
  await garden.palette('open the board');
  await expect(garden.tab('Board')).toBeVisible();
  await expect(garden.view.locator('.panelbar')).toHaveCount(0);
  await garden.palette('plugins');
  await side(garden).locator('.item').filter({ hasText: 'Garden tools' }).click();
  await garden.view.getByRole('switch', { name: 'Use it in the place of the board' }).click();
  await garden.tab('Board').click();
  await tools.isShown('beds.html');
  await page.reload();
  await expect(garden.view.locator('.panelbar')).toContainText('Garden tools');
  await tools.isShown('beds.html');
  await garden.view.getByRole('button', { name: 'Use Puffin’s own' }).click();
  await expect(garden.view.getByRole('heading', { name: 'No tasks yet' })).toBeVisible();
});

test('in a narrow window the sidebar lies over a panel, also straight after a restart', async ({ garden, tools }) => {
  await garden.palette('show the plan');
  await tools.isShown('plan.html');
  // The window itself does not get that small, but everything in it can be larger.
  await garden.size(720, 700);
  for (let step = 0; step < 4; step++) await garden.page.keyboard.press('Meta+=');
  await expect.poll(() => garden.page.evaluate(() => innerWidth)).toBeLessThan(580);
  if (await side(garden).evaluate((one) => (one as HTMLElement).inert)) await garden.paneKey('s');
  await garden.page.waitForTimeout(600); // Not only for the moment in which things move.
  expect((await tools.views()).shown).toEqual([]);
  await garden.page.reload();
  await expect(side(garden)).toBeVisible();
  await expect.poll(async () => (await tools.views()).open).toBe(1);
  await garden.page.waitForTimeout(800); // Long enough for it to come, if it would.
  expect((await tools.views()).shown).toEqual([]);
  await garden.paneKey('s');
  await tools.isShown('plan.html');
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden, tools }) => {
  test.setTimeout(120_000);
  const { page } = garden;
  const isWhole = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.panelbar, .panelbar > :not(b), .order, .order li, .order li > *, .content[data-focus] .page > *')]
        .filter((one) => one.checkVisibility() && one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).display !== 'inline')
        .map((one) => one.outerHTML.slice(0, 100)),
    );
  await garden.palette('show the plan');
  await tools.isShown('plan.html');
  await page.locator('#rail').getByRole('button', { name: 'Beds' }).click();
  await garden.palette('garden tools settings');
  await garden.palette('appearance');
  for (const look of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(look);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await garden.eachTab(async () => {
        expect.soft((await weakText(page)).weak, `${look} ${width}`).toEqual([]);
        expect.soft(await isWhole(), `${look} ${width}`).toEqual([]);
      });
    }
  }
  for (let step = 0; step < 12; step++) await page.keyboard.press('Meta+=');
  await garden.settled();
  await garden.eachTab(async () => expect.soft(await isWhole(), 'at the largest').toEqual([]));
});

/** What a panel shows lies over the window. While a menu is open its picture is in the page, so a screenshot has it too. */
test('pictures for the design folder', async ({ garden }) => {
  test.skip(!process.env.PUFFIN_SHOTS);
  const { page } = garden;
  const { proposal } = await garden.ask('lookAtPlugin', { from: 'https://example.com/app-size' });
  await garden.ask('installPlugin', { proposalId: proposal.id });
  await garden.say('hello');
  await garden.paneKey('|');
  for (const mode of ['light', 'dark']) {
    await garden.palette(`${mode} mode`);
    await garden.palette('show the app size');
    await expect(garden.view.locator('.panelbar')).toContainText('App size');
    await page.waitForTimeout(800);
    await page.locator('.pane.focus').getByRole('button', { name: 'Open in this pane' }).click();
    await expect(garden.view.locator('.still[src]')).toBeVisible();
    await garden.settled();
    await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/outside-panel-${mode}.png` });
    await page.keyboard.press('Escape');
  }
});
