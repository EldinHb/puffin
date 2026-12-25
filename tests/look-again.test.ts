import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { git as run, GitError } from '../src/engine/git.ts';
import type * as Git from '../src/engine/git.ts';
import { logFault } from '../src/engine/log.ts';
import { accept, begin, copy, filesIn, gitIn, project, result } from './worktree-client.ts';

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

const killed = () => new GitError('rev-list', null, '');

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

test('what is kept of a stash stays when git does not start for the question what is in it', async () => {
  const begun = await begin('echo one > one.txt; echo more >> a.txt; git stash -q');
  const kept = () => gitIn(project, 'for-each-ref', '--format=%(refname)').split('\n').filter((name) => name.includes('/stash/'));
  expect(kept()).toHaveLength(1);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  failing = { times: 1, how: killed, word: '--walk-reflogs', after: join(copy(begun).folder, 'two.txt') };
  await begun.say('echo two > two.txt');
  log.mockRestore();
  expect(failing.times).toBe(0);
  failing = null;
  expect(kept()).toHaveLength(1);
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
