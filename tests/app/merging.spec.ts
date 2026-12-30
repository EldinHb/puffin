import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { openAll, row, turnOn, watch } from './pull-lists.ts';

// Merging one of the user's own after an approval, and merging by itself. GitHub is played here.

const MORE = 'Merge by itself when it is ready';
const question = ({ view }: Puffin) => view.getByRole('region', { name: 'Approval' });
const file = (garden: Puffin, name: string, text = '') => writeFileSync(join(garden.home, name), text);
async function picture(garden: Puffin, name: string) {
  await garden.settled();
  await garden.page.screenshot({ path: `.test-work/pictures/merge-${name}.png` });
}

test('merging by itself is asked once, says who does it, and can be turned off', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await garden.openPull('A colour for each bed');
  const more = view.getByRole('button', { name: MORE });
  await more.press('Enter');
  const ask = question(garden);
  await expect(ask).toContainText('Let GitHub merge 37 by itself?');
  await expect(ask).toContainText('GitHub then merges it into main as sam');
  await expect(ask).toContainText('It goes into main, as one commit');
  await expect(ask).toContainText('Not tried on the real GitHub yet');
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await picture(garden, 'auto-ask');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Merge 37 by itself' }).click();
  await expect(view).toContainText('Merges by itself when it is ready');
  await expect(view).toContainText('GitHub does it, turned on by sam, also while Puffin is closed. Into main, as one commit.');
  const off = view.getByRole('button', { name: 'Turn off merging pull request 37 by itself' });
  await expect(off).toBeFocused();
  await picture(garden, 'auto-on');
  await openAll(garden);
  await expect(row(garden, 'A colour for each bed')).toContainText('Merges by itself');
  await garden.openPull('A colour for each bed');
  await off.press('Enter');
  await expect(more).toBeFocused();
});

test('turned on at GitHub by somebody else it says who, and where it cannot be it says why', async ({ garden }) => {
  const { view } = garden;
  file(garden, 'github-auto-merge');
  await openAll(garden);
  await garden.openPull('A colour for each bed');
  await expect(view).toContainText('GitHub does it, turned on by kim');
  await garden.openPull('Shorter names in the log');
  await expect(view).toContainText('It cannot merge by itself. The repository does not allow you to merge it.');
  await expect(view.getByRole('button', { name: MORE })).toHaveCount(0);
});

test('where Puffin does it, it says so, and that a pause holds it', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  await view.getByRole('button', { name: MORE }).click();
  const ask = question(garden);
  await expect(ask).toContainText('Let Puffin merge 43 by itself?');
  await expect(ask).toContainText('It needs Puffin to run.');
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Merge 43 by itself' }).click();
  await expect(view).toContainText('Puffin does it, while it runs. Into main, as one commit.');
  await garden.palette('Pause pull requests');
  await expect(view).toContainText('Pull requests are paused, so it waits.');
});

test('a question that changed meanwhile is asked anew, and what GitHub does not allow stands there', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await garden.openPull('Sort the plants by thirst');
  const ask = question(garden);
  await expect(ask).toContainText('Merge pull request 36 into main?');
  await expect(view).toContainText('It cannot merge by itself. Nothing is in the way, so you can merge it now.');
  file(garden, 'github-moved', JSON.stringify({ base: 'release' }));
  await expect(ask).toContainText('Merge pull request 36 into release?');
  file(garden, 'github-protected');
  await expect(view).toContainText('Pull request 36 cannot be merged yet');
  await expect(view).toContainText('The rules of the repository do not allow it yet.');
  await expect(ask).toHaveCount(0);
});

test('beside an answer that waits, merging comes first, in the chat, the Inbox and the pull request', async ({ garden }) => {
  const { page, view } = garden;
  file(garden, 'github-approved-words');
  await openAll(garden);
  await turnOn(garden);
  const title = 'Open the roof when it is warm';
  await expect(row(garden, title)).toContainText('Approved, you can merge it', { timeout: 30_000 });
  await row(garden, title).click();

  const first = view.getByRole('region', { name: 'Before you merge pull request 52' });
  const anyway = first.getByRole('button', { name: 'Merge anyway' });
  await expect(first).toContainText('noor approved it. GitHub allows it. But:');
  await expect(first).toContainText('Merging does not send it. Once it is merged, the card of the agent ends, and nothing of it is sent.');
  await expect(anyway).toHaveClass('filled');
  // The card of the agent steps back, and has no merge of its own here.
  await expect(view).toContainText('Answering is up to you.');
  await expect(view.getByRole('button', { name: 'Answer 1 comment' })).toHaveClass('tonal');
  await expect(view.getByRole('button', { name: 'Merge anyway' })).toHaveCount(1);
  await picture(garden, 'tab');

  await garden.asked(first);
  await anyway.click();
  await page.keyboard.press('Escape');
  await expect(anyway).toBeFocused();

  await view.getByRole('button', { name: 'Open its chat' }).click();
  await expect(anyway).toBeVisible();
  await expect(view.getByRole('button', { name: 'Answer 1 comment' })).toHaveClass('tonal');
  await picture(garden, 'chat');

  await garden.palette('inbox');
  const inRow = garden.waiting.locator('.inrow').filter({ hasText: 'Pull request 52' });
  // The row says what matters most, and still which pull request.
  await expect(inRow.locator('b')).toHaveText('Approved, you can merge it');
  await inRow.click();
  await expect(anyway).toBeVisible();
  for (const theme of ['light mode', 'dark mode']) {
    await garden.palette(theme);
    for (const width of [1440, 620]) {
      await garden.size(width, 900);
      await garden.settled();
      expect((await weakText(page)).weak).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await picture(garden, `inbox-${theme.split(' ')[0]!}-${width}`);
    }
  }
  await garden.size(1440, 900);
  await garden.asked();
  await anyway.press('Enter');
  const ask = question(garden);
  await expect(ask).toContainText('The answer of the agent waits for your yes. Merge into main anyway?');
  await expect(ask).toContainText('nothing of it is sent');
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await picture(garden, 'ask');
  // In the Inbox Escape goes back to the list, so Cancel takes it back.
  await garden.asked(ask);
  await page.keyboard.press('Enter');
  await expect(anyway).toBeFocused();
  await garden.asked(first);
  await anyway.click();
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Merge 52 into main anyway' }).click();
  await expect(inRow).toHaveCount(0);
});

test('once the answer is out, the chat offers the merge above the reply box, in short', async ({ garden }) => {
  const { view } = garden;
  file(garden, 'github-approved-words');
  await watch(garden, 'Open the roof when it is warm');
  const now = view.getByRole('button', { name: 'Merge it now' });
  await expect(view).toContainText('Pull request 52 can be merged, approved by noor.', { timeout: 30_000 });
  await picture(garden, 'line');
  await garden.settled();
  await now.click();
  const ask = question(garden);
  await expect(ask).toContainText('Merge pull request 52 into main?');
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(now).toBeFocused();
});
