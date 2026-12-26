import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { git as run, GitError } from '../src/engine/git.ts';
import type * as Git from '../src/engine/git.ts';
import { logFault } from '../src/engine/log.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import type { ChangedFile } from '../src/protocol/index.ts';
import { accept, begin, copy, filesIn, git, gitIn, project, result } from './worktree-client.ts';

// Git fails while Puffin looks at what a turn changed, as on a computer that is very busy.

let failing: { times: number; /** The command, by one of its words. */ word?: string; how: () => Error; /** Only once this is there, so when the agent is done. */ after: string } | null = null;
vi.mock('../src/engine/git.ts', async (original) => {
  const real = await original<typeof Git>();
  const git: typeof real.git = (folder, args, options) => {
    if (failing?.times && existsSync(failing.after) && args.includes(failing.word ?? '--parents')) {
      failing.times--;
      return Promise.reject(failing.how());
    }
    return real.git(folder, args, options);
  };
  return { ...real, git };
});

const killed = (command = 'rev-list') => new GitError(command, null, '');

test('a git command that fails once without a reason does not fail the turn, and the log says how it ended', async () => {
  const begun = await begin('echo one > one.txt');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  failing = { times: 1, how: killed, after: join(copy(begun).folder, 'two.txt') };
  await begun.say('echo two > two.txt');
  const written = log.mock.calls.join('\n');
  log.mockRestore();
  expect(failing.times).toBe(0);
  expect(begun.client.chat(begun.chatId).turns.at(-1)).toMatchObject({ state: 'done', problem: null });
  expect(result(begun)).toMatchObject({ state: 'open', problem: null });
  expect(filesIn(begun)).toEqual(['added one.txt', 'added two.txt']);
  expect(written).toContain('tried once more: GitError, git rev-list failed, did not end by itself');
  expect(await accept(begun)).toMatchObject({ ok: true });
});

test.each([
  ['again', killed, 1],
  ['for a reason that stays', () => new GitError('rev-list', 128, 'fatal: unable to read tree'), 2],
])('when it fails %s the turn says so', async (_, how, left) => {
  const begun = await begin('echo one > one.txt');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  failing = { times: 3, how, after: join(copy(begun).folder, 'two.txt') };
  await begun.say('echo two > two.txt');
  expect(failing.times).toBe(left);
  failing = null;
  log.mockRestore();
  expect(begun.client.chat(begun.chatId).turns.at(-1)).toMatchObject({ state: 'failed', problem: { message: expect.stringContaining('could not look at what changed') as unknown } });
  expect(result(begun).problem).toMatchObject({ code: 'outdated' });
});

// To these a failure can be an answer: there is no stash, no hook, or no such commit. When git did not start, it is none.
test.each(['--walk-reflogs', '--max-count=1', '--remotes', '--get-regexp', 'HEAD^{commit}'])('when git does not start for %s, the turn has everything all the same', async (word) => {
  git('config', 'hook.mine.event', 'pre-commit');
  git('config', 'hook.mine.command', 'true');
  const begun = await begin('echo one > one.txt; echo more >> a.txt; git stash -q');
  const kept = () => gitIn(project, 'for-each-ref', '--format=%(refname)').split('\n').filter((name) => /stash|side/.test(name));
  expect(kept()).toHaveLength(1);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  failing = { times: 1, how: killed, word, after: join(copy(begun).folder, 'two.txt') };
  await begun.say('git checkout -q -b side; git commit -q --allow-empty -m side; git checkout -q -; echo two > two.txt');
  log.mockRestore();
  expect(failing.times).toBe(0);
  failing = null;
  expect(begun.client.chat(begun.chatId).turns.at(-1)).toMatchObject({ state: 'done', problem: null });
  expect(kept()).toHaveLength(2);
  const { items } = begun.client.chat(begun.chatId);
  expect(items).toContainEqual(expect.objectContaining({ kind: 'step', title: 'Keep commits on side in the copy' }));
  expect(result(begun).repositories[0]!.skippedHooks).toEqual(['pre-commit']);
  expect(filesIn(begun)).toEqual(['added one.txt', 'added two.txt']);
});

test('a clashing file that is not in the commit is shown all the same, and a git that did not start is no such file', async () => {
  type Shown = (this: { repositoryOf: () => Promise<string> }, mine: object, files: never[], clashes: string[], commit: string) => Promise<ChangedFile[]>;
  const { withClashing } = Worktrees.prototype as unknown as { withClashing: Shown };
  const show = () => withClashing.call({ repositoryOf: () => Promise.resolve(project) }, { repositoryId: 'r', worktree: { top: project, folder: project } }, [], ['a.txt', 'gone.txt'], 'HEAD');
  const all = ['a.txt', 'gone.txt'].map((path) => ({ path, added: 0, removed: 0, change: 'changed' }));
  expect(await show()).toEqual(all);
  failing = { times: 1, how: () => killed('cat-file'), word: 'blob', after: project };
  await expect(show()).rejects.toThrow('cat-file failed');
  failing = null;
});

test('the log says which git command failed, how it ended and who asked, and nothing that git said', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  logFault('a test', await run(project, ['rev-list', 'hunter2']).catch((error: unknown) => error));
  logFault('a test', await run(project, ['cat-file', '--batch'], { timeout: 1, input: 'x\n'.repeat(1_000_000) }).catch((error: unknown) => error));
  const [ended, killed] = log.mock.calls.map(String);
  log.mockRestore();
  expect(ended).toContain('GitError, git rev-list failed, exit code 128\n');
  expect(ended).toContain('look-again.test.ts');
  expect(ended).not.toContain('hunter2');
  expect(killed).toContain('git cat-file failed, exit code none, SIGTERM');
});
