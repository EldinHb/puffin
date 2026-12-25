import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Plugins from a folder and from an address. The addresses are played, the folders are real.

const side = (garden: Puffin) => garden.page.locator('#side');
const group = (garden: Puffin, name: string) => side(garden).getByRole('region', { name, exact: true });
const rights = (garden: Puffin) => garden.page.getByRole('dialog', { name: /^(Add|Update) / });

async function look(garden: Puffin, address: string) {
  await garden.palette('add a plugin');
  await garden.view.getByRole('textbox', { name: 'Address of the plugin' }).fill(address);
  await garden.page.keyboard.press('Enter');
}

async function add(garden: Puffin, address: string) {
  await look(garden, address);
  await rights(garden).getByRole('button', { name: 'Add' }).click();
  await expect(rights(garden)).toHaveCount(0);
}

const canBeRead = async (garden: Puffin) => {
  for (const theme of ['light mode', 'dark mode']) {
    await garden.palette(theme);
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, theme).toEqual([]);
  }
};

test('a plugin is looked at, agreed to, updated, set back, removed and brought back', async ({ garden }) => {
  const { page, view } = garden;
  await look(garden, 'https://example.com/app-size');
  const asks = rights(garden);
  await expect(asks).toHaveAccessibleName('Add “App size”?');
  await expect(asks).toContainText('From https://example.com/app-size');
  await expect(asks).toContainText('Read these files in the project you use it in: dist/stats.json');
  await expect(asks).toContainText('A tab “App size”');
  await expect(asks.getByRole('button', { name: 'Not now' })).toBeFocused();
  // No is no: nothing is there, and it can be asked again.
  await page.keyboard.press('Escape');
  await expect(asks).toHaveCount(0);
  await view.getByRole('button', { name: 'See what it wants' }).click();
  await asks.getByRole('button', { name: 'Add' }).click();
  await expect(garden.tab('App size')).toBeVisible();
  await expect(garden.tab('Add a plugin')).toHaveCount(0);
  await garden.palette('plugins');
  await expect(group(garden, 'Added').locator('.item')).toHaveText(['App size']);
  await canBeRead(garden);

  // The same rights: one click. More of them: the window, with what is new.
  await view.getByRole('button', { name: 'Look for updates' }).click();
  await expect(view).toContainText('App size 1.1 is there. You have 1.0.');
  await view.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(view.getByRole('listitem').filter({ hasText: 'In use' })).toContainText('1.1');
  await view.getByRole('button', { name: 'Look for updates' }).click();
  await expect(asks).toHaveAccessibleName('Update “App size” to version 2.0?');
  await expect(asks.locator('.marked')).toContainText('files of your project to api.example.com');
  await expect(asks).toContainText('Run these commands in the copy of a chat, in a sandbox and without network: npm run size');
  await expect(asks.getByRole('listitem').filter({ hasText: /^dist\/stats\.json/ }).locator('mark')).toHaveCount(0);
  await expect(asks.getByRole('listitem').filter({ hasText: /^api\.example\.com/ }).locator('mark')).toHaveCount(1);
  await garden.settled();
  expect.soft((await weakText(page)).weak).toEqual([]);
  await asks.getByRole('button', { name: 'Update' }).click();
  await expect(view.getByRole('listitem').filter({ hasText: 'In use' })).toContainText('2.0');
  await view.getByRole('button', { name: 'Use version 1.0' }).click();
  await expect(view.getByRole('listitem').filter({ hasText: 'In use' })).toContainText('1.0');

  await view.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(view).toContainText('Puffin keeps it, with its data, for');
  await expect(group(garden, 'Removed').locator('.item')).toContainText('App size');
  await view.getByRole('button', { name: 'Bring it back' }).click();
  await expect(view.getByRole('switch', { name: 'App size' })).toBeVisible();
  await view.getByRole('button', { name: 'Remove', exact: true }).click();
  await view.getByRole('button', { name: 'Remove for good' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(garden.tab('App size')).toHaveCount(0);
  await expect(group(garden, 'Removed')).toHaveCount(0);
});

test('what cannot be added says why and where, and what goes wrong gives a way on', async ({ garden }) => {
  await look(garden, 'https://example.com/broken');
  await expect(garden.view).toContainText('cannot be added.');
  await expect(garden.view.getByRole('list', { name: 'What Puffin found' })).toContainText('plugin.json: theme');
  await expect(garden.view.getByRole('button', { name: 'See what it wants' })).toHaveCount(0);
  await canBeRead(garden);
  await look(garden, 'https://example.com/private');
  await expect(garden.view.getByRole('alert')).toContainText('git is not signed in there. Try git ls-remote');
  await look(garden, 'https://example.com/slow');
  await expect(garden.view.getByRole('status')).toContainText('Looking at the plugin…');
  await expect(rights(garden)).toHaveAccessibleName('Add “Moss”?');
});

test('a theme from a folder is chosen in Appearance, and gone when it is off; the window with rights keeps its own look', async ({ garden }) => {
  const { page } = garden;
  const folder = mkdtempSync(join(tmpdir(), 'puffin-loud-'));
  writeFileSync(
    join(folder, 'plugin.json'),
    JSON.stringify({ id: 'loud', name: 'Loud', description: 'To see that a theme reaches all, and not more.', version: '1.0', api: 1, theme: { seed: '#c2486b', sizes: { 'r-pane': 3 } } }),
  );
  await add(garden, folder);
  rmSync(folder, { recursive: true }); // Puffin has its own copy.
  const token = (name: string) => page.evaluate((one) => document.documentElement.style.getPropertyValue(one), name);
  const round = await token('--r-pane');
  await garden.view.getByRole('button', { name: 'Choose it in Appearance' }).click();
  await page.locator('.theme').filter({ hasText: 'Loud' }).click();
  await expect.poll(() => token('--r-pane')).toBe('3px');

  await look(garden, 'https://example.com/app-size');
  const styleOf = () => rights(garden).evaluate((one) => [one, ...one.querySelectorAll('h3, button, code')].map((each) => (({ color, backgroundColor, borderRadius, fontFamily }) => [color, backgroundColor, borderRadius, fontFamily])(getComputedStyle(each))));
  const loud = await styleOf();
  await page.keyboard.press('Escape');

  await garden.turnPlugin('Loud');
  await expect.poll(() => token('--r-pane')).toBe(round);
  await look(garden, 'https://example.com/app-size');
  await expect(rights(garden)).toBeVisible();
  expect(await styleOf()).toEqual(loud);
  await page.keyboard.press('Escape');

  // The choice is kept for when it is on again, also over a restart.
  await garden.turnPlugin('Loud');
  await expect.poll(() => token('--r-pane')).toBe('3px');
  await page.reload();
  await expect.poll(() => token('--r-pane')).toBe('3px');
  // And there is always a way out, from the menu of the system.
  await garden.app.evaluate(({ Menu }) => (Menu.getApplicationMenu()!.getMenuItemById('theme-standard')!.click as () => void)());
  await expect.poll(() => token('--r-pane')).toBe(round);
});
