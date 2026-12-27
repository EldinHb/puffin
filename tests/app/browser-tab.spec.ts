import type { Bridge } from '../../src/protocol/index.ts';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// The tab of the browser, whose pages are played. Where a real page lies in the window is in browser-view.spec.ts.

const shots = process.env.PUFFIN_SHOTS;
const address = (garden: Puffin) => garden.view.getByRole('textbox', { name: 'Address' });
const note = (garden: Puffin) => garden.view.locator('.webnote');
const body = (garden: Puffin) => garden.view.locator('.webbody');
const button = (garden: Puffin, name: string) => garden.view.getByRole('button', { name, exact: true });

/** How many there are in the app, with a tab or without. */
const count = async (garden: Puffin) => (await pagesOf(garden)).length;
const pagesOf = ({ page }: Puffin) =>
  page.evaluate(async () => {
    const reply = await (window as unknown as { puffin: Bridge }).puffin.browse('pages', {});
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value.pages;
  });

async function go(garden: Puffin, to: string) {
  await address(garden).fill(to);
  await address(garden).press('Enter');
}

async function openBrowser(garden: Puffin, to?: string) {
  await garden.palette('open a browser');
  await expect(address(garden)).toBeFocused();
  if (to) await go(garden, to);
}

test('a page: go somewhere, back, forward, stop, and what cannot be opened says why', async ({ garden }) => {
  await openBrowser(garden);
  await expect(garden.view).toContainText('No page yet');
  await go(garden, 'localhost:3000/garden');
  await expect(garden.tab('garden at localhost:3000')).toBeVisible();
  await expect(body(garden)).toBeFocused();
  await expect(body(garden).locator('.still')).toHaveAttribute('src', /^data:/);
  await expect(button(garden, 'Back')).toBeDisabled();
  await go(garden, 'localhost:3000/plants');
  await expect(garden.tab('plants at localhost:3000')).toBeVisible();
  await button(garden, 'Back').click();
  await expect(garden.tab('garden at localhost:3000')).toBeVisible();
  await button(garden, 'Forward').click();
  await expect(garden.tab('plants at localhost:3000')).toBeVisible();

  await go(garden, 'file:///etc/hosts');
  await expect(garden.view.getByRole('alert')).toContainText('This browser only opens web pages');
  await expect(address(garden)).toHaveValue('file:///etc/hosts'); // What was typed stays.
  await address(garden).press('Escape');
  await expect(address(garden)).toHaveValue(/localhost:3000\/plants/);

  await go(garden, 'localhost:3000/slow');
  await button(garden, 'Stop loading').click();
  await expect(button(garden, 'Load again')).toBeEnabled();
  await go(garden, 'localhost:4000/offline');
  await expect(body(garden)).toContainText('Nothing listens on localhost:4000.');
  await expect(garden.view.getByRole('alert')).toHaveCount(1);
});

test('what a page says stands in its own bar with its name, and what Puffin stopped can be allowed', async ({ garden }) => {
  await openBrowser(garden, 'example.com/confirm');
  await expect(note(garden)).toContainText('example.com says');
  await expect(note(garden)).toContainText('Remove this garden?');
  await expect(garden.page.getByRole('dialog')).toHaveCount(0);
  await button(garden, 'Cancel').click();
  await expect(garden.tab('You said no')).toBeVisible();
  await expect(note(garden)).toHaveCount(0);
  await go(garden, 'example.com/alert');
  await expect(note(garden)).toContainText('The roses need water.');
  await expect(button(garden, 'Cancel')).toHaveCount(0);
  await button(garden, 'OK').click();
  await go(garden, 'example.com/leave');
  await expect(note(garden)).toContainText('Leave example.com?');
  await button(garden, 'Stay').click();
  await go(garden, 'example.com/private');
  await expect(note(garden)).toContainText('which is on this computer');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, theme).toEqual([]);
  }
  await button(garden, 'Open it').click();
  await expect(address(garden)).toHaveValue(/localhost:3000/);
  await go(garden, 'example.com/download');
  await expect(note(garden)).toContainText('garden.zip');
  await button(garden, 'OK').click();
  await expect(note(garden)).toHaveCount(0);
});

test('a page that does not respond says so in its bar, with a way on by keyboard', async ({ garden }) => {
  await openBrowser(garden, 'example.com/hang');
  await expect(garden.view.getByRole('alert')).toContainText('example.com does not respond.');
  await expect(button(garden, 'Point')).toBeDisabled();
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    // What cannot be used now may be faint.
    expect.soft((await weakText(garden.page)).weak.filter((one) => !one.includes('“Point”')), theme).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/hang-${theme.split(' ')[0]}.png` });
  }
  await button(garden, 'Stop the page').press('Enter');
  await expect(note(garden)).toHaveCount(0);
  await expect(body(garden)).toBeFocused();
  await expect(body(garden)).toContainText('You stopped this page.');
  await button(garden, 'Load again').last().click();
  await expect(note(garden)).toContainText('does not respond');
  await button(garden, 'Reload').press('Enter');
  await expect(note(garden)).toHaveCount(0); // Until it is there again, and as busy as before.
  await expect(note(garden)).toContainText('does not respond');
  await go(garden, 'example.com/garden');
  await expect(garden.tab('garden at example.com')).toBeVisible();
  await expect(note(garden)).toHaveCount(0);
});

test('opening a browser goes to the empty one that is there, and gives a new one when it is used', async ({ garden }) => {
  const plus = async () => {
    await garden.page.locator('.pane.focus').getByRole('button', { name: 'Open in this pane' }).click();
    await garden.page.locator('.menu button').filter({ hasText: 'Only yours' }).click();
  };
  await openBrowser(garden);
  await openBrowser(garden);
  expect(await count(garden)).toBe(1);
  await plus();
  await expect(address(garden)).toBeFocused();
  expect(await count(garden)).toBe(1);
  await go(garden, 'localhost:3000/garden');
  await expect(garden.tab('garden at localhost:3000')).toBeVisible();
  await openBrowser(garden);
  expect(await count(garden)).toBe(2);
});

test('what was refused at once is told one after the other, by keyboard too, and a newer one does not take the place of what you read', async ({ garden }) => {
  await openBrowser(garden, 'example.com/private-download');
  await expect(note(garden)).toHaveCount(1);
  await expect(note(garden)).toContainText('1 more after this');
  const first = await note(garden).locator('span').innerText();
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/refusals.png` });
  expect((await weakText(garden.page)).weak).toEqual([]);

  const newer = { id: 'newer', text: 'This page wanted something else.', allow: 'Open it' };
  const [page] = await pagesOf(garden);
  await garden.app.evaluate(({ BrowserWindow }, page) => BrowserWindow.getAllWindows()[0]!.webContents.send('browser', { type: 'page', page }), { ...page!, refused: newer, alsoRefused: [page!.refused!, ...page!.alsoRefused] });
  await expect(note(garden)).toContainText('2 more after this');
  await expect(note(garden).locator('span')).toHaveText(first);

  await note(garden).getByRole('button').last().press('Enter');
  await expect(note(garden).locator('span')).not.toHaveText(first);
  await expect(note(garden)).not.toContainText('more after this');
  await expect(note(garden).getByRole('button').last()).toBeFocused();
  await garden.page.keyboard.press('Enter');
  await expect(note(garden)).toHaveCount(0);
  await expect(body(garden)).toBeFocused();
});

test('a page of the agent comes beside its chat without taking anything from you, and can be taken over', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await garden.send('browser: open {"address":"localhost:3000/garden"}\nbrowser: open {"address":"example.com"}');
  await garden.box.fill('half a thought');
  await expect(garden.tab('garden at localhost:3000')).toBeVisible();
  await expect(page.locator('.pane:not(.away)')).toHaveCount(2);
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('half a thought');

  // The agent asks before it goes to another site, and has the page meanwhile.
  await expect(garden.view.getByRole('button', { name: 'Allow once' })).toBeVisible();
  const bar = page.locator('.webnote');
  await expect(bar).toContainText('is using this page.');
  await bar.getByRole('button', { name: 'Take over' }).click();
  await expect(bar).toContainText('You have this page.');
  await bar.getByRole('button', { name: 'Give back' }).click();
  await expect(bar).toContainText('is using this page.');
  await bar.getByRole('button', { name: 'Stop' }).click();
  await expect(bar).toHaveCount(0);

  // The chat has one page, so this is the same one.
  await garden.tab('Hello').click();
  await garden.palette('open a browser');
  await expect(garden.view.locator('.webbody')).toBeFocused();
  await expect(page.locator('.webview')).toHaveCount(1);
});

test('a page that opens another one gives it a tab beside it, and both are back after a restart', async ({ garden }) => {
  await openBrowser(garden, 'localhost:3000/new-tab');
  await expect(garden.tab('opened at localhost:3000')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.tab('new-tab at localhost:3000')).toBeVisible();
  await garden.page.waitForTimeout(400); // It is kept a moment later.
  await garden.close();
  await garden.open();
  // The one behind is not loaded before the user looks at it.
  await expect(garden.tab('opened at localhost:3000')).toHaveAttribute('aria-selected', 'true');
  await expect(address(garden)).toHaveValue(/localhost:3000\/opened/);
  await expect.poll(() => count(garden)).toBe(1);
  await garden.tab('new-tab at localhost:3000').click();
  await expect.poll(() => count(garden)).toBeGreaterThan(1);
});

test('the pages of a chat go when it cannot come back any more, and all go when the browser is turned off', async ({ garden }) => {
  await garden.say('Hello');
  await openBrowser(garden, 'localhost:3000/garden');
  await expect(garden.tab('garden at localhost:3000')).toBeVisible();
  await garden.newChat();
  await openBrowser(garden, 'localhost:3000/own');
  await expect(garden.tab('own at localhost:3000')).toBeVisible();
  expect(await count(garden)).toBe(2);

  // Its chat can still be brought back, and then the page is as it was.
  const row = garden.page.locator('#side .chatrow').filter({ hasText: 'Hello' }).locator('.item');
  await row.press('Delete');
  await expect(garden.tab('garden at localhost:3000')).toHaveCount(0);
  expect(await count(garden)).toBe(2);
  await garden.page.getByRole('button', { name: 'Undo' }).click();
  await garden.tab('Hello').click();
  await garden.palette('open a browser');
  await expect(address(garden)).toHaveValue(/garden/);

  await garden.turnPlugin('Browser');
  await expect(garden.tab('garden at localhost:3000')).toHaveCount(0);
  await expect.poll(() => count(garden)).toBe(0);
});

const pin = (garden: Puffin) => garden.page.locator('.pin');

test('point at something: what you say goes to the chat of the page with what it is about, and what you typed there stays', async ({ garden }) => {
  await garden.say('Hello');
  await garden.box.fill('half a thought');
  await openBrowser(garden, 'localhost:3000/garden');
  await expect(garden.tab('garden at localhost:3000')).toBeVisible();
  await button(garden, 'Point').click();
  await expect(pin(garden)).toContainText('button “Share garden”');
  await expect(pin(garden)).toContainText('Goes to “Hello”');
  await expect(garden.view.getByRole('textbox', { name: 'What should change?' })).toBeFocused();
  for (const theme of ['dark mode', 'ledger', 'light mode']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, theme).toEqual([]);
  }

  // Escape goes on without it.
  await garden.view.getByRole('textbox', { name: 'What should change?' }).press('Escape');
  await expect(pin(garden)).toHaveCount(0);
  await expect(body(garden)).toBeFocused();
  await expect(button(garden, 'Point')).toHaveAttribute('aria-pressed', 'false');

  await button(garden, 'Point').click();
  await expect(pin(garden)).toBeVisible();
  await garden.view.getByRole('textbox', { name: 'What should change?' }).fill('Put it at the left');
  await garden.page.keyboard.press('Enter');
  await expect(pin(garden)).toHaveCount(0);
  await garden.tab('Hello').click();
  const message = garden.view.locator('.bubbles').last();
  await expect(message).toContainText('Put it at the left');
  await expect(garden.box).toHaveValue('half a thought');
  await message.getByRole('button', { name: 'Share garden' }).click();
  await expect(message).toContainText('main > button.share');
  await expect(message).toContainText('ShareButton');
  await garden.finished();
});

test('point in a page of your own starts a new chat, and a message that is taken back still points', async ({ garden }) => {
  await openBrowser(garden, 'localhost:3000/plain');
  await expect(garden.tab('plain at localhost:3000')).toBeVisible();
  await button(garden, 'Point').click();
  await expect(pin(garden)).toContainText('Goes to a new chat');
  await pin(garden).getByRole('button', { name: 'Make it blue' }).click();
  await expect(garden.view.locator('.bubbles')).toContainText('Make it blue');
  await expect(garden.view.locator('.bubbles')).toContainText('Share garden');
  await garden.finished();

  const chatId = await garden.page.evaluate(() => (JSON.parse(localStorage.getItem('workspace')!) as { tabs: { kind: string; about: string }[] }).tabs.find(({ kind, about }) => kind === 'chat' && about)!.about);
  garden.holdAfter('I');
  await garden.send('Give me a long reply');
  await expect(garden.view.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  const pointed = { address: 'http://localhost:3000/garden', title: 'Garden', window: { width: 800, height: 500 }, role: 'link', name: 'Beds', tag: 'a', selector: 'nav > a', text: 'Beds', html: '<a>Beds</a>', size: { width: 40, height: 20 }, color: 'red', background: 'white', font: '16px serif', component: null, source: null, picture: null };
  await garden.ask('sendMessage', { chatId, text: 'Make this larger', pointed });
  await expect(garden.view.locator('.waiting')).toContainText('Make this larger');
  await garden.view.getByRole('button', { name: 'Take back' }).click();
  await expect(garden.box).toHaveValue('Make this larger');
  await expect(garden.view.locator('.composer')).toContainText('link “Beds”');
  await garden.page.waitForTimeout(400); // It is kept a moment later.
  await garden.page.reload();
  await expect(garden.view.locator('.composer')).toContainText('link “Beds”');
  await garden.view.getByRole('button', { name: 'Leave out link “Beds”' }).click();
  await expect(garden.view.locator('.composer')).not.toContainText('Beds');
  garden.goOn();
});

test('while you point, the address makes place for what to do, and Escape stops', async ({ garden }) => {
  await openBrowser(garden, 'localhost:3000/slow');
  await button(garden, 'Point').click();
  await expect(garden.view.locator('.webbar .hint')).toHaveText('Click what you want to change. Escape stops.');
  await garden.page.keyboard.press('Escape');
  await expect(garden.view.locator('.webbar .hint')).toHaveCount(0);
});

test('a step of the agent in the browser shows what the page looked like', async ({ garden }) => {
  await garden.say('Hello');
  await garden.send('browser: open {"address":"localhost:3000/garden"}\nbrowser: click {"number":1}');
  const worked = garden.view.getByRole('button', { name: /^Worked for/ });
  await expect(worked).toHaveCount(2);
  await worked.last().click();
  await garden.view.locator('.steps .step').last().click();
  const picture = garden.view.getByRole('img', { name: 'The page after this step' });
  await expect(picture).toBeVisible();
  expect(await picture.evaluate((one: HTMLImageElement) => one.naturalWidth)).toBeGreaterThan(0);
});

test('the settings of a project say which sites its agents may use, and can forget what the browser keeps', async ({ garden }) => {
  await garden.say('Hello');
  await garden.send('browser: open {"address":"example.com"}');
  await garden.asked();
  await garden.view.getByRole('button', { name: 'Always allow' }).click();
  await garden.finished();
  await garden.page.keyboard.press('Meta+k');
  await garden.page.keyboard.type('projects');
  await garden.page.getByRole('option', { name: /^Projects/ }).first().click();
  const site = garden.view.getByRole('listitem').filter({ hasText: 'example.com' });
  await expect(site).toBeVisible();
  await site.getByRole('button', { name: 'Take back' }).click();
  await expect(site).toHaveCount(0);
  await button(garden, 'Forget everything that the browser keeps of garden-planner').click();
  await expect(garden.view).toContainText('You will be signed out of all sites');
  await button(garden, 'Forget everything').press('Enter');
  await expect(garden.page.locator('.snack')).toContainText('The browser forgot everything of garden-planner.');
});

test('in a page the pane keys are still those of Puffin, also when they were changed and after the window was loaded again', async ({ garden }) => {
  const { page } = garden;
  const strip = page.locator('.keystrip');
  await openBrowser(garden, 'localhost:3000/key');
  await expect(strip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(strip).toHaveCount(0);
  await expect(body(garden)).toBeFocused(); // Enter goes back into the page.

  await garden.palette('keyboard');
  await garden.view.getByRole('button', { name: /^Change/ }).click();
  await page.keyboard.press('Control+g');
  await expect(garden.view).toContainText('Control G');
  await page.reload();
  await garden.tab('key at localhost:3000').click();
  await go(garden, 'localhost:3000/key-again');
  await expect(strip).toBeVisible();
});

test('the script that an agent wants to run in a page can be read in full before a yes, and afterwards in its step', async ({ garden }) => {
  const { page } = garden;
  const code = `const all = [...document.querySelectorAll('.plant')];\n${'const wet = all.filter((one) => one.dataset.water > 3);\n'.repeat(40)}all.length`;
  await garden.say('Hello');
  await garden.palette('mode ask');
  await garden.send(`browser: open {"address":"localhost:3000/garden"}\nbrowser: script ${JSON.stringify({ code })}`);
  const card = garden.view.locator('.approval');
  await expect(card).toContainText('Run a script in the page of localhost:3000');
  await expect(card).toContainText('There is more below. Scroll to read all of it.');
  const all = card.getByRole('group', { name: 'What will happen' });
  expect(await all.innerText()).toBe(code);
  await all.focus();
  await page.keyboard.press('End');
  await expect(card).not.toContainText('There is more below.');
  await garden.asked();
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  const worked = garden.view.getByRole('button', { name: /^Worked for/ });
  await expect(worked).toHaveCount(2);
  await worked.last().click();
  const step = garden.view.getByRole('button', { name: /^Run a script in the page/ });
  expect((await step.boundingBox())!.height).toBeLessThan(40);
  await step.click();
  const steps = garden.view.locator('.steps').last();
  expect(await steps.getByRole('group', { name: 'What it was' }).innerText()).toBe(code);
  await expect(steps.getByRole('group', { name: 'Output' })).toContainText('"Garden"');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(page)).weak, theme).toEqual([]);
  }
});

test('a link opens beside its chat, once, and as a page that no agent uses; the own browser is a key, a menu or a setting away', async ({ garden }) => {
  const { app, page, view } = garden;
  await app.evaluate(({ shell }) => {
    const opened = ((globalThis as unknown as { opened: string[] }).opened = []) as string[];
    shell.openExternal = (address) => (opened.push(address), Promise.resolve());
  });
  const own = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  await page.evaluate(() => {
    navigator.clipboard.writeText = (text) => ((window as unknown as { copied: string }).copied = text, Promise.resolve());
  });
  await garden.say('See [the garden](http://localhost:3000/garden), [the plants](http://localhost:3000/plants) or [write](mailto:gardener@example.com)');
  const link = (name: string) => page.locator('.md').last().getByRole('link', { name });
  const panes = page.locator('.pane');
  const opened = () => pagesOf(garden).then((all) => all.map(({ address, chatId }) => [address, chatId]));

  await link('the garden').click();
  await expect(garden.tab('garden at localhost:3000')).toHaveAttribute('aria-selected', 'true');
  await expect(panes).toHaveCount(2);
  await expect(link('the garden')).toBeInViewport(); // The chat stays where it was.
  expect(await opened()).toEqual([['http://localhost:3000/garden', null]]);
  await link('the plants').click();
  await expect(garden.tab('plants at localhost:3000')).toHaveAttribute('aria-selected', 'true');
  await expect(panes).toHaveCount(2);
  // It is open already, so that tab shows.
  await link('the garden').press('Enter');
  await expect(garden.tab('garden at localhost:3000')).toHaveAttribute('aria-selected', 'true');
  expect(await opened()).toHaveLength(2);
  expect(await own()).toEqual([]);

  await link('write').click();
  await expect.poll(own).toEqual(['mailto:gardener@example.com']);
  await link('the plants').press('Meta+Enter');
  await expect.poll(own).toHaveLength(2);
  const menu = page.getByRole('menu', { name: 'Link' });
  await link('the plants').click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Open in Puffin', 'Open in your own browser', 'Copy the link']);
  await garden.settled();
  if (shots) await page.screenshot({ path: `${shots}/link-menu.png` });
  await menu.getByRole('menuitem', { name: 'Open in your own browser' }).click();
  await expect.poll(own).toHaveLength(3);
  await link('the plants').press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Copy the link' }).press('Enter');
  await expect.poll(() => page.evaluate('window.copied')).toBe('http://localhost:3000/plants');
  await expect(link('the plants')).toBeFocused();

  await garden.palette('safari');
  await view.getByRole('button', { name: 'In your own browser' }).click();
  await garden.settled();
  expect.soft((await weakText(page)).weak).toEqual([]);
  if (shots) await page.screenshot({ path: `${shots}/link-setting.png` });
  await garden.paneKey('x');
  await link('the plants').click();
  await expect.poll(own).toHaveLength(4);
  await garden.palette('safari');
  await view.getByRole('button', { name: 'In Puffin' }).click();
  await garden.paneKey('x');
  await garden.turnPlugin('Browser');
  await garden.paneKey('x');
  await link('the plants').click();
  await expect.poll(own).toHaveLength(5);
});

test('a link in a narrow window opens in front of its chat, which keeps its place', async ({ garden }) => {
  await garden.size(720, 700);
  await garden.say('See [the garden](http://localhost:3000/garden)');
  await garden.page.locator('.md').last().getByRole('link').click();
  await expect(garden.tab('garden at localhost:3000')).toHaveAttribute('aria-selected', 'true');
  await expect(garden.page.locator('.pane')).toHaveCount(1);
  await expect(garden.page.getByRole('tab')).toHaveCount(2);
});
