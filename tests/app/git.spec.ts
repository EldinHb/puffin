import type { Page } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// The user's own changes. Git is played here; tests/real/tools.spec.ts has the window with the real one.

const category = (page: Page, name: string) => page.locator('#rail').getByRole('button', { name, exact: true });
const side = (garden: Puffin) => garden.page.locator('#side');
const box = (garden: Puffin) => garden.page.getByRole('textbox', { name: 'What did you change?' });
const button = (garden: Puffin, name: string | RegExp) => side(garden).getByRole('button', { name, exact: typeof name === 'string' });
const tick = (garden: Puffin, path: string) => side(garden).getByRole('checkbox', { name: `In the next commit: ${path}` });
const file = (garden: Puffin, name: string) => side(garden).locator('.gitfile .item').filter({ hasText: name });

async function openGit(garden: Puffin) {
  await category(garden.page, 'Git').click();
  await expect(file(garden, 'README.md')).toBeVisible();
}

test('ticks say what goes in the next commit, and a commit takes exactly that', async ({ garden }) => {
  const { page } = garden;
  await openGit(garden);
  await expect(tick(garden, 'README.md')).toBeChecked();
  await expect(tick(garden, 'src/plants.ts')).toHaveJSProperty('indeterminate', true);
  await expect(tick(garden, 'notes.txt')).not.toBeChecked();
  await tick(garden, 'src/plants.ts').click();
  await expect(tick(garden, 'src/plants.ts')).toBeChecked();
  // The space bar does it on the row too.
  await file(garden, 'src/plants.ts'.split('/')[1]!).press(' ');
  await expect(tick(garden, 'src/plants.ts')).not.toBeChecked();
  await expect(button(garden, 'Commit 1 file')).toBeVisible();

  // Without words the box gets the focus, and the words stay after a look elsewhere and a restart.
  await button(garden, 'Commit 1 file').click();
  await expect(box(garden)).toBeFocused();
  await page.keyboard.type('Say what the garden is');
  await category(page, 'Files').click();
  await page.reload();
  await category(page, 'Git').click();
  await expect(box(garden)).toHaveValue('Say what the garden is');
  await box(garden).press('Enter');
  await expect(side(garden).locator('.log')).toContainText('Say what the garden is');
  await expect(file(garden, 'README.md')).toHaveCount(0);
  await expect(box(garden)).toHaveValue('');

  // With no tick it is all of them, and the button says so.
  await box(garden).fill('The rest');
  await button(garden, 'Commit all 3 files').click();
  await expect(side(garden)).toContainText('Nothing to commit.');
});

test('what a hook says is shown as it is, and the words are not lost', async ({ garden }) => {
  await openGit(garden);
  await box(garden).fill('With a hook');
  await box(garden).press('Enter');
  const said = side(garden).getByRole('alert');
  await expect(said).toContainText('Your pre-commit hook said no:');
  await expect(said.locator('pre')).toHaveText('src/frost/warning.ts:2 Missing semicolon.');
  await expect(box(garden)).toHaveValue('With a hook');
  await said.getByRole('button', { name: 'Close' }).click();
  await expect(said).toHaveCount(0);
});

test('what you wrote for a commit and for an Accept both stay over a restart', async ({ garden }) => {
  await garden.say('A job for the frost warning');
  await garden.view.getByRole('button', { name: /^Commit message/ }).click();
  await garden.view.getByRole('textbox', { name: 'Commit message' }).fill('For Accept');
  await openGit(garden);
  await box(garden).fill('For my own');
  await garden.page.reload();
  await expect(box(garden)).toHaveValue('For my own');
  await expect(garden.view.getByRole('button', { name: /^Commit message/ })).toContainText('For Accept');
});

test('discarding can be taken back, and a version that was saved meanwhile is told until it was seen', async ({ garden }) => {
  const { page } = garden;
  await openGit(garden);
  await file(garden, 'warning.ts').press('Delete');
  await expect(file(garden, 'warning.ts')).toHaveCount(0);
  await expect(page.locator('.snack')).toContainText('The changes in warning.ts are gone.');
  await page.locator('.snack').getByRole('button', { name: 'Undo' }).click();
  await expect(file(garden, 'warning.ts')).toBeVisible();

  await button(garden, 'More for notes.txt').click();
  await page.getByRole('menuitem', { name: 'Discard the changes' }).click();
  await expect(side(garden).locator('.saved')).toContainText('notes.txt was saved while its changes were replaced.');
  await side(garden).locator('.gitask').getByRole('button', { name: 'Close' }).click();
  await expect(side(garden).locator('.saved')).toHaveCount(0);
});

test('a push says first what goes where, and sends only after a yes; new commits there are pulled first', async ({ garden }) => {
  const { page } = garden;
  await openGit(garden);
  await button(garden, 'Push 1 commit').click();
  const question = page.getByRole('dialog', { name: 'Push 1 commit to main?' });
  await expect(question).toContainText('git@example.com:garden/greenhouse.git');
  await expect(question).toContainText('Warn for frost at night');
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(button(garden, 'Push 1 commit')).toBeFocused();

  await button(garden, 'Push 1 commit').click();
  await question.getByRole('button', { name: 'Push', exact: true }).click();
  const said = side(garden).getByRole('alert');
  await expect(said).toContainText('has commits that you do not have. Nothing was pushed. Pull first.');
  await said.getByRole('button', { name: 'Pull' }).click();
  await expect(said).toContainText('Choose merge or rebase.');
  await said.getByRole('button', { name: 'Rebase' }).click();
  await expect(said).toHaveCount(0);
  await button(garden, 'Push 1 commit').click();
  await question.getByRole('button', { name: 'Push', exact: true }).click();
  await expect(page.locator('.snack')).toContainText('Pushed to main.');
  await expect(side(garden).getByRole('region', { name: 'Commits', exact: true })).toHaveCount(0);

  // The question is of what was there then.
  await box(garden).fill('One more');
  await box(garden).press('Enter');
  await button(garden, 'Push 1 commit').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await garden.ask('callPlugin', { pluginId: 'git', name: 'fetch', params: { repositoryId: await garden.repository() } });
  await page.getByRole('dialog').getByRole('button', { name: 'Push', exact: true }).click();
  await expect(said).toContainText('Something changed since you looked.');
  await said.getByRole('button', { name: 'Look again' }).click();
  await expect(page.getByRole('dialog')).toContainText('One more');
});

test('looking for new commits, and pulling them', async ({ garden }) => {
  await openGit(garden);
  await button(garden, 'Look for new commits').click();
  await expect(button(garden, 'Pull 2 commits')).toBeVisible();
  await garden.palette('pull');
  await expect(side(garden).getByRole('alert').getByRole('button', { name: 'Merge' })).toBeVisible();
  await side(garden).getByRole('button', { name: 'Not now' }).click();
  await expect(side(garden).getByRole('alert')).toHaveCount(0);
});

test('what you do while something else goes on waits its turn, and is not lost', async ({ garden }) => {
  await openGit(garden);
  await button(garden, 'Look for new commits').click();
  await file(garden, 'warning.ts').press('Delete');
  await file(garden, 'README.md').press('Delete');
  await expect(file(garden, 'warning.ts')).toHaveCount(0);
  await expect(file(garden, 'README.md')).toHaveCount(0);
  await expect(button(garden, 'Pull 2 commits')).toBeVisible();
});

test('what git left clashing, and what a crash cut off, say what they are and how to go on', async ({ garden }) => {
  await openGit(garden);
  const say = async (message: string) => {
    await box(garden).fill(message);
    await box(garden).press('Enter');
  };
  const said = side(garden).locator('.gitask');
  await say('Was cut off');
  await expect(said).toContainText('Puffin stopped while it discarded your changes in src/a.ts, src/b.ts, src/c.ts and 1 more file, and finished that later.');
  await said.getByRole('button', { name: 'Bring them back' }).press('Enter');
  await expect(said).toHaveCount(0);
  await expect(file(garden, 'a.ts')).toBeVisible();

  await tick(garden, 'src/a.ts').click();
  await say('After a stash');
  await expect(said).toContainText('Two versions clash here.');
  await expect(file(garden, 'beds.ts')).toContainText('Clashes');
  expect((await weakText(garden.page)).weak).toEqual([]);
  await button(garden, 'Go back to before it').click();
  await garden.page.getByRole('dialog').getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(said).toHaveCount(0);

  await tick(garden, 'src/b.ts').click();
  await say('Not twice');
  await button(garden, 'Look for new commits').click();
  await button(garden, 'Pull 2 commits').click();
  await side(garden).getByRole('alert').getByRole('button', { name: 'Rebase' }).click();
  await expect(garden.page.locator('.snack')).toContainText('Pulled. “Not twice” is left out, because the same change is there already.');

  await say('In half a rebase');
  await expect(said).toContainText('A rebase is not finished.');
  await button(garden, 'Go back to before it').click();
  await garden.page.getByRole('dialog').getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(garden.page.locator('.snack')).toContainText('“Sort the beds” and 1 more commit are on no branch any more. Look under Settings, Kept files.');
});

test('branches: a new one, another one, a refusal that names the file, and removing one', async ({ garden }) => {
  const { page } = garden;
  await openGit(garden);
  await button(garden, 'Branch: main').click();
  await page.getByRole('menuitemradio', { name: 'summer' }).click();
  await expect(side(garden).getByRole('alert')).toContainText('Your changes in src/plants.ts would be overwritten.');
  await button(garden, 'Branch: main').click();
  await page.getByRole('menuitem', { name: 'New branch' }).click();
  await expect(side(garden).getByRole('textbox', { name: 'Name of the new branch' })).toBeFocused();
  await page.keyboard.type('warm nights');
  await page.keyboard.press('Enter');
  await expect(button(garden, 'Branch: warm-nights')).toBeFocused();
  await expect(side(garden).getByRole('alert')).toHaveCount(0);
  await expect(button(garden, 'Push this branch')).toBeVisible();

  await button(garden, 'Branch: warm-nights').click();
  await page.getByRole('menuitem', { name: 'Remove a branch' }).click();
  await page.getByRole('menuitem', { name: 'summer' }).click();
  await expect(page.locator('.snack')).toContainText('summer is removed.');

  // From the palette too, for who has hundreds.
  await file(garden, 'plants.ts').press('Delete');
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('wint');
  await page.getByRole('option', { name: /Switch to winter/ }).click();
  await expect(button(garden, 'Branch: winter')).toBeVisible();
});

test('a click on a file shows what changed, in one tab, and a line opens in the editor', async ({ garden }) => {
  const { page } = garden;
  await openGit(garden);
  await file(garden, 'warning.ts').click();
  await expect(garden.tab('Your changes')).toBeVisible();
  const part = (path: string) => garden.view.getByRole('region', { name: path });
  await expect(part('src/frost/warning.ts').locator('.ln.added')).toContainText('dayIn(garden.timeZone, now)');
  await expect(part('src/frost/warning.ts').getByRole('button', { expanded: true })).toBeFocused();
  // One that is staged in part shows both parts.
  await expect(part('src/plants.ts')).toHaveCount(2);
  await expect(part('src/plants.ts').first()).toContainText('In the next commit');
  await file(garden, 'README.md').click();
  await expect(garden.tab('Your changes')).toHaveCount(1);
  await expect(part('README.md').getByRole('button', { expanded: true })).toBeFocused();

  // A tick changes the list, and does not draw what is shown again.
  await part('src/frost/warning.ts').locator('.ln.added').evaluate((line) => ((line as HTMLElement).dataset.same = 'yes'));
  await tick(garden, 'src/frost/warning.ts').click();
  await expect(tick(garden, 'src/frost/warning.ts')).toBeChecked();
  await garden.settled();
  await expect(part('src/frost/warning.ts').locator('[data-same]')).toHaveCount(1);

  await part('src/frost/warning.ts').getByRole('button', { name: 'Open the file at line 1' }).click();
  await expect(garden.tab('warning.ts')).toHaveAttribute('aria-selected', 'true');
  await page.reload();
  await expect(garden.tab('Your changes')).toBeVisible();
});

test('two repositories stand below each other, each with its own branch and commit', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await category(garden.page, 'Git').click();
  const one = (name: string) => side(garden).getByRole('group', { name, exact: true });
  await expect(one('garden-planner').getByRole('textbox', { name: 'What did you change?' })).toBeVisible();
  const other = one('greenhouse-api');
  await other.getByRole('textbox', { name: 'What did you change?' }).fill('Only here');
  await other.getByRole('textbox', { name: 'What did you change?' }).press('Enter');
  await expect(other.locator('.log')).toContainText('Only here');
  await expect(one('garden-planner').locator('.log')).not.toContainText('Only here');
  await expect(one('garden-planner').locator('.gitfile')).toHaveCount(4);
});

test('all commits: closed at first, older ones on scrolling, and a new one on top', async ({ garden }) => {
  await openGit(garden);
  const fold = button(garden, 'All commits');
  const all = side(garden).locator('.log.all');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await fold.press('Enter');
  await expect(all.locator('li').first()).toContainText('Warn for frost at night');
  await expect(all.locator('li').nth(99)).toBeAttached();
  // Without scrolling there are not more than are near.
  await garden.settled();
  await expect(all.locator('li')).toHaveCount(100);
  await button(garden, 'Show older commits').scrollIntoViewIfNeeded();
  await expect(all.locator('li')).toHaveCount(200);
  await button(garden, 'Show older commits').scrollIntoViewIfNeeded();
  await expect(all.locator('li')).toHaveCount(250);
  await expect(all.locator('li').last()).toContainText('Look after plant 1');
  await expect(button(garden, 'Show older commits')).toHaveCount(0);

  await box(garden).fill('Water at noon');
  await box(garden).press('Enter');
  await expect(all.locator('li').first()).toContainText('Water at noon');
  await expect(all.locator('li')).toHaveCount(251);

  // It is at the same place when you come back.
  const place = () => side(garden).locator('.scroll').evaluate((one) => one.scrollTop);
  await all.locator('li').nth(180).scrollIntoViewIfNeeded();
  const before = await place();
  expect(before).toBeGreaterThan(1000);
  await category(garden.page, 'Files').click();
  await category(garden.page, 'Git').click();
  await expect.poll(place).toBeCloseTo(before, -1);
  await expect(all.locator('li')).toHaveCount(251);
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  await openGit(garden);
  await box(garden).fill('With a hook');
  await box(garden).press('Enter');
  await expect(side(garden).getByRole('alert')).toBeVisible();
  await button(garden, 'Look for new commits').click();
  await expect(button(garden, 'Pull 2 commits')).toBeVisible();
  await button(garden, 'Pull 2 commits').click();
  await expect(side(garden).getByRole('alert')).toBeVisible();
  await file(garden, 'warning.ts').click();
  await button(garden, 'All commits').click();
  await expect(side(garden).locator('.log.all li').first()).toBeVisible();
  const cut = () => page.evaluate(() => [...document.querySelectorAll('#side .scroll, .gitask, .commit, .changes')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  for (const look of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(look);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await garden.settled();
      expect.soft((await weakText(page)).weak, `${look}, ${width}`).toEqual([]);
      expect.soft(await cut(), `${look}, ${width}`).toEqual([]);
    }
  }
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(700);
  await garden.settled();
  expect(await cut()).toEqual([]);
});
