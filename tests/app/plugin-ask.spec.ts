import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// A panel of a plugin asks the agent. The question stands in the place of the panel, and only the user answers it.

const TEXT = 'What grows in shade?\n# Not a heading, <b>not bold</b>';
/** One button over all of it, so that a click anywhere is a click on it. */
const FILES = (id: string, name: string, more: object = {}) => ({
  'plugin.json': JSON.stringify({
    id, name, description: 'Asks about plants.', version: '1.0', api: 1, needs: '1.4', permissions: ['agents:ask'],
    tabs: [{ id: 'main', name, icon: 'folder', panel: 'panel.html' }],
    categories: [{ id: 'side', name: `${name} side`, icon: 'folder', order: 15, panel: 'side.html' }],
    commands: [{ id: 'main', name: `Show ${name}`, icon: 'folder', opens: 'main' }],
    ...more,
  }),
  'panel.html': '<!doctype html><body style="margin:0"><button style="position:fixed;inset:0;width:100%">Ask</button><script src="panel.js"></script>',
  'side.html': '<!doctype html><body style="margin:0"><button style="position:fixed;inset:0;width:100%">Ask</button><script src="panel.js"></script>',
  'panel.js': `
    self.said = []; self.text = ${JSON.stringify(TEXT)};
    document.querySelector('button').addEventListener('click', async () => {
      const one = await puffin.call('puffin', 'ask', { text: self.text });
      said.push(one.ok ? one.value.text : one.problem.message);
    });
  `,
});

async function add(garden: Puffin, id: string, name: string, more?: object) {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-asker-'));
  for (const [file, text] of Object.entries(FILES(id, name, more))) writeFileSync(join(folder, file), text);
  const { proposal } = await garden.ask('lookAtPlugin', { from: folder });
  expect(proposal.findings.filter(({ level }) => level === 'error')).toEqual([]);
  await garden.ask('installPlugin', { proposalId: proposal.id });
  rmSync(folder, { recursive: true });
  await expect(garden.page.locator('#rail').getByRole('button', { name: `${name} side` })).toBeVisible();
}

/** What runs in the panel of this plugin. */
const inside = (garden: Puffin, id: string, script: string, file = 'panel.html') =>
  garden.app.evaluate(({ webContents }, [address, script]) => webContents.getAllWebContents().find((one) => one.getURL() === address)?.executeJavaScript(script), [`puffin-panel://${id}/${file}`, script] as const) as Promise<unknown>;
const said = (garden: Puffin, id: string) => inside(garden, id, 'said');

/** The panels that lie on the window now. */
const shown = (garden: Puffin) =>
  garden.app.evaluate(({ BrowserWindow }) =>
    (BrowserWindow.getAllWindows()[0]!.contentView.children as unknown as { webContents?: Electron.WebContents; getVisible(): boolean }[])
      .filter((one) => one.getVisible() && one.webContents?.getURL().startsWith('puffin-panel://'))
      .map((one) => new URL(one.webContents!.getURL()).host)
      .sort(),
  );
const isShown = (garden: Puffin, ...ids: string[]) => expect.poll(() => shown(garden)).toEqual(ids);

/** A real click in it, because only that is the user. */
async function click(garden: Puffin, id: string, file = 'panel.html') {
  await expect.poll(() => shown(garden)).toContain(id);
  await expect.poll(() => inside(garden, id, 'typeof puffin', file)).toBe('object');
  await garden.app.evaluate(({ webContents }, address) => {
    const own = webContents.getAllWebContents().find((one) => one.getURL() === address)!;
    for (const type of ['mouseDown', 'mouseUp'] as const) own.sendInputEvent({ type, x: 30, y: 30, button: 'left', clickCount: 1 });
  }, `puffin-panel://${id}/${file}`);
}

const open = async (garden: Puffin, name: string) => {
  await garden.palette(`Show ${name}`);
  await expect(garden.page.getByRole('tab', { name, exact: true })).toBeVisible();
};

const question = (garden: Puffin) => garden.page.getByRole('region', { name: 'Approval' });
const picture = (garden: Puffin, name: string) => garden.page.screenshot({ path: `.test-work/pictures/ask-${name}.png` });

test('the question takes the place of the panel, and yes brings it back', async ({ garden }) => {
  const { page, view } = garden;
  await add(garden, 'moss', 'Moss');
  await open(garden, 'Moss');
  await click(garden, 'moss');

  const asks = question(garden);
  await expect(asks).toContainText('Puffin asks for your approval');
  await expect(asks.getByRole('heading')).toHaveText('Let the plugin “Moss” ask Fake agent?');
  await expect(asks).toContainText('It asks the model Fake');
  await expect(asks).toContainText('your subscription');
  await expect(asks).toContainText('It can do nothing else.');
  // As it is written, not drawn.
  await expect(asks.getByLabel('The text that goes along')).toHaveText(TEXT, { useInnerText: true });
  await expect(asks.locator('pre b, pre h1')).toHaveCount(0);
  await expect(asks.getByRole('button', { name: 'No' })).toBeFocused();
  // The panel is put away, and only the bar stays above the question.
  await isShown(garden);
  await expect(view.locator('.panelbar')).toContainText('Moss');
  await expect(view.locator('.webbody > .still')).toHaveCSS('opacity', '0.3');
  await expect(garden.tab('Moss')).toHaveAttribute('aria-description', 'Needs your approval');
  await garden.settled();
  await picture(garden, 'light');

  await garden.asked(asks);
  await asks.getByRole('button', { name: 'Allow once' }).click();
  await expect(asks).toHaveCount(0);
  await isShown(garden, 'moss');
  await expect.poll(() => said(garden, 'moss')).toEqual([expect.stringMatching(/The fake agent read \d+ characters/)]);
  await expect(garden.tab('Moss')).not.toHaveAttribute('aria-description');
  await expect(page.locator('.webbody.asked')).toHaveCount(0);
});

test('a click that comes at once does not count, and No and Escape send nothing', async ({ garden }) => {
  await add(garden, 'moss', 'Moss');
  await open(garden, 'Moss');
  await click(garden, 'moss');
  const asks = question(garden);
  // At once, as the second of a double click.
  await asks.getByRole('button', { name: 'Allow once' }).evaluate((button: HTMLElement) => button.click());
  await expect(asks).toBeVisible();
  await garden.asked(asks);
  await asks.getByRole('button', { name: 'No' }).click();
  await expect(asks).toHaveCount(0);
  await expect.poll(() => said(garden, 'moss')).toEqual(['You said no, so nothing was sent to Fake agent.']);
  await isShown(garden, 'moss');
  await expect(garden.view.locator('.webbody')).toBeFocused();

  // After a no it waits a moment before it may ask again.
  await garden.page.waitForTimeout(5100);
  await click(garden, 'moss');
  await expect(asks.getByRole('button', { name: 'No' })).toBeFocused();
  await garden.page.keyboard.press('Escape');
  await expect(asks).toHaveCount(0);
  await expect.poll(() => said(garden, 'moss')).toHaveLength(2);
  expect((await garden.ask('listDone', {})).all.filter(({ what }) => what === 'ask')).toEqual([]);
});

test('by keyboard: Enter on what has the focus says no, and yes takes a step to it first', async ({ garden }) => {
  const { page } = garden;
  await add(garden, 'moss', 'Moss');
  await open(garden, 'Moss');
  await click(garden, 'moss');
  const asks = question(garden);
  await garden.asked(asks);
  await expect(asks.getByRole('button', { name: 'No' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(asks).toHaveCount(0);

  await page.waitForTimeout(5100);
  await click(garden, 'moss');
  await garden.asked(asks);
  await page.keyboard.press('Shift+Tab');
  await expect(asks.getByLabel('The text that goes along')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(asks.getByRole('button', { name: 'Allow once' })).toBeFocused();
  await page.keyboard.press('Space');
  await expect.poll(() => said(garden, 'moss')).toHaveLength(2);
  expect(((await said(garden, 'moss')) as string[])[1]).toMatch(/The fake agent read/);
});

test('while the agent works there is a line in the bar, and Stop', async ({ garden }) => {
  const { view } = garden;
  await add(garden, 'moss', 'Moss');
  await open(garden, 'Moss');
  await expect.poll(() => inside(garden, 'moss', 'typeof puffin')).toBe('object');
  await inside(garden, 'moss', "self.text = 'slow'");
  await click(garden, 'moss');
  await garden.asked(question(garden));
  await question(garden).getByRole('button', { name: 'Allow once' }).click();
  await expect(view.locator('.panelbar').getByRole('status')).toHaveText('Fake agent is answering…');
  await isShown(garden, 'moss');
  await picture(garden, 'works');
  await view.locator('.panelbar').getByRole('button', { name: 'Stop' }).click();
  await expect(view.locator('.panelbar').getByRole('status')).toHaveCount(0);
  await expect(view.locator('.webbody')).toBeFocused();
  await expect.poll(() => said(garden, 'moss')).toEqual(['You stopped this question to the agent.']);
});

test('two panels each have their own question, a tab out of view says that it waits, and closing it takes the question away', async ({ garden }) => {
  const { page } = garden;
  await add(garden, 'moss', 'Moss');
  await add(garden, 'fern', 'Fern');
  // Side by side, each asks its own.
  await open(garden, 'Moss');
  await garden.paneKey('|');
  await open(garden, 'Fern');
  await isShown(garden, 'fern', 'moss');
  await click(garden, 'fern');
  await expect(question(garden)).toHaveCount(1);
  await isShown(garden, 'moss');
  await click(garden, 'moss');
  await expect(question(garden)).toHaveCount(2);
  await isShown(garden);
  await garden.settled();
  await picture(garden, 'two-panes');

  // A tab that goes out of view says on itself that it waits.
  await garden.newChat();
  await expect(question(garden).filter({ visible: true })).toHaveCount(1);
  await expect(garden.tab('Moss')).toHaveAttribute('aria-description', 'Needs your approval');
  await garden.settled();
  await picture(garden, 'tab-waits');
  await garden.tab('Moss').click();
  await expect(question(garden).filter({ visible: true })).toHaveCount(2);

  await garden.tab('Fern').locator('.x').click();
  await expect(question(garden)).toHaveCount(1);
  await expect(page.locator('.webbody.asked')).toHaveCount(1);
  await expect(question(garden)).toContainText('“Moss”');
});

// One that was behind another tab when its question came still has its picture behind it.
test('a question for a panel that nobody sees waits there for the user', async ({ garden }) => {
  await add(garden, 'moss', 'Moss');
  await open(garden, 'Moss');
  await expect.poll(() => inside(garden, 'moss', 'typeof puffin')).toBe('object');
  await click(garden, 'moss');
  await garden.newChat();
  await expect(garden.tab('Moss')).toHaveAttribute('aria-description', 'Needs your approval');
  await expect(question(garden)).toBeHidden();
  await expect(garden.box).toBeFocused();
  await garden.tab('Moss').click();
  await expect(question(garden)).toBeVisible();
  await isShown(garden);
});

test('a panel in a closed sidebar says on its category that it waits', async ({ garden }) => {
  const { page } = garden;
  await add(garden, 'moss', 'Moss');
  const category = page.locator('#rail').getByRole('button', { name: /^Moss side/ });
  await category.click();
  await click(garden, 'moss', 'side.html');
  await expect(question(garden).getByRole('button', { name: 'No' })).toBeFocused();
  // Nothing of the sidebar gets into it: its heading is that of any approval.
  await expect(question(garden).getByRole('heading')).toHaveCSS('font-size', '17px');
  await expect(question(garden).getByRole('heading')).toHaveCSS('padding-left', '0px');
  await garden.settled();
  await picture(garden, 'sidebar');
  await category.click(); // Closes it.
  await expect(category).toHaveAccessibleName('Moss side, needs your approval');
  await picture(garden, 'rail-waits');
  await category.click();
  await expect(category).toHaveAccessibleName('Moss side');
  await garden.asked(question(garden));
  await question(garden).getByRole('button', { name: 'Allow once' }).click();
  await expect.poll(() => inside(garden, 'moss', 'said', 'side.html')).toHaveLength(1);
});

test('the user turns the question off and on again on the page of the plugin', async ({ garden }) => {
  const { page, view } = garden;
  await add(garden, 'moss', 'Moss');
  await garden.palette('plugins');
  await page.locator('#side .item').filter({ hasText: 'Moss' }).click();
  await expect(view.getByText('Ask your agent something from its panel.', { exact: false })).toBeVisible();
  const ask = view.getByRole('switch', { name: 'Ask before it uses an agent' });
  await expect(ask).toBeChecked();
  await ask.scrollIntoViewIfNeeded();
  await picture(garden, 'setting');
  await ask.click();
  await expect(ask).not.toBeChecked();

  await open(garden, 'Moss');
  await click(garden, 'moss');
  await expect.poll(() => said(garden, 'moss')).toEqual([expect.stringMatching(/The fake agent read/)]);
  await expect(question(garden)).toHaveCount(0);

  await garden.tab('Plugin: Moss').click();
  await expect(view.getByText(/^It asked 1 question since you added it: 400 tokens read, 20 written/)).toBeVisible();
  await ask.click();
  await expect(ask).toBeChecked();
  await page.getByRole('tab', { name: 'Moss', exact: true }).click();
  await click(garden, 'moss');
  await expect(question(garden)).toBeVisible();
});

test('the question can be read in light and dark, in a narrow window, and no theme changes it', async ({ garden }) => {
  const { page } = garden;
  // Its own theme does all that it can to the pane around it.
  const all = (value: string) => Object.fromEntries(['surface', 'on-surface', 'on-surface-variant', 'primary', 'on-primary', 'outline', 'surface-container'].map((name) => [name, value]));
  const look = { background: 'surface', border: { width: 0, colour: 'outline' } };
  await add(garden, 'moss', 'Moss', {
    theme: {
      colours: { light: all('#ffffff'), dark: all('#ffffff') },
      sizes: { 't-body': 18, 'r-pane': 40 },
      parts: { pane: look, sidebar: look, button: { ...look, letters: 'capitals', spacing: 2, size: 11, height: 20 } },
    },
  });
  await open(garden, 'Moss');
  await expect.poll(() => inside(garden, 'moss', 'typeof puffin')).toBe('object');
  await inside(garden, 'moss', `self.text = 'Which of these grows in shade? '.repeat(150)`);
  await click(garden, 'moss');
  const asks = question(garden);
  await expect(asks).toBeVisible();
  const card = () => asks.evaluate((top) => [top, ...top.querySelectorAll('h3, p, pre, button')].map((one) => { const s = getComputedStyle(one); return [s.color, s.backgroundColor, s.fontFamily, s.fontSize, s.textTransform, s.letterSpacing].join(); }));
  const before = await card();
  // Its theme, which the user chooses in Appearance.
  await garden.palette('use the moss theme');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--r-pane'))).toBe('40px');
  await garden.settled();
  expect(await card()).toEqual(before);
  await picture(garden, 'its-theme');

  await garden.palette('dark mode');
  await garden.settled();
  expect((await weakText(page)).weak).toEqual([]);
  await picture(garden, 'dark');
  await garden.palette('light mode');
  await garden.settled();
  expect((await weakText(page)).weak).toEqual([]);
  expect(await card()).toEqual(before);

  // Narrow, and low: the text gives way, and the answers stay.
  for (const [width, height] of [[520, 700], [900, 380]] as const) {
    await garden.size(width, height);
    await garden.settled();
    for (const name of ['No', 'Allow once']) await expect(asks.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    await picture(garden, `narrow-${width}`);
  }
});

test('the window with rights says that it asks your agent', async ({ garden }) => {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-asker-'));
  const permissions = ['agents:ask', { right: 'network', hosts: ['api.example.com'] }];
  for (const [file, text] of Object.entries(FILES('moss', 'Moss', { permissions }))) writeFileSync(join(folder, file), text);
  await garden.palette('add a plugin');
  await garden.view.getByRole('textbox', { name: 'Address of the plugin' }).fill(folder);
  await garden.page.keyboard.press('Enter');
  const dialog = garden.page.getByRole('dialog', { name: 'Add “Moss”?' });
  await expect(dialog).toContainText('Ask your agent something from its panel. That uses your subscription');
  await expect(dialog).toContainText('what an agent answers it to api.example.com');
  rmSync(folder, { recursive: true });
});
