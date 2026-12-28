import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withBranches } from '../src/engine/chat-branches.ts';
import { acceptedOnce, FIRST, type Opened } from './goes-on.ts';
import { forAll, git, OLD, useHomes } from './two-homes.ts';

// What a branch changes since it began, in real repositories. It only reads.

useHomes(undefined, 8);
const refused = (code: string, message: RegExp) => expect.objectContaining({ problem: expect.objectContaining({ code, message: expect.stringMatching(message) as string }) as object }) as Error;
const PATHS = ['a.txt', 'gone.txt', 'new.txt'];

/** Work of the user in their own folder. */
function commit(api: string, path: string, text = 'text\n') {
  writeFileSync(join(api, path), text);
  git(api, 'add', path);
  git(api, 'commit', '-qm', path, '--', path);
}
function asked(one: Opened) {
  const { repositoryId } = one.store.chat('c')!.repositories[0]!;
  const chat = () => withBranches(one.store, one.store.chat('c')!);
  return {
    changes: (branch = FIRST) => one.copies.branchChanges(chat(), repositoryId, branch),
    diff: (at: string, path: string, branch = FIRST) => one.copies.branchDiff(chat(), { repositoryId, branch, commit: at, path }),
  };
}
const paths = async (one: Opened) => (await asked(one).changes()).files.map(({ path }) => path);

/** What happened after the Accept, and what the branch then shows: its files, or why not. */
const CASES: Record<string, { act: (api: string) => void; shows: string[] | RegExp }> = {
  'main went on': { act: (api) => commit(api, 'later.txt'), shows: PATHS },
  'a merge': { act: (api) => { commit(api, 'later.txt'); git(api, 'merge', '-q', '--no-ff', '-m', 'Merge', FIRST); commit(api, 'after.txt'); }, shows: PATHS },
  'main was merged into it, and then it into main': {
    act: (api) => {
      commit(api, 'later.txt');
      git(api, 'worktree', 'add', '-q', `${api}-second`, FIRST);
      git(`${api}-second`, 'merge', '-q', '-m', 'Newest', 'main');
      git(api, 'worktree', 'remove', `${api}-second`);
      git(api, 'merge', '-q', '--no-ff', '-m', 'Merge', FIRST);
    },
    shows: PATHS,
  },
  'main moved up to it': { act: (api) => void git(api, 'merge', '-q', '--ff-only', FIRST), shows: PATHS },
  'main moved up to it, with a merge in it': {
    act: (api) => {
      commit(api, 'later.txt');
      git(api, 'worktree', 'add', '-q', `${api}-second`, FIRST);
      git(`${api}-second`, 'merge', '-q', '-m', 'Newest', 'main');
      git(api, 'worktree', 'remove', `${api}-second`);
      git(api, 'merge', '-q', '--ff-only', FIRST);
    },
    shows: /All of it is in main already/,
  },
  'a squash': { act: (api) => { git(api, 'merge', '-q', '--squash', FIRST); git(api, 'commit', '-qm', 'One (#7)', '--', 'a.txt'); }, shows: PATHS },
  'its base is gone': { act: (api) => void git(api, 'branch', '-qm', 'main', 'other'), shows: PATHS },
  'it is gone': { act: (api) => void git(api, 'branch', '-qD', FIRST), shows: /not there any more/ },
};
const names = Object.keys(CASES);

test('what a branch changes stays what it changed, whatever becomes of it and of its base', { timeout: 120_000 }, async () => {
  await forAll(names.length, async (home, count) => {
    const name = names[count]!;
    const one = await acceptedOnce(home);
    const { act, shows } = CASES[name]!;
    git(join(home, 'api'), 'reset', '-q', '--hard'); // Git does not merge with something staged.
    act(join(home, 'api'));
    if (shows instanceof RegExp) await expect(asked(one).changes(), name).rejects.toEqual(refused('not-found', shows));
    else expect(await paths(one), name).toEqual(shows);
    one.store.close();
    return '';
  });
});

test('one file has its lines within the same limits, for that commit and that list only, and nothing changes', { timeout: 120_000 }, () => forAll(1, async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const { changes, diff } = asked(one);
  git(api, 'worktree', 'add', '-q', `${api}-second`, FIRST);
  commit(`${api}-second`, 'large.txt', 'x'.repeat(1024 * 1024 + 1));
  commit(`${api}-second`, 'picture.png', '\0\x01\x02');
  const refs = () => git(api, 'for-each-ref');
  const before = [refs(), git(api, 'status', '--porcelain=v2')];
  const { commit: at, files, base } = await changes();
  expect([base, files.map(({ path, isBinary }) => [path, isBinary])]).toEqual(['main', [['a.txt', undefined], ['gone.txt', undefined], ['large.txt', undefined], ['new.txt', undefined], ['picture.png', true]]]);
  expect(await diff(at, 'a.txt')).toEqual({ before: OLD, after: git(api, 'show', `${FIRST}:a.txt`) + '\n', omitted: null });
  expect((await diff(at, 'large.txt')).omitted).toBe('too-large');
  expect((await diff(at, 'picture.png')).omitted).toBe('binary');
  await expect(diff(at, 'b.txt')).rejects.toEqual(refused('not-found', /b.txt is not in the changes/));
  await expect(diff(at, '../../secret')).rejects.toEqual(refused('not-found', /not in the changes/));
  await expect(changes('main')).rejects.toEqual(refused('not-found', /main is not a branch of this chat/));
  await expect(diff(at, 'a.txt', 'main')).rejects.toEqual(refused('not-found', /main is not a branch of this chat/));
  expect([refs(), git(api, 'status', '--porcelain=v2')]).toEqual(before);
  // Another branch of the user has it, and this one does not any more.
  git(api, 'branch', 'mine', at);
  git(`${api}-second`, 'reset', '-q', '--hard', 'HEAD~2');
  await expect(diff(at, 'a.txt')).rejects.toEqual(refused('outdated', /changed since you looked/));
  one.store.close();
  return '';
}));
