import type * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { GitError } from '../src/engine/git.ts';
import type * as Git from '../src/engine/git.ts';
import { doTake } from '../src/engine/take.ts';
import { commits, git, problemOf, room, take } from './take-project.ts';

// What git and the system say of a worktree, in ways that rights on a folder cannot bring about.

let linked = '';
let said: string | null = null;
let isRefused = false;
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof Git>();
  return { ...real, git: ((folder, args, options) => (said !== null && folder === linked && args.includes('--absolute-git-dir') ? Promise.reject(new GitError('rev-parse', 128, said)) : real.git(folder, args, options))) as typeof real.git };
});
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fsPromises>();
  return { ...real, lstat: (path: string) => (isRefused && path === join(linked, '.git') ? Promise.reject(Object.assign(new Error('refused'), { code: 'EPERM' })) : real.lstat(path)) };
});

beforeEach(() => {
  [said, isRefused] = [null, false];
  linked = join(room, `linked-${Math.random()}`);
  git('branch', 'other', 'main');
  git('symbolic-ref', 'HEAD', 'refs/heads/other');
  git('worktree', 'add', '-q', linked, 'main');
});

test('when nobody may ask whether there is a repository, that git finds none is no answer', async () => {
  [said, isRefused] = ['fatal: not a git repository (or any of the parent directories): .git', true];
  expect(await problemOf(doTake(take()))).toMatchObject({ message: `Puffin cannot look into ${linked}, where main is open. Nothing was changed.` });
  expect(git('rev-parse', 'main')).toBe(commits.from);
  isRefused = false; // It lost its connection with the repository.
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
});

test.each(['Too many open files', 'cannot fork() for rev-parse: Resource temporarily unavailable', 'Cannot allocate memory'])('a git that says “%s” does not make it a closed folder', async (words) => {
  said = `fatal: ${words}`;
  const problem = await problemOf(doTake(take()));
  expect(problem?.message).toContain('Nothing was changed.');
  expect(problem?.message).not.toContain('cannot look into');
  expect(git('rev-parse', 'main')).toBe(commits.from);
});

test('one of another owner is closed, and only access helps', async () => {
  said = "fatal: detected dubious ownership in repository at '/x'";
  expect((await problemOf(doTake(take())))?.problem).toMatchObject({ message: expect.stringContaining('cannot look into') as string, fix: 'Give Puffin access to it, then accept again.' });
});
