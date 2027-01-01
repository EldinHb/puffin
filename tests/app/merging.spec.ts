import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { openAll, row, turnOn, watch } from './pull-lists.ts';

// Merging one of the user's own after an approval, and merging by itself. GitHub is played here.

const MORE = /Turn on auto merge for pull request/;
const question = ({ view }: Puffin) => view.getByRole('region', { name: 'Approval' });
const file = (garden: Puffin, name: string, text = '') => writeFileSync(join(garden.home, name), text);
async function picture(garden: Puffin, name: string) {
  await garden.settled();
  await garden.page.screenshot({ path: `.test-work/pictures/merge-${name}.png` });
}

test('auto merge is asked once, says who does it, and can be turned off', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await garden.openPull('A colour for each bed');
  const more = view.getByRole('button', { name: MORE });
  await more.press('Enter');
  const ask = question(garden);
  await expect(ask).toContainText('Turn on auto merge for pull request 37?');
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expect(ask).toContainText('Puffin merges it into main as sam, once it is approved and all checks passed.');
  // Only Puffin keeps to the ticks, so it is chosen first. GitHub goes by the rules of the repository.
  await ask.getByRole('checkbox', { name: 'An approval' }).uncheck();
  await ask.getByRole('checkbox', { name: 'All checks' }).uncheck();
  await expect(ask).toContainText('Tick at least one.');
  await expect(ask.getByRole('button', { name: 'Turn on auto merge for 37' })).toHaveAttribute('aria-disabled', 'true');
  await ask.getByRole('radio', { name: 'GitHub' }).check();
  await expect(ask).toContainText('GitHub merges it into main as sam, once the rules of the repository allow it.');
  await expect(ask).toContainText('It goes in as one commit');
  await expect(ask).toContainText('Not tried on the real GitHub yet');
  await picture(garden, 'auto-ask');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await garden.asked(ask);
  await ask.getByRole('radio', { name: 'GitHub' }).check();
  await ask.getByRole('button', { name: 'Turn on auto merge for 37' }).click();
  await expect(view).toContainText('Auto merge is on');
  await expect(view).toContainText('GitHub merges it once the rules of the repository allow it, also while Puffin is closed. As one commit.');
  const off = view.getByRole('button', { name: 'Turn off auto merge for pull request 37' });
  await expect(off).toBeFocused();
  await picture(garden, 'auto-on');
  await openAll(garden);
  await expect(row(garden, 'A colour for each bed')).toContainText('Auto merge is on');
  await garden.openPull('A colour for each bed');
  await off.press('Enter');
  await expect(more).toBeFocused();
});

test('turned on at GitHub by somebody else it says who, and where it cannot be it says why', async ({ garden }) => {
  const { view } = garden;
  file(garden, 'github-auto-merge');
  await openAll(garden);
  await garden.openPull('A colour for each bed');
  await expect(view).toContainText('kim turned it on.');
  await garden.openPull('Shorter names in the log');
  await expect(view).toContainText('Your account cannot merge into main');
  await expect(view.getByRole('button', { name: MORE })).toHaveCount(0);
});

test('where Puffin does it, it says so, and that a pause holds it', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await turnOn(garden);
  await garden.openPull('Faster plant names');
  await view.getByRole('button', { name: MORE }).click();
  const ask = question(garden);
  await expect(ask).toContainText('Turn on auto merge for pull request 43?');
  await expect(ask).toContainText('Puffin merges it, while it runs on this computer.');
  await garden.asked(ask);
  await ask.getByRole('button', { name: /(Turn on auto merge for|Merge) 43/ }).click();
  await expect(view).toContainText('Puffin merges it once it is approved and all checks passed, while it runs. As one commit.');
  await garden.palette('Pause pull requests');
  await expect(view).toContainText('Pull requests are paused, so it waits.');
});

test('a question that changed meanwhile is asked anew, and what GitHub does not allow stands there', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await garden.openPull('Sort the plants by thirst');
  const ask = question(garden);
  await expect(view).toContainText('Can go into main');
  await view.getByRole('button', { name: 'Merge pull request 36', exact: true }).click();
  await expect(ask).toContainText('Merge pull request 36 into main?');
  await expect(ask).toContainText('The branch stays.');
  file(garden, 'github-moved', JSON.stringify({ base: 'release' }));
  await expect(ask).toContainText('Merge pull request 36 into release?');
  file(garden, 'github-protected');
  await expect(view).toContainText('Another rule of the repository holds it up. GitHub says which one');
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

  const first = view.getByRole('region', { name: 'Merging pull request 52' });
  const anyway = view.getByRole('button', { name: 'Merge pull request 52 anyway' });
  await expect(first).toContainText('Approved by noor');
  await expect(first).toContainText('An answer of the agent waits for your yes');
  // The card of the agent steps back, and has no merge of its own here.
  await expect(view).toContainText('Answering is up to you.');
  await expect(view.getByRole('button', { name: 'Answer 1 comment' })).toHaveClass('tonal');
  await expect(anyway).toHaveCount(1);
  await picture(garden, 'tab');

  await garden.asked(first);
  await anyway.click();
  await page.keyboard.press('Escape');
  await expect(anyway).toBeFocused();

  await view.getByRole('button', { name: 'Open its chat' }).click();
  await expect(view).toContainText('Pull request 52: the agent waits for you');
  await expect(anyway).toHaveCount(1);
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

test('the card in the chat goes from ready to merged to a branch that is gone, and says that the work is done', async ({ garden }) => {
  const { page, view } = garden;
  file(garden, 'github-approved-words');
  await watch(garden, 'Open the roof when it is warm');
  await expect(view).toContainText('Pushed and answered 1 comment', { timeout: 30_000 }); // Until then the agent is at it.
  // Watching it opens a chat of its own, which has the card.
  const card = view.locator('.pullcard');
  const merge = view.getByRole('button', { name: 'Merge pull request 52', exact: true });
  await expect(card).toContainText('Pull request 52: ready to merge', { timeout: 30_000 });
  await expect(card).toContainText('Approved by noor');
  await expect(card).toContainText('All 12 checks passed');
  await expect(card).toContainText('Can go into main');
  // It is as wide as the chat, and not as narrow as its shortest word.
  expect((await card.boundingBox())!.width).toBeGreaterThan(500);
  await picture(garden, 'card-ready');
  const tick = card.getByRole('checkbox', { name: 'Delete the branch after the merge' });
  await expect(tick).not.toBeChecked();
  await garden.settled();
  await merge.click();
  const ask = question(garden);
  await expect(ask).toContainText('Merge pull request 52 into main?');
  await expect(ask).toContainText('The branch stays.');
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(merge).toBeFocused();
  await garden.settled();
  await merge.click();
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Merge 52 into main as one commit' }).click();
  await expect(card).toContainText('Pull request 52 is merged', { timeout: 30_000 });
  await expect(card).toContainText('Puffin merged it into main for you.');
  await expect(card.getByRole('group', { name: 'The branch work-52' })).toContainText('work-52 is still on GitHub');
  await expect(view.getByRole('region', { name: 'The work of this chat' })).toContainText('Pull request 52 is merged');
  await picture(garden, 'card-merged');
  for (const theme of ['light mode', 'dark mode']) {
    await garden.palette(theme);
    for (const width of [1440, 620]) {
      await garden.size(width, 900);
      await garden.settled();
      expect((await weakText(page)).weak).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await picture(garden, `card-merged-${theme.split(' ')[0]!}-${width}`);
    }
  }
  await garden.size(1440, 900);
  await card.getByRole('button', { name: 'Delete it on GitHub and here' }).click();
  await expect(card).toContainText('work-52 is deleted, on GitHub and on this computer');
  await picture(garden, 'card-deleted');
});

test('each way a branch can be left after a merge stands on its card', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await garden.newChat();
  await garden.send('ended pulls');
  await expect(view).toContainText('Pull request 61 is merged', { timeout: 30_000 });
  await expect(view).toContainText('work-61 is still on this computer. It is open in your folder.');
  await expect(view).toContainText('work-62 is still on GitHub, and will be deleted. Waits while pull requests are paused.');
  await expect(view).toContainText('Puffin does not know yet whether work-63 is deleted on GitHub.');
  const again = view.getByRole('button', { name: 'Look again at pull request 63' });
  await expect(again).toHaveCount(1);
  await again.click();
  await expect(view.getByRole('alert')).toHaveCount(0);
  await expect(view).toContainText('Pull request 65 was closed without a merge');
  await garden.size(620, 900);
  await garden.settled();
  await picture(garden, 'card-ended-620');
});

/** At the width of a narrow window and of a wide one, light and dark: all text can be read, and nothing scrolls sideways. */
async function readable(garden: Puffin, name: string) {
  const { page } = garden;
  for (const theme of ['light mode', 'dark mode']) {
    await garden.palette(theme);
    for (const width of [620, 1440]) {
      await garden.size(width, 900);
      await garden.settled();
      expect((await weakText(page)).weak).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await picture(garden, `${name}-${theme.split(' ')[0]!}-${width}`);
    }
  }
}

test('merged another way with the branch deleted, the card says both, that the work is done, and the same after a reload', async ({ garden }) => {
  const { page, view } = garden;
  file(garden, 'github-approved-words');
  await watch(garden, 'Open the roof when it is warm');
  await expect(view).toContainText('Pushed and answered 1 comment', { timeout: 30_000 }); // Until then the agent is at it.
  const card = view.locator('.pullcard');
  await expect(card).toContainText('Pull request 52: ready to merge', { timeout: 30_000 });
  await card.getByRole('button', { name: /How pull request 52 goes in/ }).click();
  await page.getByRole('menuitemradio', { name: /With a merge commit/ }).or(page.getByRole('menuitem', { name: /With a merge commit/ })).click();
  const tick = card.getByRole('checkbox', { name: 'Delete the branch after the merge' });
  await tick.click(); // The engine keeps the choice, so the tick follows what it says.
  await expect(tick).toBeChecked();
  await garden.settled();
  await view.getByRole('button', { name: 'Merge pull request 52', exact: true }).click();
  const ask = question(garden);
  await expect(ask).toContainText('with a merge commit');
  await expect(ask).not.toContainText('The branch stays.');
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Merge 52 into main with a merge commit' }).click();
  const says = async () => {
    await expect(card).toContainText('Pull request 52 is merged', { timeout: 30_000 });
    await expect(card).toContainText('work-52 is deleted, on GitHub and on this computer');
    await expect(card.getByRole('button', { name: /^Delete it/ })).toHaveCount(0);
    await expect(view.getByRole('region', { name: 'The work of this chat' })).toContainText('The work of this chat is done. Pull request 52 is merged into main.');
  };
  await says();
  await page.reload();
  await says();
});

test('auto merge that waits only for green checks says so, over a reload too, and can be turned off', async ({ garden }) => {
  const { page, view } = garden;
  await openAll(garden);
  await garden.openPull('A colour for each bed');
  await view.getByRole('button', { name: MORE }).click();
  const ask = question(garden);
  await ask.getByRole('checkbox', { name: 'An approval' }).uncheck();
  await expect(ask).toContainText('Puffin merges it into main as sam, once all checks passed. Nobody has to approve it.');
  await garden.asked(ask);
  await readable(garden, 'auto-checks-ask');
  await garden.asked(ask);
  await ask.getByRole('button', { name: 'Turn on auto merge for 37' }).click();
  const says = 'Puffin merges it once all checks passed, while it runs.';
  await expect(view).toContainText(says);
  await readable(garden, 'auto-checks-on');
  await page.reload();
  await openAll(garden);
  await garden.openPull('A colour for each bed');
  await expect(view).toContainText(says);
  await view.getByRole('button', { name: 'Turn off auto merge for pull request 37' }).click();
  await expect(view).not.toContainText('Auto merge is on');
  await expect(view.getByRole('button', { name: MORE })).toBeVisible();
});

test('one that clashes says why and offers no merge', async ({ garden }) => {
  const { view } = garden;
  file(garden, 'github-merge-not', 'clash');
  await openAll(garden);
  await garden.openPull('Sort the plants by thirst');
  await expect(view).toContainText('Clashes with main');
  await expect(view.getByRole('button', { name: /^(Merge|Turn on auto merge)/ })).toHaveCount(0);
});

test('a branch that could not be deleted says why, and can be tried again', async ({ garden }) => {
  const { view } = garden;
  await openAll(garden);
  await garden.newChat();
  await garden.send('ended pulls');
  const card = view.locator('.pullcard').filter({ hasText: 'Pull request 61 is merged' });
  await expect(card).toContainText('It is open in your folder. Switch to another branch first.', { timeout: 30_000 });
  await readable(garden, 'card-not-deleted');
  file(garden, 'github-offline');
  await card.getByRole('button', { name: 'Delete it here' }).click();
  await expect(card.getByRole('alert')).toContainText('GitHub did not answer.');
  await expect(card).not.toContainText('is deleted, on GitHub and on this computer');
  rmSync(join(garden.home, 'github-offline'));
  await card.getByRole('button', { name: 'Try again' }).click();
  await expect(card).toContainText('work-61 is deleted, on GitHub and on this computer');
  await expect(card.getByRole('alert')).toHaveCount(0);
});
