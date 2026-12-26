import type { Page } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// The daily tools: files with an editor, search and terminals. Their engine halves are played.

const row = (page: Page, name: string) => page.locator('#side .item').filter({ has: page.locator('.t').getByText(name, { exact: true }) });
const editor = (garden: Puffin) => garden.view.locator('.cm-content');
const screen = (garden: Puffin) => garden.view.locator('.xterm-accessibility-tree');
const category = (page: Page, name: string) => page.locator('#rail').getByRole('button', { name, exact: true });
const withoutTab = (page: Page) => page.locator('#side').getByRole('region', { name: 'Terminals without a tab' });
const mark = (garden: Puffin, name: string) => garden.tab(name).locator('.dot');

async function openFile(garden: Puffin, ...path: string[]) {
  const { page } = garden;
  if ((await category(page, 'Files').getAttribute('aria-expanded')) !== 'true') await category(page, 'Files').click();
  for (const name of path) if ((await row(page, name).getAttribute('aria-expanded')) !== 'true') await row(page, name).click();
  await expect(editor(garden)).toBeVisible();
}

test('the rail, tabs, commands and keys come from the plugins, and go when one is turned off', async ({ garden }) => {
  const { page } = garden;
  await expect(page.locator('#rail button')).toHaveCount(8); // Chats, files, search, git, board, schedules, plugins, settings.
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await expect(garden.tab('warning.ts')).toBeVisible();
  await garden.paneKey('t');
  await expect(screen(garden)).toContainText('garden %');
  await page.keyboard.type('serve\n');
  await expect(garden.tab('serve')).toBeVisible();

  const turn = (name: string) => garden.turnPlugin(name);
  await garden.palette('plugins');
  await row(page, 'Files').click();
  await category(page, 'Files').click();
  await garden.view.getByRole('switch', { name: 'Files' }).click();
  await expect(category(page, 'Files')).toHaveCount(0);
  await expect(garden.tab('warning.ts')).toHaveCount(0);
  // The list that was open is gone too, so the chats are back.
  await expect(page.locator('#side')).toHaveAccessibleName('Projects and chats');
  await turn('Terminal'); // Something runs in it, so this asks first.
  await expect(page.getByRole('dialog')).toContainText('a program in a terminal');
  await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
  await expect(garden.tab('serve')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open in this pane' })).toBeVisible(); // The browser is still there.
  await turn('Browser');
  await expect(page.getByRole('button', { name: 'Open in this pane' })).toHaveCount(0);
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('new terminal');
  await expect(page.getByRole('option', { name: /New terminal/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await turn('Files');
  await expect(category(page, 'Files')).toBeVisible();
  await openFile(garden, 'warning.ts');
});

test('a save that is refused says why and what to do, and what was typed stays', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await editor(garden).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('// all at once');
  await page.keyboard.press('Meta+s');
  const refused = garden.view.getByRole('alert');
  await expect(refused).toContainText('src/frost/warning.ts has more than one kind of line end, and too much changed in it at once to see which line had which. Nothing was changed. Change less between two saves');
  await expect(editor(garden)).toContainText('// all at once');
  await expect(editor(garden)).toBeFocused();
  await expect(mark(garden, 'warning.ts')).toBeVisible();
  await expect(garden.view.getByRole('button', { name: 'Save' })).toBeEnabled();
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(page)).weak, theme).toEqual([]);
  }
  await page.waitForTimeout(400); // It is kept a moment after the last key.
  await page.reload();
  await expect(editor(garden)).toContainText('// all at once');
  await expect(mark(garden, 'warning.ts')).toBeVisible();

  await editor(garden).click();
  await page.keyboard.press('Meta+s');
  await expect(refused).toBeVisible();
  await page.keyboard.press('Meta+ArrowDown');
  for (let left = '// all at once'.length; left; left--) await page.keyboard.press('Backspace');
  await expect(refused).toHaveCount(0); // There is nothing to save any more.
  await page.keyboard.type('// less');
  await page.keyboard.press('Meta+s');
  await expect(mark(garden, 'warning.ts')).toHaveCount(0);
});

test('a file that is not on the disk any more: what you typed can be saved again, and a refusal takes none of it', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await editor(garden).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('// half a character');
  await garden.ask('callPlugin', { pluginId: 'files', name: 'remove', params: { place: { kind: 'own', repositoryId: await garden.repository() }, path: 'src/frost/warning.ts' } });
  const again = garden.view.getByRole('button', { name: 'Save it again' });
  await again.click();
  await expect(garden.view.getByRole('alert').filter({ hasText: 'would not read back as the text you have. Nothing was changed. Take out the characters you added last' })).toBeVisible();
  await expect(editor(garden)).toContainText('// half a character');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/gone-refused.png` });
  expect((await weakText(page)).weak).toEqual([]);
  await editor(garden).click();
  await page.keyboard.press('Meta+ArrowDown');
  for (let left = 'a character'.length; left; left--) await page.keyboard.press('Backspace');
  await again.click();
  await expect(garden.view.getByRole('alert')).toHaveCount(0);
  await expect(mark(garden, 'warning.ts')).toHaveCount(0);
});

test('a file: change it, save it, and what is not saved is still there after a restart', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await expect(garden.view.locator('.filebar')).toContainText('Your folder');
  await expect(garden.view.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await editor(garden).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('// mine');
  await expect(mark(garden, 'warning.ts')).toBeVisible();
  await expect(garden.tab('warning.ts')).toHaveAccessibleDescription(/Not saved/);
  await page.keyboard.press('Meta+s');
  await expect(mark(garden, 'warning.ts')).toHaveCount(0);
  await expect(garden.view.getByRole('button', { name: 'Save' })).toHaveCount(0);

  await page.keyboard.type(' and more');
  await expect(mark(garden, 'warning.ts')).toBeVisible();
  await page.waitForTimeout(400); // It is kept a moment after the last key.
  await page.reload();
  await expect(editor(garden)).toContainText('// mine and more');
  await expect(mark(garden, 'warning.ts')).toBeVisible();
  await editor(garden).click();
  // Undoing by hand to what is on the disk is as good as saving.
  await page.keyboard.press('Meta+ArrowDown');
  for (let left = ' and more'.length; left; left--) await page.keyboard.press('Backspace');
  await expect(mark(garden, 'warning.ts')).toHaveCount(0);

  await page.keyboard.type('!');
  await garden.paneKey('x');
  await expect(page.locator('.snack')).toContainText('You closed warning.ts without saving it.');
  await page.locator('.snack').getByRole('button').click();
  await expect(editor(garden)).toContainText('// mine!');
});

test('a file that changes on the disk is followed, unless you changed it too: then you choose', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'old-day.ts');
  const type = async (text: string) => {
    await editor(garden).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type(text);
  };
  await type('// somebody else\n');
  await page.keyboard.press('Meta+s');
  await expect(editor(garden)).toContainText('And a line of somebody else.'); // Followed, because nothing was unsaved.
  await expect(garden.view.getByRole('alert')).toHaveCount(0);

  await page.keyboard.press('Meta+s');
  await type('// again\n');
  await page.keyboard.press('Meta+s');
  await expect(mark(garden, 'old-day.ts')).toHaveCount(0);
  await type('// mine\n');
  const asks = garden.view.getByRole('alert');
  await expect(asks).toContainText('This file changed on the disk while you were working on it.');
  await asks.getByRole('button', { name: 'Show what differs' }).click();
  await expect(garden.view.locator('.cm-changedLine')).toContainText(['// mine']);
  await asks.getByRole('button', { name: 'Take the one on the disk' }).click();
  await expect(asks).toHaveCount(0);
  await expect(editor(garden)).not.toContainText('// mine');
  await expect(mark(garden, 'old-day.ts')).toHaveCount(0);
  await page.keyboard.press('Meta+z'); // Mine comes back, as a change.
  await expect(editor(garden)).toContainText('// mine');
  await expect(mark(garden, 'old-day.ts')).toBeVisible();
});

test('names in the list: a new file, another name with its tab along, and removing it can be undone', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await page.getByRole('button', { name: 'New file or folder' }).click();
  await page.getByRole('menuitem', { name: 'New file' }).click();
  await page.keyboard.type('notes.md\n');
  await expect(garden.tab('notes.md')).toBeVisible();
  await page.keyboard.type('Water the leeks');
  await expect(editor(garden)).toContainText('Water the leeks');

  await row(page, 'notes.md').press('F2');
  await expect(page.getByRole('textbox', { name: 'New name of notes.md' })).toBeFocused();
  await page.keyboard.type('plan'); // The part before the dot is chosen.
  await page.keyboard.press('Enter');
  await expect(garden.tab('plan.md')).toBeVisible();
  await expect(row(page, 'plan.md')).toBeFocused();
  await expect(editor(garden)).toContainText('Water the leeks'); // Not saved, and still there.
  await expect(mark(garden, 'plan.md')).toBeVisible();

  await row(page, 'package.json').press('Delete');
  await expect(row(page, 'package.json')).toHaveCount(0);
  await page.locator('.snack').getByRole('button').click();
  await expect(row(page, 'package.json')).toBeVisible();
});

test('the copy of a chat is there to read, and a line of it goes into the message', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job in a copy');
  await category(page, 'Files').click();
  await page.getByRole('button', { name: 'Whose files: Your folder' }).click();
  await page.getByRole('menuitemradio', { name: 'A job in a copy' }).click();
  await expect(page.locator('#side .place.copy')).toContainText('Copy of “A job in a copy”');
  await expect(page.getByRole('button', { name: 'New file or folder' })).toHaveCount(0);
  await openFile(garden, 'src', 'frost', 'zones.ts');
  await editor(garden).click();
  await page.keyboard.type('x');
  await expect(editor(garden)).not.toContainText('xexport');
  await expect(mark(garden, 'zones.ts')).toHaveCount(0);
  await garden.view.locator('.cm-lineNumbers .cm-gutterElement', { hasText: '2' }).click();
  await expect(garden.box).toHaveValue(/^In src\/frost\/zones\.ts, line 2 “new Intl/);
  await garden.tab('zones.ts').click();
  await garden.view.getByRole('button', { name: 'Open this file in your folder' }).click();
  await expect(garden.view.getByRole('heading', { name: 'zones.ts is not there any more' })).toBeVisible();
});

test('what is not text, and a file of 20,000 lines', async ({ garden }) => {
  const { page } = garden;
  await category(page, 'Files').click();
  await row(page, 'public').click();
  await row(page, 'icon.png').click();
  await expect(garden.view.getByRole('heading', { name: 'This is not text' })).toBeVisible();
  await row(page, 'src').click();
  await row(page, 'plants.ts').click();
  await expect(editor(garden)).toContainText('plant3 ');
  await editor(garden).click();
  // How long each key holds up the page.
  await page.evaluate(() => {
    const all = globalThis as unknown as { most: number };
    all.most = 0;
    new PerformanceObserver((list) => list.getEntries().forEach(({ duration }) => (all.most = Math.max(all.most, duration)))).observe({ type: 'longtask' });
  });
  await page.keyboard.type('abcdefghijklmnopqrstuvwxyz', { delay: 20 });
  await expect(editor(garden)).toContainText('abcdefghijklmnopqrstuvwxyz');
  console.log('longest task while typing in a large file', await page.evaluate(() => (globalThis as unknown as { most: number }).most));
});

test('search: finds while you type, opens at the line, and is still there after a look at the chats', async ({ garden }) => {
  const { page } = garden;
  const said = page.locator('#side').getByRole('status');
  await category(page, 'Search').click();
  const box = page.getByRole('textbox', { name: 'Search in files' });
  await expect(box).toBeFocused();
  await expect(said).toHaveText('Type two letters or more.');
  await page.keyboard.type('today');
  await expect(said).toHaveText('3 lines in 2 files');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(garden.tab('warning.ts')).toBeVisible();
  await expect(garden.view.locator('.cm-hit')).toContainText('const today = now');
  await expect(garden.view.locator('.cm-hit-word')).toHaveText('today');

  await category(page, 'Projects and chats').click();
  await category(page, 'Search').click();
  await expect(box).toHaveValue('today');
  await expect(said).toHaveText('3 lines in 2 files');
  await box.fill('TODAY');
  await page.getByRole('button', { name: 'Match capitals' }).click();
  await expect(said).toHaveText('Nothing found.');
  await page.getByRole('button', { name: 'Match capitals' }).click();
  await page.getByRole('button', { name: 'Regular expression' }).click();
  await box.fill('to(day');
  await expect(said).toContainText('Unterminated group');

  // More than is shown, and only the lines that are near are in the page.
  await box.fill('plant\\d+');
  await expect(said).toHaveText('The first 5000 lines in 1 file');
  expect(await page.locator('#side .hit').count()).toBeLessThan(300);

});

test('the find bar of a narrow pane covers nothing, and speaks as the rest does', async ({ garden }) => {
  const { page } = garden;
  await garden.paneKey('|');
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await garden.size(1100, 700);
  await garden.view.locator('.cm-content').press('ControlOrMeta+f');
  await expect(garden.view.getByRole('textbox', { name: 'Find' })).toBeFocused();
  for (const name of ['Next', 'Previous', 'Select all', 'Close']) await expect(garden.view.locator('.cm-search').getByRole('button', { name, exact: true })).toBeVisible();
  for (const name of ['Match case', 'Pattern', 'Whole words']) await expect(garden.view.getByRole('checkbox', { name, exact: true })).toBeVisible();
  await garden.settled();
  const covered = await page.locator('.content[data-focus] .cm-search').evaluate((bar) => {
    const parts = [...bar.querySelectorAll('input:not([type=checkbox]), button, label')].map((one) => one.getBoundingClientRect());
    return parts.some((a, i) => parts.some((b, j) => i < j && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
  });
  expect(covered).toBe(false);
});

test('the palette finds files, and searches in them', async ({ garden }) => {
  const { page } = garden;
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('old-day');
  const found = page.getByRole('option', { name: /old-day\.ts/ });
  await expect(found).toContainText('src/frost');
  await page.keyboard.press('Enter');
  await expect(editor(garden)).toBeVisible();
  await expect(editor(garden)).toBeFocused();
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('lows');
  await page.getByRole('option', { name: 'Search for “lows” in files' }).click();
  await expect(page.getByRole('textbox', { name: 'Search in files' })).toHaveValue('lows');
  await expect(page.locator('#side').getByRole('status')).toHaveText('1 line in 1 file');
});

test('a terminal: gets the keys, keeps its text, and a program in it goes on without its tab', async ({ garden }) => {
  const { page } = garden;
  await garden.paneKey('t');
  await expect(screen(garden)).toContainText('garden %');
  await page.keyboard.type('hello\n');
  await expect(screen(garden)).toContainText('You typed: hello');
  // Tab and Escape are for the shell. Control B is ours, and twice is for the shell.
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  expect(await focused()).toBe('Terminal');
  await page.keyboard.press('Control+b');
  await expect(page.locator('.keystrip')).toBeVisible();
  await page.keyboard.press('Control+b');
  await expect(page.locator('.keystrip')).toHaveCount(0);
  await page.keyboard.press('Enter');

  await page.keyboard.type('serve\n');
  await expect(garden.tab('serve')).toBeVisible();
  await page.reload();
  await expect(screen(garden)).toContainText('You typed: hello');
  await expect(garden.tab('serve')).toBeVisible();
  await garden.paneKey('x');
  await expect(page.locator('.snack')).toContainText('serve goes on without its tab. You find it in the list of chats.');
  await category(page, 'Projects and chats').click(); // Closed until there is a chat.
  await withoutTab(page).getByRole('button', { name: /^serve/ }).click();
  await expect(withoutTab(page)).not.toContainText('Ended'); // It keeps its place until the pointer leaves.
  await page.mouse.move(800, 5);
  await expect(withoutTab(page)).toHaveCount(0);
  await expect(screen(garden)).toContainText('Listening on http://localhost:5173');
  // The address in it is a link: a menu, or beside the terminal in the browser.
  const { x, y, height } = (await screen(garden).locator('> *').filter({ hasText: 'Listening on http' }).boundingBox())!;
  const at = [x + 170, y + height / 2] as const; // In the middle of the address.
  await page.mouse.move(at[0] - 4, at[1]);
  await page.mouse.move(...at);
  await expect(page.locator('.xterm-cursor-pointer')).toHaveCount(1);
  await page.mouse.click(...at, { button: 'right' });
  await expect(page.getByRole('menu', { name: 'Link' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.move(at[0] - 4, at[1]);
  await page.mouse.click(...at);
  await expect(garden.page.getByRole('tab', { name: 'localhost:5173' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.xterm-accessibility-tree')).toBeVisible(); // Beside it.
  await garden.paneKey('x');
  await expect(page.getByRole('textbox', { name: 'Terminal' })).toBeFocused();
  await page.keyboard.press('Control+c');
  await expect(garden.tab('Terminal')).toBeVisible();

  await page.keyboard.type('flood\n');
  await expect(screen(garden)).toContainText(/water\s+garden %/, { timeout: 15_000 });
  await page.keyboard.type('exit\n');
  await expect(garden.view.getByRole('status')).toContainText('The shell ended.');
  await garden.view.getByRole('button', { name: 'New terminal here' }).click();
  await expect(garden.view.getByText('The shell ended.')).toHaveCount(0);
  await page.keyboard.type('fresh\n');
  await expect(screen(garden)).toContainText('You typed: fresh');
});

test('a program without a tab is found again after a restart, opened and stopped', async ({ garden }) => {
  await garden.paneKey('t');
  await expect(screen(garden)).toContainText('garden %');
  await garden.page.keyboard.type('serve\n');
  await expect(garden.tab('serve')).toBeVisible();
  await garden.paneKey('x');
  await category(garden.page, 'Projects and chats').click();
  await expect(withoutTab(garden.page)).toContainText('serve');

  await garden.app.close();
  await garden.open();
  const { page } = garden;
  const serve = withoutTab(page).getByRole('button', { name: /^serve/ });
  await expect(serve).toContainText('garden-planner');
  await serve.press('Enter');
  await expect(screen(garden)).toContainText('Listening on http://localhost:5173');
  await expect(withoutTab(page)).toHaveCount(0);

  await garden.paneKey('x');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(page)).weak, theme).toEqual([]);
  }
  const stop = withoutTab(page).getByRole('button', { name: 'Stop serve' });
  await stop.press('Enter');
  await expect(withoutTab(page)).toContainText('Ended');
  await expect(stop).toBeFocused();
  expect((await weakText(page)).weak).toEqual([]);
  await page.keyboard.press('F6');
  await expect(withoutTab(page)).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  // It is really gone, and not only out of the list.
  await page.reload();
  await expect(page.locator('#side')).toContainText('garden-planner');
  await expect(withoutTab(page)).toHaveCount(0);
});

test('terminals without a tab do not move while the pointer or the keyboard is there', async ({ garden }) => {
  const { page } = garden;
  for (let count = 0; count < 3; count++) {
    await garden.paneKey('t');
    await expect(screen(garden)).toContainText('garden %');
    await page.keyboard.type('serve\n');
    await expect(garden.tab('serve')).toBeVisible();
    await garden.paneKey('x');
  }
  await category(page, 'Projects and chats').click();
  const list = withoutTab(page);
  const stops = list.getByRole('button', { name: 'Stop serve' });
  await expect(stops).toHaveCount(3);
  await garden.settled();
  const last = stops.nth(2);
  const place = await last.boundingBox();
  /** It ends without a hand of the user in the list. */
  const ends = (index: number) => stops.nth(index).evaluate((one: HTMLElement) => one.click());

  await last.hover();
  await ends(0);
  await expect(list).toContainText('Ended');
  // Neither does a question that comes above it.
  await garden.send('Ask me a question');
  await expect(garden.view.locator('.card.ask')).toBeVisible();
  await garden.settled();
  expect(await last.boundingBox()).toEqual(place);
  await expect(stops).toHaveCount(3);
  await page.mouse.move(800, 5);
  await expect(stops).toHaveCount(2);
  await expect(page.locator('#side').getByRole('region', { name: 'Needs you' })).toBeVisible();

  await stops.nth(1).press('Shift'); // With the keyboard in the list.
  const there = await stops.nth(1).boundingBox();
  await ends(0);
  await expect(list).toContainText('Ended');
  expect(await stops.nth(1).boundingBox()).toEqual(there);
  await page.keyboard.press('Enter');
  await expect(list.getByText('Ended')).toHaveCount(2);
  await page.keyboard.press('F6');
  await expect(list).toHaveCount(0);
});

test('typing in a file that is read-only says why, and what was typed before stays', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await editor(garden).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('// read-only');
  await page.keyboard.press('Meta+s');
  await expect(mark(garden, 'warning.ts')).toHaveCount(0);
  const why = garden.view.getByRole('alert');
  await page.keyboard.press('ArrowUp');
  await expect(why).toHaveCount(0); // Reading says nothing.
  await page.keyboard.type('x');
  await expect(why).toContainText('This file is read-only.');
  await expect(why.getByRole('button', { name: 'Show in Finder' })).toBeVisible();
  await expect(editor(garden)).toBeFocused();
  await expect(editor(garden)).toContainText('// read-only');
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(page)).weak, theme).toEqual([]);
  }
});

test('text that is dropped into a read-only file says why too', async ({ garden }) => {
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await editor(garden).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type('// read-only');
  await page.keyboard.press('Meta+s');
  await expect(mark(garden, 'warning.ts')).toHaveCount(0);
  const before = await editor(garden).textContent();
  await editor(garden).evaluate((one) => {
    const { left, top } = one.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', 'dropped');
    one.dispatchEvent(new DragEvent('drop', { dataTransfer, clientX: left + 20, clientY: top + 10, bubbles: true, cancelable: true }));
  });
  await expect(garden.view.getByRole('alert')).toContainText('This file is read-only.');
  expect(await editor(garden).textContent()).toBe(before);
});

test('pane keys type nothing and move no cursor: in a file, a message and a terminal, also when they are held', async ({ garden }) => {
  const { page } = garden;
  const { keyboard } = page;
  const hold = async (key: string) => {
    for (let count = 0; count < 4; count++) await keyboard.down(key);
    await keyboard.up(key);
  };
  const paneKeys = async () => {
    await keyboard.press('Control+b');
    for (const key of ['q', 'Shift+Q', '1']) await keyboard.press(key);
    await hold('Escape');
    await keyboard.press('Control+b');
    await keyboard.press('Control+b');
    await keyboard.down('Control');
    await hold('b');
    await keyboard.up('Control');
    await keyboard.press('Escape');
    await expect(page.locator('.keystrip')).toHaveCount(0);
  };
  await garden.box.click();
  await keyboard.type('ab');
  await paneKeys();
  await keyboard.type('X');
  await expect(garden.box).toHaveValue('abX');

  await openFile(garden, 'src', 'frost', 'warning.ts');
  await editor(garden).click();
  await keyboard.press('Meta+ArrowDown');
  await keyboard.type('// ab');
  await paneKeys();
  await keyboard.type('X');
  await expect(editor(garden)).toContainText('// abX');
  const lines = await editor(garden).locator('.cm-line').count();

  // What a held key opens does not get the rest of it.
  await keyboard.press('Control+b');
  await keyboard.press('t');
  await expect(screen(garden)).toContainText('garden %');
  await keyboard.press('Control+b');
  await hold('c');
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('abX');
  await keyboard.press('Meta+k');
  await keyboard.type('warning.ts');
  await expect(page.getByRole('option').first()).toContainText('warning.ts');
  await hold('Enter');
  await expect(editor(garden)).toBeFocused();
  await expect(editor(garden).locator('.cm-line')).toHaveCount(lines);
  // Held where it is typed, it does go on.
  await hold('t');
  await expect(editor(garden)).toContainText('// abXtttt');
});

test('who types in a tab goes on typing after the palette and the pane keys', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A chat beside it');
  await garden.paneKey('t');
  await expect(screen(garden)).toContainText('garden %');
  await garden.palette('dark mode');
  await page.keyboard.type('one\n');
  await expect(screen(garden)).toContainText('You typed: one');
  await garden.paneKey('Shift+ArrowRight');
  await page.keyboard.type('two\n');
  await expect(screen(garden)).toContainText('You typed: two');
  await garden.paneKey('ArrowLeft');
  await page.keyboard.type('A message');
  await expect(garden.box).toHaveValue('A message');
  // Who was on a tab stays on a tab.
  await garden.box.press('F6');
  await page.keyboard.press('Shift+F6');
  await garden.palette('light mode');
  await expect(page.getByRole('tab', { selected: true }).and(page.locator(':focus'))).toHaveCount(1);
});

test('after a new start of the engine a terminal says that it stopped, and offers a new one', async ({ garden }) => {
  await garden.paneKey('t');
  await expect(screen(garden)).toContainText('garden %');
  process.kill(garden.enginePid, 'SIGKILL');
  await expect(garden.view.getByRole('status')).toContainText('This terminal stopped together with Puffin.', { timeout: 15_000 });
  await garden.view.getByRole('button', { name: 'New terminal here' }).click();
  await expect(screen(garden)).toContainText('garden %');
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  test.setTimeout(90_000);
  const { page } = garden;
  await openFile(garden, 'src', 'frost', 'warning.ts');
  await garden.paneKey('|');
  await garden.paneKey('t');
  await expect(screen(garden)).toContainText('garden %');
  for (const look of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(look);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      for (const name of ['Files', 'Search'] as const) {
        if ((await category(page, name).getAttribute('aria-expanded')) !== 'true') await category(page, name).click();
        if (name === 'Search') await page.getByRole('textbox', { name: 'Search in files' }).fill('today');
        await expect(page.locator('#side .item').first()).toBeVisible();
        await garden.settled();
        expect.soft((await weakText(page)).weak, `${name}, ${look}, ${width}`).toEqual([]);
        expect.soft(await page.evaluate(() => [...document.querySelectorAll('#side > *, .filebar, .fileview, .termview')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className)), `${name}, ${look}, ${width}`).toEqual([]);
      }
    }
  }
  for (let step = 0; step < 8; step++) await garden.palette('zoom in').catch(() => {});
  await page.keyboard.press('Escape');
  await garden.settled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
