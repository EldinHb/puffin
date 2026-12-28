import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { acceptedOnce, FIRST, type Opened } from './goes-on.ts';
import { forAll, git, useHomes } from './two-homes.ts';
import { BranchRecords } from '../src/engine/branch-records.ts';

// What the records of the chats say about their branches, for a list of chats.

useHomes(undefined, 1);
const branchesOf = ({ store }: Opened, index = 0) => store.chat('c')!.repositories[index]!.branches;
const url = 'https://github.com/a/b/pull/7';

test('the records follow what happens in the repository, are written only then, and keep what is gone', { timeout: 120_000 }, () => forAll(1, async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  let hasWindows = true;
  const records = new BranchRecords(one.store, () => hasWindows);
  await records.look();
  expect(branchesOf(one)).toMatchObject([{ name: FIRST, base: 'main', last: { title: 'The work', at: Number(git(api, 'log', '-1', '--format=%ct', FIRST)) * 1000 } }]);
  const seq = one.store.lastSeq();
  await records.look();
  expect(one.store.lastSeq()).toBe(seq);

  git(api, 'worktree', 'add', '-q', join(home, 'second'), FIRST);
  writeFileSync(join(home, 'second/x.txt'), 'x\n');
  git(join(home, 'second'), 'add', '.');
  git(join(home, 'second'), 'commit', '-qm', 'By\thand');
  hasWindows = false;
  await records.look();
  expect(one.store.lastSeq()).toBe(seq);
  hasWindows = true;
  await records.look();
  expect(branchesOf(one)![0]!.last!.title).toBe('By hand');
  expect(branchesOf(one, 1)![0]!.last!.title).toBe('The work');

  // From the list of pull requests. One of somebody else with the same name does not count.
  const { repositoryId } = one.store.chat('c')!.repositories[0]!;
  const head = git(api, 'rev-parse', FIRST);
  await records.pullsSeen(repositoryId, [{ branch: FIRST, number: 3, url: `${url}3`, state: 'open', head: 'f'.repeat(40) }, { branch: 'main', number: 4, url: `${url}4`, state: 'open', head: git(api, 'rev-parse', 'main') }]);
  expect(branchesOf(one)![0]!.pull).toBeUndefined();
  await records.pullsSeen(repositoryId, [{ branch: FIRST, number: 7, url, state: 'open', head }]);
  expect(branchesOf(one)![0]!.pull).toEqual({ number: 7, url, seenAt: expect.any(Number) as number });
  await records.pullsSeen(repositoryId, [{ branch: FIRST, number: 7, url, state: 'merged', head: 'e'.repeat(40) }]);
  const merged = branchesOf(one)![0]!.pull;
  expect(merged).toMatchObject({ number: 7, wasMerged: true, endedAt: expect.any(Number) as number });
  await records.pullsSeen(repositoryId, [{ branch: FIRST, number: 7, url, state: 'open', head }]);
  expect(branchesOf(one)![0]!.pull).toEqual(merged); // Nobody takes a merge back.

  git(api, 'worktree', 'remove', join(home, 'second'));
  git(api, 'branch', '-qD', FIRST);
  await records.look();
  expect(branchesOf(one)).toMatchObject([{ name: FIRST, isGone: true, last: { title: 'By hand' }, pull: merged }]);
  git(api, 'branch', FIRST, head);
  await records.look();
  expect(branchesOf(one)![0]).not.toHaveProperty('isGone', true);

  // A chat from before this was written down.
  const chat = one.store.chat('c')!;
  one.store.putChat({ ...chat, repositories: chat.repositories.map((one) => ({ ...one, branches: undefined })) });
  one.store.removeSetting('branches-found');
  records.start();
  expect(branchesOf(one)).toEqual([{ name: FIRST, base: null }]);
  records.stop();
  one.store.close();
  return '';
}));
