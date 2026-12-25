import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clashesOf, stillOpen, unfinishedIn } from '../src/engine/clashes.ts';
import { sidesOf } from '../src/engine/commits.ts';
import { capture } from '../src/engine/git.ts';
import type * as Git from '../src/engine/git.ts';

// A clash in a file that is larger than git gives at once. Here every file is, as soon as `size` says so.

let size: string | null = null;
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof Git>();
  const git: typeof real.git = (folder, args, options) => {
    if (size !== null && args[0] === 'cat-file' && args[1] === 'blob') return Promise.reject(new Error('stdout maxBuffer length exceeded'));
    return size !== null && args[0] === 'cat-file' && args[1] === '-s' ? Promise.resolve(size) : real.git(folder, args, options);
  };
  return { ...real, git };
});

let place: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: place, encoding: 'utf8', stdio: 'pipe' }).trim();
const put = (text: string) => writeFileSync(join(place, 'big'), text);
const now = () => readFileSync(join(place, 'big'), 'utf8');
const commit = (text: string) => {
  put(text);
  git('add', '.');
  git('commit', '-qm', 'more');
};
/** A merge that is not finished. */
function merging(before: string, ours: string, theirs: string) {
  commit(before);
  git('switch', '-qc', 'other');
  commit(theirs);
  git('switch', '-q', 'main');
  commit(ours);
  expect(() => git('merge', 'other')).toThrow();
}
beforeEach(() => {
  size = null;
  place = mkdtempSync(join(tmpdir(), 'puffin-'));
  git('init', '-q', '-b', 'main');
});
afterEach(() => rmSync(place, { recursive: true }));

const tree = async () => (await capture(place)).tree;
const open = async () => (await unfinishedIn(place, await tree(), [])).map(({ path, isToAdd }) => (isToAdd ? `${path}, to add` : path));
/** Two clashes, and lines in the text that only look like a part of one. */
const text = (second: string, eighth: string) => ['Title', '=======', second, '3', '4', '5', '6', '7', eighth, '9', ''].join('\n');
const mergeTexts = () => merging(text('2', '8'), text('two of us', 'eight of us'), text('two of them', 'eight of them'));
const solveOne = () => put(now().replace(/<{7}[^]*?>{7}.*\n/, 'both\n'));

test('a merge that the agent left open in a text stays open until git says that it is solved', async () => {
  mergeTexts();
  size = '300000000';
  expect(await open()).toEqual(['big']);
  solveOne();
  expect(await open()).toEqual(['big']);
  solveOne();
  expect(now()).not.toContain('<<<<<<<');
  expect(await open()).toEqual(['big, to add']); // It is not known whether git could put markers in it.
  git('add', 'big');
  expect(await open()).toEqual([]);
});

test.each([null, '300000000'])('a merge by Puffin in a text is solved when all its markers are gone (size: %s)', async (is) => {
  mergeTexts();
  size = is;
  const { clashes } = await clashesOf(place, { tree: await tree(), sides: sidesOf(git('ls-files', '--unmerged', '-z').split('\0').filter(Boolean)) });
  const isStillOpen = async (isRight = false) => (await stillOpen(place, await tree(), clashes, isRight)).length > 0;
  expect(clashes).toMatchObject([{ path: 'big', markers: [['<<<<<<< HEAD', 0], ['>>>>>>> other', 0], ['=======', 1]] }]);
  expect(await isStillOpen()).toBe(true);
  solveOne();
  expect([await isStillOpen(), await isStillOpen(true)]).toEqual([true, true]);
  solveOne();
  expect(await isStillOpen()).toBe(false);
});

test('settings of the user for what git finds change nothing in this', async () => {
  for (const name of ['lineNumber', 'column', 'fullName']) git('config', `grep.${name}`, 'true');
  git('config', 'grep.patternType', 'fixed');
  for (const name of ['ui', 'grep']) git('config', `color.${name}`, 'always');
  mergeTexts();
  size = '300000000';
  const { clashes } = await clashesOf(place, { tree: await tree(), sides: sidesOf(git('ls-files', '--unmerged', '-z').split('\0').filter(Boolean)) });
  expect(clashes).toMatchObject([{ path: 'big', markers: [['<<<<<<< HEAD', 0], ['  solveOne();
  expect(await stillOpen(place, await tree(), clashes, false)).toHaveLength(1);
});

>>>>>>> 10d45bc9d7f1104991deeb1fbc453bb32a988e8f
test('a merge that was left open in a file that is no text is open until git says that it is solved', async () => {
  merging('one\0', 'three\0', 'two\0');
  size = '300000000';
  expect(await open()).toEqual(['big']);
  put('both\0');
  git('add', 'big');
  expect(await open()).toEqual([]);
});

test('a file that git cannot read for another reason is an error', async () => {
  merging('one\0', 'three\0', 'two\0');
  size = '5';
  await expect(open()).rejects.toThrow('maxBuffer');
});
