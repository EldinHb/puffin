import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Plugin Studio as the user sees it: the start, the live preview, installing, and going on with it later.

const START = 'What should the plugin do?';
const foot = (garden: Puffin) => garden.page.locator('.prevfoot');
const rights = (garden: Puffin) => garden.page.getByRole('dialog', { name: /^(Add|Update) / });
const shots = process.env.PUFFIN_SHOTS;

/** The files as an agent would leave them. */
const change = (garden: Puffin, id: string, about: object) => {
  const path = join(`${garden.home}-plugins`, id, 'plugin.json');
  writeFileSync(path, JSON.stringify({ ...(JSON.parse(readFileSync(path, 'utf8')) as object), ...about }, null, 2));
};
const write = (garden: Puffin, id: string, name: string, text: string) => writeFileSync(join(`${garden.home}-plugins`, id, name), text);

/** In the panels of previews: what they show, whether it is on the screen, and how light it is. */
const panels = (garden: Puffin) =>
  garden.app.evaluate(async ({ BrowserWindow }) => {
    const views = BrowserWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[];
    const own = views.filter((one) => one.webContents?.getURL().startsWith('puffin-panel://preview-'));
    return Promise.all(
      own.map(async (one) => ({
        ...((await one.webContents.executeJavaScript('({ title: document.querySelector("h1")?.textContent, scheme: getComputedStyle(document.documentElement).colorScheme })')) as { title: string; scheme: string }),
        width: one.getBounds().width,
        isVisible: one.getVisible(),
      })),
    );
  });

async function make(garden: Puffin, text = 'Tide times') {
  await garden.palette('make a plugin');
  await expect(garden.view.getByRole('heading', { name: START })).toBeVisible();
  await garden.send(text);
  await expect(garden.tab(`Preview: ${text}`)).toBeVisible();
  await expect.poll(() => panels(garden), { timeout: 15_000 }).toEqual([expect.objectContaining({ title: 'It works', isVisible: true })]);
}

test('the user says what they want, sees it beside the chat, and installs it', async ({ garden }) => {
  const { page, view } = garden;
  await garden.palette('plugins');
  const studio = page.locator('#side').getByRole('region', { name: 'Plugin Studio' });
  await expect(studio).toContainText('an agent makes it for you');
  await studio.getByRole('button', { name: 'Make a plugin' }).click();
  await expect(view.getByRole('heading', { name: START })).toBeVisible();
  await expect(garden.box).toBeFocused();
  await expect(view.getByRole('button', { name: /^Project/ })).toHaveCount(0);
  // An example is only a text to begin with.
  await view.getByRole('button', { name: 'A panel', exact: true }).click();
  await expect(garden.box).toHaveValue(/dist\/stats\.json/);
  await expect(garden.box).toBeFocused();
  await view.getByRole('button', { name: 'A theme', exact: true }).click();
  await expect(garden.box).toHaveValue(/^A theme like an old paper map/);
  await garden.box.fill('Tide times');
  const box = (await garden.box.elementHandle());
  await garden.box.press('Enter');

  await expect(garden.tab('Preview: Tide times')).toBeVisible();
  expect(await box.evaluate((one) => one.isConnected && one === document.activeElement)).toBe(true); // The same box, and the preview took no focus.
  await expect.poll(() => panels(garden), { timeout: 15_000 }).toEqual([expect.objectContaining({ title: 'It works', isVisible: true })]);
  await expect(studio.getByRole('button', { name: 'Tide times', exact: true })).toBeVisible();
  await expect(foot(garden)).toContainText('Not installed');

  // This chat works in the folder itself, and the card says the same as with a copy.
  const card = page.getByRole('region', { name: 'Result' });
  await expect(card).toContainText('The plugin changed', { timeout: 20_000 });
  await expect(card).toContainText('Review and install it there when you like it.');
  await expect(card).not.toContainText(/folder|accept/i);
  await expect(card.getByRole('button', { name: '2 changed files' })).toHaveAttribute('aria-expanded', 'false');
  await card.getByRole('button', { name: 'Show the preview' }).click();
  await expect(garden.tab('Preview: Tide times')).toHaveAttribute('aria-selected', 'true');

  await foot(garden).getByRole('button', { name: 'Review and install' }).click();
  await expect(rights(garden)).toHaveAccessibleName('Add “Tide times”?');
  // Nothing of the plugin lies over the question.
  await expect.poll(async () => (await panels(garden)).map(({ isVisible }) => isVisible)).toEqual([false]);
  await garden.asked(rights(garden));
  await rights(garden).getByRole('button', { name: 'Add' }).click();
  await expect(view.getByRole('heading', { name: 'Where you find it' })).toBeVisible();
  await expect(view).toContainText('In the + of each pane: “Tide times”');
  await expect(view.getByRole('heading', { name: 'Share it' })).toBeVisible();
  await expect(view.getByRole('button', { name: 'Look for updates' })).toHaveCount(0);
  await garden.palette('open tide times');
  // Its chat, its page and its panel each say which one they are.
  await expect.poll(async () => (await page.getByRole('tab').allInnerTexts()).filter((name) => name.includes('Tide times')).sort()).toEqual(['Chat: Tide times', 'Plugin: Tide times', 'Preview: Tide times', 'Tide times']);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/names.png` });

  // Back to the same chat, from the page of the plugin.
  await page.locator('#side').getByRole('region', { name: 'Added' }).getByRole('button', { name: 'Tide times' }).click();
  await view.getByRole('button', { name: 'Change it' }).click();
  await expect(view.locator('.bubble')).toHaveText('Tide times');
  await expect(foot(garden)).toContainText('Version 1.0 is installed');

  // A newer one is a new question, with what is new in it.
  change(garden, 'tide-times', { version: '1.1', permissions: ['notify'] });
  await expect(foot(garden)).toContainText('Version 1.0 is installed. This is newer.');
  await foot(garden).getByRole('button', { name: 'Review and update' }).click();
  await expect(rights(garden)).toHaveAccessibleName('Update “Tide times” to version 1.1?');
});

test('the work of the chat is accepted before it is installed', async ({ garden }) => {
  await garden.palette('plugins');
  await garden.palette('make a plugin');
  await garden.send('Tide job');
  // The played copy of a chat is no real folder, so this makes it one.
  const projects = `${garden.home}-plugins`;
  const copies = join(projects, 'tide-job-copies');
  await expect.poll(() => existsSync(join(projects, 'tide-job'))).toBe(true);
  const chatId = (await garden.page.locator('[data-chat]').getAttribute('data-chat'))!;
  cpSync(join(projects, 'tide-job'), join(copies, chatId, 'tide-job'), { recursive: true });
  const card = garden.page.getByRole('region', { name: 'Result' });
  await expect(card).toContainText('The plugin changed', { timeout: 20_000 });
  await expect(card).toContainText('Review and install it there when you like it.');
  await expect(card).not.toContainText(/Accept|your folder|tests? command/);
  await expect(card.getByRole('listitem').filter({ hasText: 'warning.ts' })).toHaveCount(0);
  await card.getByRole('button', { name: '1 changed file' }).press('Enter');
  await expect(card.getByRole('listitem').filter({ hasText: 'warning.ts' })).toBeVisible();
  await card.getByRole('button', { name: 'More for this result' }).click();
  await expect(garden.page.getByRole('menuitem', { name: /^Accept without installing/ })).toBeVisible();
  await garden.page.keyboard.press('Escape');
  await garden.page.locator('#rail').getByRole('button', { name: /^Projects and chats/ }).click();
  await garden.waits('Plugin to look at');
  await foot(garden).getByRole('button', { name: 'Review and install' }).click({ timeout: 20_000 });
  await garden.asked(rights(garden));
  await rights(garden).getByRole('button', { name: 'Add' }).click();
  await expect(garden.view.getByRole('heading', { name: 'Where you find it' })).toBeVisible();
  await expect(garden.page.locator('.chat')).toContainText('Accepted');
});

test('with something to solve the result is a card as any other, until it is solved', async ({ garden }) => {
  const { page } = garden;
  const card = page.getByRole('region', { name: 'Result' });
  const title = card.getByRole('heading', { level: 3 });
  const button = (name: string) => card.getByRole('button', { name });
  await garden.palette('make a plugin');
  await garden.send('Tide job that will clash, unsolved');
  await expect(title).toHaveText('The plugin changed', { timeout: 20_000 });
  await button('More for this result').click();
  await page.getByRole('menuitem', { name: /^Accept without installing/ }).click();
  await expect(title).toHaveText('Cannot be accepted yet');
  await expect(card).not.toContainText('Review and install');
  await button('Let the agent solve it').press('Enter');
  await expect(card.getByRole('alert')).toContainText('One file still clashes with the newer commits: src/frost/warning.ts.');
  await expect(card.locator('.files')).toContainText('Still clashes');
  await button('Let the agent go on').press('Enter');
  await expect(button('Show the preview')).toBeVisible({ timeout: 20_000 });
  await expect(title).toHaveText('The plugin changed');
  await expect(card.getByRole('alert')).toHaveCount(0);

  const { repositoryId } = await garden.ask('openRepository', { folder: join(`${garden.home}-plugins`, 'tide-job-that-will') });
  await garden.ask('updateRepository', { repositoryId, test: 'npm run fail' });
  const reply = page.locator('.chat').getByRole('textbox', { name: 'Message' });
  await reply.fill('More');
  await reply.press('Enter');
  await expect(title).toHaveText('Tests failed', { timeout: 20_000 });
  await button('Tests failed').press('Enter');
  await expect(card).toContainText('42 passed, 1 failed');
  await garden.ask('updateRepository', { repositoryId, test: 'npm test' });
  await reply.fill('Repair it');
  await reply.press('Enter');
  await expect(title).toHaveText('The plugin changed', { timeout: 20_000 });
  await expect(button('Show the preview')).toBeVisible();
});

test('a file that the plugin names and that git ignores is said in the preview', async ({ garden }) => {
  await make(garden);
  write(garden, 'tide-times', '.gitignore', 'made.js\n');
  write(garden, 'tide-times', 'made.js', 'export const tides = [];\n');
  write(garden, 'tide-times', 'main.js', "import { tides } from './made.js';\ndocument.querySelector('h1').textContent = `It works ${tides.length}`;\n");
  const found = garden.page.getByRole('region', { name: 'What Puffin found' });
  await expect(found).toContainText('made.js', { timeout: 15_000 });
  await expect(found).toContainText('This is no part of the plugin, and main.js names it.');
  await expect(foot(garden)).toContainText('Not installed', { timeout: 20_000 });
  await garden.settled();
  expect((await weakText(garden.page)).weak).toEqual([]);
  if (shots) await garden.page.screenshot({ path: `${shots}/left-out-preview.png` });
});

test('a saved change takes the place of what is in view, and nothing else moves', async ({ garden }) => {
  const { page } = garden;
  await make(garden);
  await garden.finished();
  await garden.box.fill('Not sent yet');
  await garden.settled();
  await page.evaluate(() => {
    const all = globalThis as unknown as { kept: Element[]; began: string[] };
    all.kept = [...document.querySelectorAll('.pane, .chat, .preview, .composer textarea')];
    all.began = [];
    const real = Element.prototype as { animate: (this: Element, ...given: unknown[]) => Animation };
    const { animate } = real;
    real.animate = function (...given) {
      all.began.push(this.className);
      return animate.apply(this, given);
    };
  });
  write(garden, 'tide-times', 'main.html', '<!doctype html><link rel="stylesheet" href="puffin/kit.css"><script type="module" src="puffin/kit.js"></script><h1>High at noon</h1>');
  await expect.poll(() => panels(garden), { timeout: 15_000 }).toEqual([expect.objectContaining({ title: 'High at noon', isVisible: true })]);
  // With a mistake the last good one stays, and the mistake is said.
  write(garden, 'tide-times', 'plugin.json', '{');
  const findings = page.getByRole('region', { name: 'What Puffin found' });
  await expect(findings).toContainText('1 thing to repair first');
  expect(await panels(garden)).toEqual([expect.objectContaining({ title: 'High at noon' })]);
  await expect(foot(garden).getByRole('button', { name: 'Review and install' })).toHaveAttribute('aria-disabled', 'true');
  expect(await page.evaluate(() => {
    const { kept, began } = globalThis as unknown as { kept: Element[]; began: string[] };
    return { kept: kept.every((one) => one.isConnected), began };
  })).toEqual({ kept: true, began: [] });
  await expect(garden.box).toHaveValue('Not sent yet');
  await expect(garden.box).toBeFocused();

  await findings.getByRole('button', { name: 'Ask the agent to repair it' }).click();
  await expect(page.locator('.bubble').last()).toContainText('Please repair it:');
  await expect(page.locator('.chat').getByRole('textbox', { name: 'Message' })).toHaveValue('Not sent yet');
});

test('light and dark, narrow and wide, only for the preview', async ({ garden }) => {
  const { page } = garden;
  await garden.palette('light mode');
  await make(garden);
  const bar = page.locator('.prevbar');
  const wide = (await panels(garden))[0]!.width;
  await bar.getByRole('button', { name: 'Dark' }).click();
  await expect.poll(() => panels(garden)).toEqual([expect.objectContaining({ scheme: 'dark', isVisible: true })]);
  expect(await page.evaluate(() => document.documentElement.style.colorScheme)).toBe('light');
  await bar.getByRole('button', { name: 'Narrow' }).click();
  await expect.poll(async () => (await panels(garden))[0]).toMatchObject({ width: 300, isVisible: true });
  expect(wide).toBeGreaterThan(300);
  // A new version is dark too.
  write(garden, 'tide-times', 'main.html', '<!doctype html><link rel="stylesheet" href="puffin/kit.css"><script type="module" src="puffin/kit.js"></script><h1>Low at six</h1>');
  await expect.poll(() => panels(garden), { timeout: 15_000 }).toEqual([expect.objectContaining({ title: 'Low at six', scheme: 'dark', width: 300, isVisible: true })]);
  for (const mode of ['light mode', 'dark mode']) {
    await garden.palette(mode);
    await garden.settled();
    expect.soft((await weakText(page)).weak, mode).toEqual([]);
  }
});

test('a theme is seen on real pieces, and can be tried on the whole window for a minute', async ({ garden }) => {
  const { page } = garden;
  await make(garden, 'Paper map');
  await page.clock.install();
  change(garden, 'paper-map', { tabs: [], commands: [], theme: { seed: '#2e6b3a', sizes: { 'r-full': 0, 'font-display': ['Georgia'] }, parts: { card: { border: { width: 2, colour: 'outline' } } } } });
  const sample = page.getByRole('img', { name: /^Puffin with the theme Paper map/ });
  await expect(sample).toBeVisible({ timeout: 15_000 });
  expect(await panels(garden)).toEqual([]);
  const primary = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--primary'));
  const before = await primary();
  expect(await sample.evaluate((one) => one.style.getPropertyValue('--primary'))).not.toBe(before);
  // Its parts are in the sample, and nowhere else.
  expect(await page.locator('.themesample .card').evaluate((one) => getComputedStyle(one).borderTopWidth)).toBe('2px');
  await garden.palette('plugins');

  await page.getByRole('button', { name: 'Try it on the whole window' }).click();
  await expect.poll(primary).not.toBe(before);
  await page.clock.runFor(61_000);
  await expect.poll(primary).toBe(before);
  await page.getByRole('button', { name: 'Try it on the whole window' }).click();
  await expect.poll(primary).not.toBe(before);
  await page.getByRole('button', { name: 'Go back to your own look' }).click();
  await expect.poll(primary).toBe(before);
});

test('one that others made becomes a copy, after the question whether to trust it', async ({ garden }) => {
  const { view } = garden;
  const { proposal } = await garden.ask('lookAtPlugin', { from: 'https://example.com/app-size' });
  await garden.ask('installPlugin', { proposalId: proposal.id });
  await garden.palette('make a plugin');
  await view.getByRole('button', { name: 'One I have' }).click();
  await garden.page.getByRole('menuitem', { name: /App size/ }).or(garden.page.locator('.menu button', { hasText: 'App size' })).first().click();
  await expect(view.locator('.composer')).toContainText('A copy of App size');
  await garden.send('Show megabytes');
  await expect(view.locator('.trust')).toBeVisible();
  await expect(garden.box).toHaveValue('Show megabytes');
  await garden.asked();
  await view.getByRole('button', { name: 'Trust this folder' }).click();
  await expect(view.locator('.trust')).toHaveCount(0);
  await garden.box.press('Enter');
  await expect(garden.tab('Preview: My App size')).toBeVisible();
  expect((await garden.page.locator('#side').innerText())).not.toContain('My App size\nNo chat');
});

test('what a plugin tells agents is read before the yes, and its prompts carry its name', async ({ garden }) => {
  const { page, view } = garden;
  await garden.palette('add a plugin');
  await view.getByRole('textbox', { name: 'Address of the plugin' }).fill('https://example.com/garden-notes');
  await page.keyboard.press('Enter');
  const asks = rights(garden);
  await expect(asks).toContainText('Use it before you change something that was decided earlier.');
  await expect(asks).not.toContainText('Tall plants go to the north');
  await garden.asked(rights(garden));
  await asks.getByRole('button', { name: 'Add' }).press('Enter');
  // Not yet: it leads to what was not read.
  const unfold = asks.getByRole('button', { name: /^Read: Instructions “Planting plan”/ });
  await expect(unfold).toBeFocused();
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/rights-words.png` });
  await page.keyboard.press('Enter');
  await expect(asks).toContainText('Tall plants go to the north');
  await expect(asks).toContainText('# Planting plan'); // Not drawn as Markdown.
  await asks.getByRole('button', { name: 'Add' }).click();
  await expect(asks).toHaveCount(0);

  await garden.newChat();
  await garden.palette('what to do this week');
  await expect(garden.box).toHaveValue(/^Look at the planting plan/);
  await expect(view).toContainText('Some of this text is from the plugin Garden notes.');
  await garden.palette('prompts');
  await expect(view.getByRole('listitem').filter({ hasText: 'What to do this week' })).toContainText('From the plugin Garden notes');
});

test('pictures', async ({ garden }) => {
  test.skip(!shots, 'Only on request.');
  test.setTimeout(120_000);
  const { page } = garden;
  const take = async (name: string) => {
    for (const mode of ['light', 'dark']) {
      await garden.palette(`${mode} mode`);
      await garden.settled();
      // The panel is a view of its own, which a picture of the page does not have. So what it shows goes in its place.
      await page.waitForTimeout(700);
      const still = await garden.app.evaluate(async ({ BrowserWindow }) => {
        const views = BrowserWindow.getAllWindows()[0]!.contentView.children as Electron.WebContentsView[];
        return (await views.find((one) => one.webContents?.getURL().startsWith('puffin-panel://preview-'))?.webContents.capturePage())?.toDataURL() ?? null;
      });
      if (still) await page.locator('.layer .still').evaluate((one, src) => (((one as HTMLImageElement).src = src), (one as HTMLImageElement).decode()), still);
      await page.locator('.tip').evaluateAll((all) => all.forEach((one) => ((one as HTMLElement).style.display = 'none')));
      await page.screenshot({ path: `${shots}/studio-${name}-${mode}.png` });
    }
  };
  await garden.palette('plugins');
  await garden.palette('make a plugin');
  await expect(garden.tab('New plugin')).toBeVisible();
  await take('start');
  await garden.send('Tide times');
  await expect.poll(() => panels(garden), { timeout: 15_000 }).toHaveLength(1);
  await garden.finished();
  await take('preview');
  write(garden, 'tide-times', 'plugin.json', '{');
  await expect(page.getByRole('region', { name: 'What Puffin found' })).toBeVisible();
  await take('findings');
  writeFileSync(join(`${garden.home}-plugins`, 'tide-times', 'plugin.json'), JSON.stringify({ id: 'tide-times', name: 'Paper map', description: 'Soft sand and dark green.', version: '1.0', api: 1, theme: { seed: '#2e6b3a', sizes: { 'font-display': ['Georgia'], 'r-l': 6, 'r-full': 8 }, parts: { card: { border: { width: 1, colour: 'outline' } } } } }));
  await expect(page.locator('.themesample')).toBeVisible();
  await take('theme');
  await foot(garden).getByRole('button', { name: 'Review and install' }).click();
  await garden.asked(rights(garden));
  await rights(garden).getByRole('button', { name: 'Add' }).click();
  await expect(garden.view.getByRole('heading', { name: 'Share it' })).toBeVisible();
  await take('installed');
});
