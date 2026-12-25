import { expect, type Page } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { weakText } from '../app/contrast.ts';
import { test, type RealApp } from './app.ts';

// The daily tools in the window, with real files, git and copies. The model is scripted, so nothing is paid.

/** The window as the user has it. The tests of the agents listen in its place, so it loads again. */
async function windowOf(real: RealApp): Promise<Page> {
  const page = await real.app!.firstWindow();
  await page.reload();
  await expect(page.locator('#rail button').first()).toBeVisible();
  return page;
}
const open = (page: Page, name: string) => page.locator('#rail').getByRole('button', { name, exact: true }).click();
const row = (page: Page, name: string) => page.locator('#side .item').filter({ has: page.locator('.t').getByText(name, { exact: true }) });
const editor = (page: Page) => page.locator('.content[data-focus] .cm-content');
const git = (folder: string, ...args: string[]) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim();

test('Files shows the copy of a chat: what the agent changed is there, only to read, and your folder is as it was', async ({ real }) => {
  await real.openScripted([
    [{ name: 'Read', input: { file_path: join(real.project, 'sum.js') } }],
    [{ name: 'Edit', input: { file_path: join(real.project, 'sum.js'), old_string: 'a - b', new_string: 'a + b' } }],
    [{ name: 'Write', input: { file_path: join(real.project, 'src/new.js'), content: 'exports.isNew = true;\n' } }],
  ]);
  await real.start('Fix the sum');
  await real.answerAll(true);
  await real.until('Done');
  const copy = real.place;
  expect(copy).not.toBe(real.project);
  const page = await windowOf(real);

  await open(page, 'Files');
  await row(page, 'sum.js').click();
  await expect(editor(page)).toContainText('a - b');
  await page.getByRole('button', { name: /^Whose files/ }).click();
  await page.getByRole('menuitemradio').nth(1).click();
  await expect(row(page, 'src')).toBeVisible();
  await expect(row(page, 'sum.js')).toContainText('Edited');
  await row(page, 'sum.js').click();
  await expect(editor(page)).toContainText('a + b');
  await editor(page).click();
  await page.keyboard.type('mine');
  await expect(editor(page)).toHaveText(/a \+ b;$/);
  await expect(editor(page)).not.toContainText('mine');
  await row(page, 'src').click();
  await expect(row(page, 'new.js')).toContainText('New');
  // It follows the disk.
  writeFileSync(join(copy, 'sum.js'), 'exports.sum = (a, b) => b + a;\n');
  await expect(editor(page)).toContainText('b + a');
  expect(readFileSync(join(real.project, 'sum.js'), 'utf8')).toContain('a - b');

  await page.screenshot({ path: test.info().outputPath('copy.png') });
  // The other tools in the same copy. Git keeps to your folder.
  await open(page, 'Search');
  await page.keyboard.type('isNew');
  await expect(page.locator('#side .hit')).toHaveCount(1);
  await open(page, 'Git');
  await expect(page.locator('#side')).toContainText('Nothing to commit.');
});

test('a window that connects while it is hidden follows nothing until it is shown', async ({ real }) => {
  await real.openScripted([], {}, { PUFFIN_MISSED_CHANGES: '1' }); // So nothing but its own looks can find a change.
  await real.start('Say hello');
  await real.until('Done');
  await real.app!.firstWindow().then((page) => page.addInitScript(() => Object.defineProperty(document, 'hidden', { get: () => !document.documentElement.dataset.shown })));
  const page = await windowOf(real);
  await open(page, 'Files');
  await row(page, 'sum.js').click();
  await expect(editor(page)).toContainText('a - b');
  writeFileSync(join(real.project, 'sum.js'), 'exports.sum = (a, b) => b + a;\n');
  await page.waitForTimeout(5000); // It would look every two seconds.
  await expect(editor(page)).toContainText('a - b');
  await page.evaluate(() => {
    document.documentElement.dataset.shown = 'yes';
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(editor(page)).toContainText('b + a');
});

test('Git: commit with a hook, push exactly what was shown, pull what is new, and take back a discard', async ({ real }) => {
  await real.openScripted([]);
  const { project, remote } = real;
  git(project, 'push', '-qu', 'origin', 'main');
  await real.ask('addProject', { folder: project });
  const { id: repositoryId, brings } = real.repository();
  await real.ask('trustRepository', { repositoryId, brings });
  const page = await windowOf(real);
  await open(page, 'Git');
  const side = page.locator('#side');
  await expect(side).toContainText('Nothing to commit.');

  writeFileSync(join(project, 'sum.js'), 'exports.sum = (a, b) => a + b;\n');
  writeFileSync(join(project, 'notes.txt'), 'mine\n');
  await side.getByRole('checkbox', { name: 'In the next commit: sum.js' }).click();
  await expect.poll(() => git(project, 'diff', '--cached', '--name-only')).toBe('sum.js');
  await side.locator('.item').filter({ hasText: 'sum.js' }).click();
  const shown = page.locator('.content[data-focus]').getByRole('region', { name: 'sum.js' });
  await expect(shown.locator('.ln.added')).toContainText('a + b');
  // An open diff follows a file that changes again.
  writeFileSync(join(project, 'sum.js'), 'exports.sum = (a, b) => b + a;\n');
  await expect(shown.last().locator('.ln.added')).toContainText('b + a');
  await side.getByRole('checkbox', { name: 'In the next commit: sum.js' }).click();
  await expect.poll(() => git(project, 'show', ':sum.js')).toContain('b + a');

  const hook = join(project, '.git/hooks/pre-commit');
  mkdirSync(join(project, '.git/hooks'), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\necho "No semicolon."\necho "sum.js:1"\nexit 1\n');
  chmodSync(hook, 0o755);
  const box = side.getByRole('textbox', { name: 'What did you change?' });
  await box.fill('Add instead of subtract');
  await box.press('Enter');
  await expect(side.getByRole('alert')).toContainText('No semicolon.');
  writeFileSync(hook, '#!/bin/sh\nexit 0\n');
  await box.press('Enter');
  await expect(side.locator('.log')).toContainText('Add instead of subtract');
  expect(git(project, 'show', '--name-only', '--format=%an', 'HEAD')).toBe('Test\n\nsum.js');

  await side.getByRole('button', { name: 'Push 1 commit' }).click();
  await expect(page.getByRole('dialog')).toContainText(remote);
  expect(git(remote, 'log', '--format=%s', 'main')).toBe('start');
  await page.getByRole('dialog').getByRole('button', { name: 'Push', exact: true }).click();
  await expect.poll(() => git(remote, 'log', '-1', '--format=%s', 'main')).toBe('Add instead of subtract');
  await expect(side.getByRole('button', { name: /^Push/ })).toHaveCount(0);

  const other = join(real.home, 'other');
  git(real.home, 'clone', '-q', '-b', 'main', remote, other);
  writeFileSync(join(other, 'theirs.txt'), 'theirs\n');
  git(other, 'add', '.');
  git(other, '-c', 'user.name=Other', '-c', 'user.email=other@localhost', 'commit', '-qm', 'Theirs');
  git(other, 'push', '-q');
  await side.getByRole('button', { name: 'Look for new commits' }).click();
  await side.getByRole('button', { name: 'Pull 1 commit' }).click();
  await expect.poll(() => existsSync(join(project, 'theirs.txt'))).toBe(true);

  await side.locator('.item').filter({ hasText: 'notes.txt' }).press('Delete');
  await expect.poll(() => existsSync(join(project, 'notes.txt'))).toBe(false);
  await page.locator('.snack').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => existsSync(join(project, 'notes.txt')) && readFileSync(join(project, 'notes.txt'), 'utf8')).toBe('mine\n');
});

test('Git: a merge that is not finished says so, can be finished in a terminal, and goes back with your files kept', async ({ real }) => {
  await real.openScripted([]);
  const { project } = real;
  const clash = () => {
    try {
      git(project, 'merge', 'side');
    } catch {
      // That is what it is for.
    }
  };
  git(project, 'switch', '-qc', 'side');
  writeFileSync(join(project, 'sum.js'), 'theirs\n');
  git(project, 'commit', '-qam', 'Theirs');
  git(project, 'switch', '-q', 'main');
  writeFileSync(join(project, 'sum.js'), 'mine\n');
  git(project, 'commit', '-qam', 'Mine');
  await real.ask('addProject', { folder: project });
  const { id: repositoryId, brings } = real.repository();
  await real.ask('trustRepository', { repositoryId, brings });
  const page = await windowOf(real);
  await open(page, 'Git');
  const side = page.locator('#side');
  await expect(side).toContainText('Nothing to commit.');
  clash();
  await expect(side).toContainText('A merge is not finished.');
  await expect(side.locator('.gitfile')).toContainText('Clashes');
  await expect(side.getByRole('textbox', { name: 'What did you change?' })).toHaveCount(0);
  await side.locator('.gitfile .item').click();
  await expect(page.locator('.content[data-focus] .dfile')).toContainText('<<<<<<<');
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(async () => (await weakText(page)).weak).toEqual([]);
  }

  // Solved, ticked, and finished in the terminal.
  writeFileSync(join(project, 'sum.js'), 'both\n');
  await side.getByRole('checkbox', { name: 'In the next commit: sum.js' }).click();
  await expect(side.locator('.gitfile')).toContainText('Edited');
  await side.getByRole('button', { name: 'Open a terminal' }).click();
  await expect(page.locator('.content[data-focus] .xterm-screen')).toBeVisible();
  await page.keyboard.type('git commit --no-edit\n');
  await expect(side).not.toContainText('A merge is not finished.', { timeout: 15_000 });
  await expect(side).toContainText('Nothing to commit.');

  // Or not at all. What was solved is kept.
  git(project, 'reset', '-q', '--hard', 'HEAD~1');
  clash();
  writeFileSync(join(project, 'sum.js'), 'half solved\n');
  await side.getByRole('button', { name: 'Go back to before it' }).click();
  const question = page.getByRole('dialog', { name: 'Go back to before this merge?' });
  await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await question.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(side).not.toContainText('A merge is not finished.');
  expect(readFileSync(join(project, 'sum.js'), 'utf8')).toBe('mine\n');
  await page.locator('#rail').getByRole('button', { name: 'Settings' }).click();
  await side.getByRole('button', { name: 'Kept files' }).click();
  await expect(page.locator('.content[data-focus]').getByRole('listitem').filter({ hasText: project })).toContainText('sum.js');
});

test('a schedule begins in a project that can have copies, and one that cannot says what to do', async ({ real }) => {
  await real.openScripted([]);
  const bare = join(real.home, 'notes');
  mkdirSync(bare);
  git(bare, 'init', '-q');
  await real.ask('addProject', { folder: bare });
  const page = await windowOf(real);

  await open(page, 'Schedules');
  const add = page.locator('#side').getByRole('button', { name: 'New schedule' });
  await add.click();
  await expect(page.locator('.snack')).toContainText('A schedule needs a copy to work in, and notes has no commit yet. Make a first commit.');
  await page.screenshot({ path: test.info().outputPath('none.png') });

  await real.ask('addProject', { folder: real.project });
  await add.click();
  await page.getByRole('textbox', { name: 'What to do' }).fill('Look for old packages');
  await page.getByRole('button', { name: /^Project: / }).click();
  const notes = page.getByRole('menuitemradio', { name: /^notes/ });
  await expect(notes).toContainText('Has no commit yet');
  await expect(notes).not.toBeChecked();
  await page.screenshot({ path: test.info().outputPath('menu.png') });
  await notes.click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const problem = page.getByRole('alert').filter({ hasText: 'A schedule needs a copy to work in, and notes has no commit yet.' });
  await expect(problem).toContainText('Make a first commit.');
  await expect(page.getByRole('textbox', { name: 'What to do' })).toHaveValue('Look for old packages');
  await page.screenshot({ path: test.info().outputPath('refused.png') });

  // After doing what it says, the same press works.
  git(bare, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'First');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Run now' })).toBeVisible();
});

for (const umask of [0o022, 0o002]) {
  test(`with umask ${umask.toString(8)}, what a command in the terminal makes has the rights of the user`, async ({ real }) => {
    const own = process.umask(umask);
    try {
      await real.openScripted([]);
      await real.ask('addProject', { folder: real.project });
      const { id: repositoryId, brings } = real.repository();
      await real.ask('trustRepository', { repositoryId, brings });
      const page = await windowOf(real);
      await page.keyboard.press('Control+b');
      await page.keyboard.press('t');
      await expect(page.locator('.content[data-focus] .xterm-screen')).toBeVisible();
      await page.keyboard.type('mkdir made && echo 1 > made/one.txt && echo 2 > end.txt\n');
      await expect.poll(() => existsSync(join(real.project, 'end.txt')), { timeout: 15_000 }).toBe(true);
      expect(['made', 'made/one.txt'].map((name) => statSync(join(real.project, name)).mode & 0o777)).toEqual([0o777 & ~umask, 0o666 & ~umask]);
    } finally {
      process.umask(own);
    }
  });
}

test('a program in a terminal hears nothing of the pane keys, and one Control B when it is pressed twice', async ({ real }) => {
  await real.openScripted([]);
  await real.ask('addProject', { folder: real.project });
  const { id: repositoryId, brings } = real.repository();
  await real.ask('trustRepository', { repositoryId, brings });
  const page = await windowOf(real);
  const { keyboard } = page;
  const strip = page.locator('.keystrip');
  const hold = async (key: string) => {
    for (let count = 0; count < 4; count++) await keyboard.down(key);
    await keyboard.up(key);
  };
  await keyboard.press('Control+b');
  await keyboard.press('t');
  await expect(page.locator('.content[data-focus] .xterm-screen')).toBeVisible();
  await keyboard.type('cat -v > keys.txt; echo end > end.txt\n');
  await expect(page.locator('.tab').filter({ hasText: 'cat' })).toBeVisible({ timeout: 15_000 });

  await keyboard.type('a');
  await keyboard.press('Control+b');
  await keyboard.press('Escape');
  await keyboard.type('b');
  await keyboard.press('Control+b');
  for (const key of ['q', 'Shift', 'Shift+Q', '1']) await keyboard.press(key); // Not one of these does something.
  await expect(strip).toBeVisible();
  await hold('Escape');
  await expect(strip).toHaveCount(0);
  await keyboard.type('c');
  // Beside it, and back.
  await keyboard.press('Control+b');
  await keyboard.press('Shift+Backslash');
  await expect(page.locator('.pane')).toHaveCount(2);
  await keyboard.press('Escape');
  await keyboard.press('Control+b');
  await keyboard.press('ArrowLeft');
  await keyboard.press('Escape');
  await expect(page.locator('.content[data-focus] .xterm-helper-textarea')).toBeFocused();
  await keyboard.type('d');
  // Held it is one press, and twice is one for the program.
  await keyboard.down('Control');
  await hold('b');
  await expect(strip).toBeVisible();
  await hold('b');
  await keyboard.up('Control');
  await expect(strip).toHaveCount(0);
  await keyboard.type('e\n');
  await keyboard.press('Control+d');
  await expect.poll(() => existsSync(join(real.project, 'end.txt'))).toBe(true);
  expect(readFileSync(join(real.project, 'keys.txt'), 'utf8')).toBe('abcd^Be\n');
});

test('a program in a terminal goes on without its tab and without the window, is found again, and stops', async ({ real }) => {
  await real.openScripted([]);
  await real.ask('addProject', { folder: real.project });
  const { id: repositoryId, brings } = real.repository();
  await real.ask('trustRepository', { repositoryId, brings });
  let page = await windowOf(real);
  const isRunning = () => {
    try {
      return execFileSync('pgrep', ['-f', '^sleep 61234$'], { encoding: 'utf8' }).trim() !== '';
    } catch {
      return false; // It found none.
    }
  };
  await page.keyboard.press('Control+b');
  await page.keyboard.press('t');
  await expect(page.locator('.content[data-focus] .xterm-screen')).toBeVisible();
  await page.keyboard.type('sleep 61234\n');
  await expect(page.locator('.tab').filter({ hasText: 'sleep' })).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Control+b');
  await page.keyboard.press('x');
  await real.app!.close(); // The engine stays, because something runs.
  expect(isRunning()).toBe(true);

  await real.open(real.last);
  page = await windowOf(real);
  if ((await page.locator('#side[inert]').count()) > 0) await open(page, 'Projects and chats');
  const list = page.locator('#side').getByRole('region', { name: 'Terminals without a tab' });
  await expect(list).toContainText('sleep');
  await list.getByRole('button', { name: 'Stop sleep' }).click();
  await expect.poll(isRunning).toBe(false);
  await expect(list).toContainText('Ended'); // It keeps its place while the pointer is there.
  await page.mouse.move(700, 400);
  await expect(list).toHaveCount(0);
});
