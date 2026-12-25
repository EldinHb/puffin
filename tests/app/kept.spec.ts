import type { Page } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

const page = ({ view }: Puffin) => view.locator('.kept');
const rows = (puffin: Puffin) => page(puffin).getByRole('listitem');
const lowRoom = (window: Page) => window.locator('.connection').filter({ hasText: 'Your disk is nearly full' });

test('what is kept is one list, that shows it in the Finder and deletes it after a question', async ({ garden }) => {
  await garden.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('show-in-finder');
    ipcMain.handle('show-in-finder', (_, place: string) => void ((globalThis as { shown?: string }).shown = place));
  });
  await garden.palette('Kept files');
  await expect(page(garden)).toContainText('stays here for 14 days that you use Puffin. Your disk has 80 GB free.');
  await expect(rows(garden)).toHaveCount(5);
  await expect(rows(garden).nth(0)).toContainText(/Files that an Accept replaced\/tmp\/puffin-fake\/gardensrc\/frost\/old-day\.ts and src\/frost\/warning\.tsKept on \d+ \w+( \d{4})?, for 14 more days that you use Puffin\. 25 kB\./);
  await expect(rows(garden).nth(1)).toContainText('The copy of “Water the tomatoes”, which you removed');
  await expect(rows(garden).nth(1)).toContainText('48 MB, without node_modules/.');
  await expect(rows(garden).nth(2)).toContainText('What you changed in the copy of “Plan the beds”, before it went back');
  await expect(rows(garden).nth(2)).toContainText('src/beds.ts');
  await expect(rows(garden).nth(3)).toContainText('The copy of “Sort the seeds”, which lay still');
  await expect(rows(garden).nth(4)).toContainText('Commits that are on no branch any more');
  await expect(rows(garden).nth(4)).toContainText('Commit “Sort the beds”. To get it back: git branch a-name 7d1e5ed07d');
  await rows(garden).nth(1).getByRole('button', { name: 'Show in Finder' }).click();
  await expect.poll(() => garden.app.evaluate(() => (globalThis as { shown?: string }).shown)).toBe('/tmp/puffin-fake/kept/two/was');

  // It asks first, and the first Enter loses nothing.
  const dialog = garden.page.getByRole('dialog', { name: 'Delete this for good?' });
  await rows(garden).nth(1).getByRole('button', { name: 'Delete' }).focus();
  await garden.page.keyboard.press('Enter');
  await expect(dialog).toContainText('The copy of “Water the tomatoes”, which you removed. You cannot get it back. At most 48 MB comes free.');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await garden.page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(rows(garden)).toHaveCount(5);
  await expect(rows(garden).nth(1).getByRole('button', { name: 'Delete' })).toBeFocused();
  await garden.page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(rows(garden)).toHaveCount(4);
  await expect(page(garden)).not.toContainText('Water the tomatoes');
  await expect(page(garden)).toBeFocused();
  for (const left of [3, 2, 1, 0]) {
    await rows(garden).first().getByRole('button', { name: 'Delete' }).click();
    await dialog.getByRole('button', { name: 'Delete' }).click();
    await expect(rows(garden)).toHaveCount(left);
  }
  await expect(page(garden)).toContainText('Nothing is kept now.');
});

test('a disk that is nearly full is said once, with the way to what is kept', async ({ garden }) => {
  const window = garden.page;
  await garden.say('A job with low room');
  await garden.ask('deleteKept', { ids: ['none'] }); // It looks at the disk once a minute, and after this.
  await expect(lowRoom(window)).toContainText('900 MB free. Puffin keeps 1.9 GB for you.');
  await lowRoom(window).getByRole('button', { name: 'Look at it' }).click();
  await expect(page(garden)).toBeVisible();
  await expect(lowRoom(window)).toHaveCount(0);

  // Also not after a restart, as long as it is the same time.
  await garden.app.close();
  await garden.open();
  await expect(page(garden)).toContainText('Your disk has 900 MB free');
  await expect(lowRoom(garden.page)).toHaveCount(0);

  // With room again and then too little again, it is something new.
  await rows(garden).last().getByRole('button', { name: 'Delete' }).click();
  await garden.page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page(garden)).toContainText('Your disk has 80 GB free');
  await expect.poll(() => garden.page.evaluate(() => localStorage.getItem('knows-low-room'))).toBe('false');
});

test('a full disk that is found out before Accept looks does not leave the title at ready', async ({ garden }) => {
  const { view, page: window } = garden;
  await garden.say('A job with no room');
  const result = view.getByRole('region', { name: 'Result' });
  await result.getByRole('button', { name: 'Accept into main' }).click();
  await expect(result.getByRole('alert')).toContainText('The disk is full. Make some room, then try again.');
  await expect(result.getByRole('heading', { level: 3 })).toHaveText('Cannot be accepted yet');
  await expect(window.getByRole('region', { name: 'Needs you' })).toContainText('Cannot be accepted yet');
  await expect(window.locator('.chatrow .item')).toHaveAccessibleDescription('Cannot be accepted yet');
  await expect(window.getByRole('tab', { selected: true })).toHaveAccessibleDescription('Cannot be accepted yet');
  await garden.app.close();
  await garden.open();
  await expect(garden.view.getByRole('region', { name: 'Result' }).getByRole('heading', { level: 3 })).toHaveText('Cannot be accepted yet');
  await garden.view.getByRole('button', { name: 'Accept into main' }).click();
  await expect(garden.view.getByText('Accepted into main on this computer.')).toBeVisible();
});

test('files that you changed by hand and that a way back replaced are named, until the chat goes on', async ({ garden }) => {
  await garden.size(1100, 700);
  await garden.say('A job that I change by hand');
  const { view } = garden;
  const said = view.locator('.saved');
  await view.getByRole('button', { name: 'Throw away' }).click();
  await view.getByRole('button', { name: 'Bring back' }).click();
  await expect(said).toContainText('You changed src/frost/warning.ts in the copy of this chat. It went back to the version of the agent, but Puffin keeps it here, for 14 days that you use it:');
  await expect(said).toContainText('/tmp/puffin-fake/kept/now/was/src/frost/warning.ts');
  await expect(said.getByRole('button', { name: 'Copy path' })).toBeInViewport({ ratio: 1 });

  await garden.app.close();
  await garden.open();
  await expect(garden.view.locator('.saved')).toHaveCount(1);
  await garden.say('More of it');
  await expect(garden.view.locator('.saved')).toHaveCount(0);

  await garden.view.getByRole('button', { name: 'Rewind to before this message' }).last().click();
  await garden.view.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(garden.view.locator('.saved')).toHaveCount(1);
  await expect(garden.view.locator('.saved').getByRole('button', { name: 'Copy path' })).toBeInViewport({ ratio: 1 });
});

test('the list can be read: light, dark and Ledger, both sizes, in a narrow pane and at 200%', async ({ garden }) => {
  await garden.palette('Kept files');
  await expect(rows(garden)).toHaveCount(5);
  const look = async (where: string) => {
    await garden.settled();
    await garden.page.waitForTimeout(300); // Colours glide.
    expect.soft((await weakText(garden.page)).weak, where).toEqual([]);
    const tooWide = await page(garden).evaluate((one) => [one, ...one.querySelectorAll('*')].filter((part) => part.getBoundingClientRect().right > one.closest('.scroll')!.getBoundingClientRect().right + 1).length);
    expect.soft(tooWide, where).toBe(0);
  };
  await look('light');
  await garden.size(1100, 700);
  await garden.palette('dark mode');
  await look('dark, 1100');
  await garden.paneKey('|');
  await garden.palette('Kept files');
  await look('narrow');
  await garden.palette('actual size');
  for (let at = 0; at < 12; at++) await garden.palette('zoom in');
  await look('at 200%');
});
