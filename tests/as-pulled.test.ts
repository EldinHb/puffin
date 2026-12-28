import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import './steps.ts';
import { branchesIn, isPulledByUser, type Branches } from '../src/engine/branch-state.ts';
import { hasOfOthers } from '../src/engine/chat-branches.ts';
import type { ChatRepository, StepItem } from '../src/protocol/index.ts';
import { acceptedOnce, copiesIn, FIRST, nextTurn, subjectsOf, theyPush, withRemote, type Opened } from './goes-on.ts';
import { forAll, git, useHomes } from './two-homes.ts';

// After a merge a chat goes on from the default branch of the remote. Hooks, allow rules and MCP servers stay on only when the user's own `git pull` would
// bring in the same.

useHomes(undefined, 1);
const LIMIT = { timeout: 300_000 };
const alone = (work: (home: string) => Promise<void>) => forAll(1, (home) => work(home).then(() => ''));
const OFF = 'hooks, allow rules and MCP servers of the project are off';

/** The work of the chat is merged on GitHub, and the user did not pull. */
async function merged(home: string) {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const other = withRemote(api, 'main', FIRST);
  one.copies.pullOf = (_, branch) => Promise.resolve(branch === FIRST ? { number: 7, url: 'https://github.com/a/b/pull/7', state: 'merged', remote: 'origin' } : null);
  git(other, 'merge', '-q', '--squash', `origin/${FIRST}`);
  git(other, 'commit', '-qm', 'One (#7)');
  git(other, 'push', '-q', 'origin', 'main');
  await nextTurn(one, () => {});
  return { one, api, other };
}
const now = ({ store }: Opened) => store.chat('c')!.repositories[0]!;
const separate = (one: Opened) => one.results.chooseBranch('c', [{ repositoryId: now(one).repositoryId, branch: null }]);
const said = ({ store }: Opened) => store.items('c').findLast((item): item is StepItem => item.kind === 'step' && item.title.startsWith('Your next message'))!.about ?? '';
const newest = (one: Opened) => subjectsOf(copiesIn(one)[0]!, 'HEAD')[0];

test('from the default branch that the user follows they stay on, and nothing says that they are off', LIMIT, () => alone(async (home) => {
  const { one, api, other } = await merged(home);
  expect(await separate(one)).toEqual([]);
  expect([newest(one), hasOfOthers(now(one)), said(one).includes(OFF), git(api, 'rev-parse', 'main') === git(other, 'rev-parse', 'main')]).toEqual(['One (#7)', false, false, false]);
  expect(said(one)).toContain('newest commits of main on the remote');
  // Once it had commits of others in another way, it is off, and that stays: nobody knows what is left of them.
  git(api, 'branch', '--unset-upstream', 'main');
  theyPush(other, 'main', 'later.txt');
  await nextTurn(one, () => {});
  await separate(one);
  expect([newest(one), hasOfOthers(now(one)), said(one).includes(OFF)]).toEqual(['theirs in later.txt', true, true]);
  git(api, 'branch', '-q', '-u', 'origin/main', 'main');
  theyPush(other, 'main', 'last.txt');
  await nextTurn(one, () => {});
  await separate(one);
  expect([newest(one), hasOfOthers(now(one)), said(one).includes(OFF)]).toEqual(['theirs in last.txt', true, true]);
  one.store.close();
}));

test('a chat that began on a pull request stays without them', LIMIT, () => alone(async (home) => {
  const { one } = await merged(home);
  const chat = one.store.chat('c')!;
  one.store.putChat({ ...chat, repositories: chat.repositories.map((it, at): ChatRepository => (at ? it : { ...it, onPull: { number: 7, remote: 'origin', branch: FIRST, isPlaced: true } })) });
  await separate(one);
  expect(now(one)).not.toHaveProperty('onPull');
  expect([newest(one), hasOfOthers(now(one)), said(one).includes(OFF)]).toEqual(['One (#7)', true, true]);
  one.store.close();
}));

test('when the user pushes to a fork, the commits come from where they pull, and not from the fork', LIMIT, () => alone(async (home) => {
  const { one, api, other } = await merged(home);
  const fork = join(other, '../fork.git');
  execFileSync('git', ['clone', '-q', '--bare', join(other, '../remote.git'), fork]);
  const tree = git(other, 'rev-parse', 'main^{tree}');
  git(fork, 'update-ref', 'refs/heads/main', git(fork, 'commit-tree', tree, '-p', 'main', '-m', 'Of the fork'));
  git(api, 'remote', 'set-url', '--push', 'origin', fork);
  await separate(one);
  expect([newest(one), hasOfOthers(now(one))]).toEqual(['One (#7)', false]);
  one.store.close();
}));

test('what counts as the default branch that the user follows', LIMIT, () => alone(async (home) => {
  const { one, api } = await merged(home);
  one.store.close();
  const is = async (name = 'main') => isPulledByUser(await branchesIn(api), name);
  expect([await is(), await is(FIRST)]).toEqual([true, false]);
  // It follows another branch.
  git(api, 'branch', '-q', '-u', `origin/${FIRST}`, 'main');
  expect(await is()).toBe(false);
  // Another remote, where another branch is the default one.
  git(api, 'remote', 'add', 'fork', git(api, 'remote', 'get-url', 'origin'));
  git(api, 'update-ref', 'refs/remotes/fork/main', 'main');
  git(api, 'update-ref', 'refs/remotes/fork/dev', 'main');
  git(api, 'branch', '-q', '-u', 'fork/main', 'main');
  expect(await is()).toBe(true);
  git(api, 'symbolic-ref', 'refs/remotes/fork/HEAD', 'refs/remotes/fork/dev');
  expect(await is()).toBe(false);
  git(api, 'branch', '--unset-upstream', 'main');
  expect(await is()).toBe(false);
  // Only the remote calls it the default one, or it is the only branch that there is.
  const head = { commit: 'c', upstream: { remote: 'origin', branch: 'dev' }, isOpen: true, title: '', at: 0 };
  const all = (more: Partial<Branches>): Branches => ({ heads: new Map([['dev', head]]), tracking: new Map(), remotes: ['origin'], trunk: 'dev', trunks: new Map(), ...more });
  expect([all({}), all({ trunks: new Map([['origin', 'dev']]) }), all({ trunks: new Map([['origin', 'dev']]), heads: new Map() })].map((it) => isPulledByUser(it, 'dev'))).toEqual([false, true, false]);
}));
