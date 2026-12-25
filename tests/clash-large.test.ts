import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { unfinishedIn } from '../src/engine/clashes.ts';
import { capture } from '../src/engine/git.ts';
import type * as Git from '../src/engine/git.ts';

// The end of a turn looks at a merge that the agent did not finish. Its files can be larger than git gives at once.

let size = '0';
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof Git>();
  const git: typeof real.git = (folder, args, options) => {
    if (args[0] === 'cat-file' && args[1] === 'blob') return Promise.reject(new Error('stdout maxBuffer length exceeded'));
    return args[0] === 'cat-file' && args[1] === '-s' ? Promise.resolve(size) : real.git(folder, args, options);
  };
  return { ...real, git };
});

let place: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], { cwd: place, encoding: 'utf8', stdio: 'pipe' }).trim();
const commit = (text: string) => {
  writeFileSync(join(place, 'big'), text);
  git('add', '.');
  git('commit', '-qm', 'more');
};
beforeEach(() => {
  place = mkdtempSync(join(tmpdir(), 'puffin-'));
  git('init', '-q', '-b', 'main');
  commit('one\0');
  git('switch', '-qc', 'other');
  commit('two\0');
  git('switch', '-q', 'main');
  commit('three\0');
  expect(() => git('merge', 'other')).toThrow();
});
afterEach(() => rmSync(place, { recursive: true }));

const open = async () => (await unfinishedIn(place, (await capture(place)).tree, [])).map(({ path }) => path);

test('a clash in a file that is too large to read is open until git says that it is solved', async () => {
  size = '300000000';
  expect(await open()).toEqual(['big']);
  writeFileSync(join(place, 'big'), 'both\0');
  git('add', 'big');
  expect(await open()).toEqual([]);
});

test('a file that git cannot read for another reason is an error', async () => {
  size = '5';
  await expect(open()).rejects.toThrow('maxBuffer');
});
