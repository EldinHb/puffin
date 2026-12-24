import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { changedFiles, deleteCheckpoint, repositoryOf, saveCheckpoint, treeOf } from '../src/engine/git.ts';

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
  const commit = await saveCheckpoint(folder, 'one', await treeOf(folder));
  expect(visible()).toEqual(before);
  expect(git('ls-tree', '-r', '--name-only', commit).trim().split('\n')).toEqual(['.gitignore', 'new.txt', 'staged.txt', 'unstaged.txt']);
  expect(git('show', `${commit}:staged.txt`)).toBe('one\ntwo\nthree\n');
  expect(git('for-each-ref', 'refs/puffin')).toContain('refs/puffin/checkpoints/one');
  await deleteCheckpoint(folder, 'one');
  expect(git('for-each-ref', 'refs/puffin')).toBe('');
});

test('only what changed between two moments counts', async () => {
  dirtyRepository();
  const before = await treeOf(folder);
  expect(await changedFiles(folder, folder, before, await treeOf(folder))).toEqual([]);
  write('staged.txt', 'one\nthree\nfour\n');
  write('naïve name.txt', 'a\nb\n');
  write('picture.bin', '\0\x01');
  git('add', '.');
  git('commit', '-qm', 'the agent may commit');
  expect(await changedFiles(folder, folder, before, await treeOf(folder))).toEqual([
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
  const before = await treeOf(folder);
  expect(await saveCheckpoint(folder, 'first', before)).toMatch(/^[0-9a-f]{40}/);
  write('inside/a.txt', 'a\n');
  write('b.txt', 'b\n');
  expect((await changedFiles(folder, inside, before, await treeOf(folder))).map((file) => file.path)).toEqual(['../b.txt', 'a.txt']);
});

test('a folder without git says so', async () => {
  await expect(repositoryOf(folder)).rejects.toMatchObject({ problem: { code: 'no-git' } });
});
