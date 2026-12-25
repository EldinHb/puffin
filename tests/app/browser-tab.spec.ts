import type { Bridge } from '../../src/protocol/index.ts';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// The tab of the browser, whose pages are played. Where a real page lies in the window is in browser-view.spec.ts.

const address = (garden: Puffin) => garden.view.getByRole('textbox', { name: 'Address' });
const note = (garden: Puffin) => garden.view.locator('.webnote');
const body = (garden: Puffin) => garden.view.locator('.webbody');
const button = (garden: Puffin, name: string) => garden.view.getByRole('button', { name, exact: true });

/** How many there are in the app, with a tab or without. */
const count = ({ page }: Puffin) =>
  page.evaluate(async () => {
    const reply = await (window as unknown as { puffin: Bridge }).puffin.browse('pages', {});
    return reply.ok ? reply.value.pages.length : -1;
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

  await garden.palette('plugins');
  await garden.view.getByRole('switch', { name: 'Browser' }).click();
  await expect(garden.tab('garden at localhost:3000')).toHaveCount(0);
  await expect.poll(() => count(garden)).toBe(0);
});
