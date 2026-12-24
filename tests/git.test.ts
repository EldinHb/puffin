import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { capture, changedFiles, deleteCheckpoint, git as engineGit, repositoryOf, saveCheckpoint } from '../src/engine/git.ts';

let folder: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, encoding: 'utf8' });
const write = (name: string, text: string) => writeFileSync(join(folder, name), text);

beforeEach(() => {
  folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-git-'));
});
afterEach(() => rmSync(folder, { recursive: true }));

function dirtyRepository() {
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'secret.env\n');
  write('staged.txt', 'one\n');
  write('unstaged.txt', 'one\n');
  write('gone.txt', 'one\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  write('staged.txt', 'one\ntwo\n');
  git('add', 'staged.txt');
  write('staged.txt', 'one\ntwo\nthree\n');
  write('unstaged.txt', 'changed\n');
  write('new.txt', 'new\n');
  write('secret.env', 'KEY=1\n');
  rmSync(join(folder, 'gone.txt'));
}

/** Everything about the repository that a user could notice. */
const visible = () => ({
  status: git('status', '--porcelain=v2', '--branch', '--ignored'),
  index: readFileSync(join(folder, '.git/index')).toString('base64'),
  staged: git('diff', '--cached'),
  unstaged: git('diff'),
  branches: git('branch', '-a'),
  stash: git('stash', 'list'),
});

test('a checkpoint holds staged, unstaged and new files and leaves everything as it was', async () => {
  dirtyRepository();
  const before = visible();
  const commit = await saveCheckpoint(folder, 'one', await capture(folder));
  expect(visible()).toEqual(before);
  expect(git('ls-tree', '-r', '--name-only', commit).trim().split('\n')).toEqual(['.gitignore', 'new.txt', 'staged.txt', 'unstaged.txt']);
  expect(git('show', `${commit}:staged.txt`)).toBe('one\ntwo\nthree\n');
  expect(git('for-each-ref', 'refs/puffin')).toContain('refs/puffin/checkpoints/one');
  await deleteCheckpoint(folder, 'one', commit);
  expect(git('for-each-ref', 'refs/puffin')).toBe('');
});

test('only what changed between two moments counts', async () => {
  dirtyRepository();
  const { tree: before } = await capture(folder);
  expect(await changedFiles(folder, folder, before, (await capture(folder)).tree)).toEqual([]);
  write('staged.txt', 'one\nthree\nfour\n');
  write('naïve name.txt', 'a\nb\n');
  write('picture.bin', '\0\x01');
  git('add', '.');
  git('commit', '-qm', 'the agent may commit');
  expect(await changedFiles(folder, folder, before, (await capture(folder)).tree)).toEqual([
    { path: 'naïve name.txt', added: 2, removed: 0 },
    { path: 'picture.bin', added: 0, removed: 0 },
    { path: 'staged.txt', added: 1, removed: 1 },
  ]);
});

test('works in a new repository and in a folder inside one', async () => {
  git('init', '-q');
  mkdirSync(join(folder, 'inside'));
  const inside = join(folder, 'inside');
  expect(await repositoryOf(inside)).toBe(folder);
  const first = await capture(folder);
  const before = first.tree;
  expect(await saveCheckpoint(folder, 'first', first)).toMatch(/^[0-9a-f]{40}/);
  write('inside/a.txt', 'a\n');
  write('b.txt', 'b\n');
  expect((await changedFiles(folder, inside, before, (await capture(folder)).tree)).map((file) => file.path)).toEqual(['../b.txt', 'a.txt']);
});

test('a folder without git says so', async () => {
  await expect(repositoryOf(folder)).rejects.toMatchObject({ problem: { code: 'no-git' } });
});

test('git’s hooks and file watcher never run for the engine, whichever way they are set', async () => {
  dirtyRepository();
  const trap = join(folder, '.git/trap.sh');
  const sprung = join(folder, '.git/sprung');
  writeFileSync(trap, `#!/bin/sh\necho "$0 $@" >> '${sprung}'\n`);
  chmodSync(trap, 0o755);
  for (const hook of ['reference-transaction', 'post-index-change', 'pre-push', 'fsmonitor-watchman']) {
    writeFileSync(join(folder, '.git/hooks', hook), readFileSync(trap), { mode: 0o755 });
  }
  git('config', 'core.fsmonitor', trap);
  git('config', 'hook.mine.command', trap);
  git('config', '--add', 'hook.mine.event', 'reference-transaction');
  git('config', '--add', 'hook.mine.event', 'post-index-change');
  git('config', 'diff.external', trap);
  rmSync(sprung, { force: true });
  await repositoryOf(folder);
  const before = await capture(folder);
  const commit = await saveCheckpoint(folder, 'one', before);
  write('new.txt', 'other\n');
  expect(await changedFiles(folder, folder, before.tree, (await capture(folder)).tree)).toHaveLength(1);
  await deleteCheckpoint(folder, 'one', commit);
  expect(existsSync(sprung) ? readFileSync(sprung, 'utf8') : '').toBe('');
  git('update-ref', 'refs/heads/other', 'HEAD'); // The trap itself does work.
  expect(existsSync(sprung)).toBe(true);
});

test('deleting a checkpoint never touches a branch or a ref that is something else now', async () => {
  dirtyRepository();
  const commit = await saveCheckpoint(folder, 'one', await capture(folder));
  const main = git('rev-parse', 'main');
  git('branch', 'innocent', commit);
  git('symbolic-ref', 'refs/puffin/checkpoints/one', 'refs/heads/innocent');
  await deleteCheckpoint(folder, 'one', commit).catch(() => {});
  expect(git('rev-parse', 'innocent').trim()).toBe(commit);
  expect(git('for-each-ref', 'refs/puffin')).toBe('');
  git('update-ref', 'refs/puffin/checkpoints/one', 'main');
  await expect(deleteCheckpoint(folder, 'one', commit)).rejects.toThrow();
  await expect(saveCheckpoint(folder, 'one', await capture(folder))).rejects.toThrow();
  expect(git('rev-parse', 'refs/puffin/checkpoints/one')).toBe(main);
});

test('a checkpoint has files that git was told to ignore changes of, and what was staged', async () => {
  dirtyRepository();
  git('commit', '-qm', 'staged');
  write('unstaged.txt', 'one\n');
  git('update-index', '--assume-unchanged', 'unstaged.txt');
  git('update-index', '--skip-worktree', 'staged.txt');
  write('unstaged.txt', 'assumed\n');
  write('staged.txt', 'skipped\n');
  write('.gitignore', 'secret.env\nx\n');
  git('add', '.gitignore');
  write('.gitignore', 'secret.env\ny\n');
  const before = visible();
  const commit = await saveCheckpoint(folder, 'one', await capture(folder));
  expect(visible()).toEqual(before);
  expect(git('show', `${commit}:unstaged.txt`)).toBe('assumed\n');
  expect(git('show', `${commit}:staged.txt`)).toBe('skipped\n');
  expect(git('show', `${commit}:.gitignore`)).toBe('secret.env\ny\n');
  expect(git('show', `${commit}^2:.gitignore`)).toBe('secret.env\nx\n');
});

test('it says what a checkpoint may not hold', async () => {
  dirtyRepository();
  expect((await capture(folder)).gaps).toEqual([]);
  const other = join(folder, 'module');
  execFileSync('git', ['init', '-q', other]);
  const inside = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: other });
  inside('commit', '-qm', 'x', '--allow-empty');
  git('-c', 'advice.addEmbeddedRepo=false', 'add', 'module');
  expect((await capture(folder)).gaps).toEqual([]);
  write('module/changed.txt', 'x');
  expect((await capture(folder)).gaps).toEqual(['submodules']);
  rmSync(other, { recursive: true });
});

/** A git filter runs while git reads the files, so it can change them at exactly that moment. */
function whileReading(script: string) {
  dirtyRepository();
  write('.gitattributes', 'a.dat filter=meanwhile\n');
  write('a.dat', 'x\n');
  git('config', 'filter.meanwhile.clean', script);
}

test('files that change or go away while they are read are read again', async () => {
  whileReading('cat; if [ -e z-gone.txt ]; then rm z-gone.txt; echo more >> a.dat; fi');
  write('z-gone.txt', 'soon gone\n');
  const { tree, gaps } = await capture(folder);
  expect(existsSync(join(folder, 'z-gone.txt'))).toBe(false);
  expect(gaps).toEqual([]);
  expect(git('show', `${tree}:a.dat`)).toBe('x\nmore\n');
  expect(git('ls-tree', '--name-only', tree)).not.toContain('z-gone.txt');
});

test('when files never stop changing there still is a checkpoint, which says so', async () => {
  whileReading('cat; echo more >> a.dat');
  const captured = await capture(folder);
  expect(captured.gaps).toEqual(['changing-files']);
  expect(git('show', `${captured.tree}:unstaged.txt`)).toBe('changed\n');
});

test('a file that git may not read is a fault, not a change', async () => {
  dirtyRepository();
  chmodSync(join(folder, 'new.txt'), 0);
  await expect(capture(folder)).rejects.toMatchObject({ reason: 'Git could not read one of the files.' });
});

test('a change of the same size right after git add is seen, also later', async () => {
  dirtyRepository();
  const quick = () => {
    write('unstaged.txt', 'abcdefg\n');
    git('add', 'unstaged.txt');
    write('unstaged.txt', 'ABCDEFG\n');
    const { mtimeMs } = statSync(join(folder, 'unstaged.txt'));
    return Math.floor(mtimeMs / 1000) === Math.floor(statSync(join(folder, '.git/index')).mtimeMs / 1000) && git('ls-files', '--debug', 'unstaged.txt').includes(`mtime: ${Math.floor(mtimeMs / 1000)}:`);
  };
  while (!quick()); // Only when all of it is in the same second does git need the time of the index.
  await new Promise((done) => setTimeout(done, 1100));
  expect(git('show', `${(await capture(folder)).tree}:unstaged.txt`)).toBe('ABCDEFG\n');
});

test('during a merge conflict it still works, and says that what was staged is not there', async () => {
  dirtyRepository();
  git('commit', '-qam', 'mine');
  git('switch', '-qc', 'other', 'HEAD~1');
  write('staged.txt', 'theirs\n');
  git('commit', '-qam', 'theirs');
  try {
    git('merge', 'main');
  } catch {
    // The conflict is what we want.
  }
  const captured = await capture(folder);
  expect(captured).toMatchObject({ staged: null, gaps: ['staged'] });
  expect(git('show', `${captured.tree}:staged.txt`)).toContain('<<<<<<<');
});

test('a folder name that ends in a space or a line end is that folder', async () => {
  for (const name of ['one', 'one ', 'one\n']) {
    mkdirSync(join(folder, name));
    execFileSync('git', ['init', '-q'], { cwd: join(folder, name) });
  }
  for (const name of ['one', 'one ', 'one\n']) expect(await repositoryOf(join(folder, name))).toBe(join(folder, name));
});

test('an error of git shows no secret', async () => {
  git('init', '-q');
  const error: unknown = await engineGit(folder, ['fetch', 'https://user:hunter2@localhost:1/x']).catch((one: unknown) => one);
  expect(error).toMatchObject({ reason: expect.any(String) as string });
  expect(JSON.stringify([error, String(error), (error as Error).stack])).not.toContain('hunter2');
});
