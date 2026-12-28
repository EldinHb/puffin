import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withFaults } from './steps.ts';
import { withBranches } from '../src/engine/chat-branches.ts';
import { BranchRecords } from '../src/engine/branch-records.ts';
import { bringRefs } from '../src/engine/own-repository.ts';
import { acceptedOnce, copiesIn, FIRST, lastResult, nextTurn, placesTo, subjectsOf, targetsIn, theyPush, withRemote, type Opened } from './goes-on.ts';
import { forAll, git, idOf, NAMES, open, reset, useHomes } from './two-homes.ts';

// What the user does with git themselves while a chat goes on: a rebase, a bisect, a merge without GitHub, no connection.

useHomes(undefined, 1);
const LIMIT = { timeout: 300_000 };
const alone = (work: (home: string) => Promise<void>) => forAll(1, (home) => work(home).then(() => ''));
const refused = (code: string, message: RegExp) => expect.objectContaining({ problem: expect.objectContaining({ code, message: expect.stringMatching(message) as string }) as object }) as Error;
const writes = (name: string, text = `${name}\n`) => (copy: string) => writeFileSync(join(copy, name), text);
const branches = (one: Opened, looks = false) => one.copies.branches(withBranches(one.store, one.store.chat('c')!), looks);
const choose = (one: Opened, branch: string | null) => one.results.chooseBranch('c', placesTo(one, branch));
const getter = (one: Opened, branch = FIRST) => () => one.copies.getNewer(withBranches(one.store, one.store.chat('c')!), one.store.chat('c')!.repositories[0]!.repositoryId, branch);
/** Stops at the first commit. */
const begin = (folder: string, ...args: string[]) => execFileSync('git', ['rebase', '-i', ...args], { cwd: folder, stdio: 'pipe', env: { ...process.env, GIT_SEQUENCE_EDITOR: "sed -i.bak '1s/^pick/edit/'", GIT_EDITOR: 'true' } });
function commit(folder: string, name: string) {
  writeFileSync(join(folder, name), `${name}\n`);
  git(folder, 'add', name);
  git(folder, 'commit', '-qm', name);
}

test('a branch stays where it is while a rebase or a bisect in a folder of the user comes back to it, and theirs can be finished', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const other = withRemote(api, 'main', FIRST);
  const get = getter(one);
  const second = join(home, 'second');
  git(api, 'worktree', 'add', '-q', second, FIRST);
  theyPush(other, FIRST, 'theirs.txt');
  await expect(get()).rejects.toEqual(refused('invalid', /fix\/one is open in .*second/));

  begin(second, 'main');
  commit(second, 'while.txt');
  const before = git(api, 'rev-parse', FIRST);
  await expect(get()).rejects.toEqual(refused('cannot-accept', /in the middle of a rebase of fix\/one in .*second/));
  expect(git(api, 'rev-parse', FIRST)).toBe(before);
  git(second, 'rebase', '--continue');
  expect([git(second, 'symbolic-ref', '--short', 'HEAD'), subjectsOf(second, 'main..HEAD')[0]]).toEqual([FIRST, 'while.txt']);

  // A pull that puts theirs below, and stops because both have the same file.
  commit(second, 'both.txt');
  theyPush(other, FIRST, 'both.txt', 'otherwise\n');
  const at = git(api, 'rev-parse', FIRST);
  expect(() => git(second, 'pull', '-q', '--rebase', 'origin', FIRST)).toThrow();
  await expect(get()).rejects.toEqual(refused('cannot-accept', /rebase of fix\/one/));
  expect(git(api, 'rev-parse', FIRST)).toBe(at);
  git(second, 'rebase', '--abort');
  expect([git(second, 'rev-parse', 'HEAD'), readFileSync(join(second, 'both.txt'), 'utf8')]).toEqual([at, 'both.txt\n']);

  git(second, 'reset', '-q', '--hard', before);
  git(second, 'bisect', 'start');
  git(second, 'bisect', 'bad');
  git(second, 'switch', '-q', '--detach');
  await expect(get()).rejects.toEqual(refused('cannot-accept', /bisect of fix\/one/));
  git(second, 'bisect', 'reset');
  git(api, 'worktree', 'remove', '--force', second);
  expect(await get()).toBe(2);
  one.store.close();
}));

test('a rebase that also moves the branches below it holds those', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const other = withRemote(api, 'main', FIRST);
  const second = join(home, 'second');
  git(api, 'worktree', 'add', '-q', '-b', 'on-top', second, FIRST);
  commit(second, 'top.txt');
  theyPush(other, FIRST, 'theirs.txt');
  begin(second, '--update-refs', 'main');
  expect(readFileSync(git(second, 'rev-parse', '--git-path', 'rebase-merge/update-refs'), 'utf8')).toContain(FIRST);
  await expect(getter(one)()).rejects.toEqual(refused('cannot-accept', /rebase of fix\/one/));
  commit(second, 'while.txt');
  git(second, 'rebase', '--continue');
  expect(subjectsOf(api, `main..${FIRST}`)[0]).toBe('while.txt');
  one.store.close();
}));

/** Does this right before the branch moves, or right after it. */
function atMove(when: 'before' | 'after', work: () => void) {
  let [isCounted, isMoved, isDone] = [false, false, false];
  return { isEveryGit: true, onStep: (name: string) => {
    if (name === 'git rev-list') isCounted = true;
    const isMove = isCounted && !isMoved && name === 'git update-ref';
    if (!isDone && (when === 'before' ? isMove : isMoved)) {
      isDone = true;
      work();
    }
    isMoved ||= isMove;
  } };
}

test('a branch that the user opens in the moment of the move goes back, and stays when they opened it after that', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const other = withRemote(api, 'main', FIRST);
  const second = join(home, 'second');
  const get = getter(one);
  const opens = () => git(api, 'worktree', 'add', '-q', second, FIRST);
  theyPush(other, FIRST, 'theirs.txt');
  const before = git(api, 'rev-parse', FIRST);
  await withFaults(atMove('before', opens), () => expect(get()).rejects.toEqual(refused('invalid', /is open in/)));
  expect([git(api, 'rev-parse', FIRST), git(second, 'status', '--porcelain')]).toEqual([before, '']);

  // The same with a rebase, that remembers where the branch was.
  git(second, 'switch', '-q', '--detach');
  await withFaults(atMove('before', () => {
    git(second, 'switch', '-q', FIRST);
    begin(second, 'main');
  }), () => expect(get()).rejects.toEqual(refused('cannot-accept', /rebase of fix\/one/)));
  expect(git(api, 'rev-parse', FIRST)).toBe(before);
  git(second, 'rebase', '--continue');
  git(api, 'worktree', 'remove', '--force', second);

  const counts: number[] = [];
  await withFaults(atMove('after', opens), async () => counts.push(await get()));
  expect([counts, git(api, 'rev-parse', FIRST), git(second, 'status', '--porcelain'), existsSync(join(second, 'theirs.txt'))]).toEqual([[1], git(other, 'rev-parse', FIRST), '', true]);
  one.store.close();
}));

test('what a rebase of the agent comes back to does not move in its copy', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const [copy] = copiesIn(one);
  await bringRefs(api, copy!);
  const mine = git(copy!, 'symbolic-ref', '--short', 'HEAD');
  git(copy!, 'switch', '-q', FIRST);
  begin(copy!, 'main');
  const before = git(copy!, 'rev-parse', FIRST);
  git(api, 'branch', '-f', FIRST, 'main');
  await bringRefs(api, copy!);
  expect(git(copy!, 'rev-parse', FIRST)).toBe(before);
  git(copy!, 'rebase', '--continue');
  git(copy!, 'switch', '-q', mine);
  // Nothing there makes the engine wait.
  mkdirSync(join(copy!, '.git/rebase-merge'));
  execFileSync('mkfifo', [join(copy!, '.git/rebase-merge/head-name')]);
  git(api, 'branch', 'another');
  await expect(bringRefs(api, copy!)).rejects.toThrow('not a small file');
  one.store.close();
}));

test('without GitHub: a branch that the user merged themselves takes no more work, and the new work goes on the default branch', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const records = new BranchRecords(one.store, () => true);
  const isMerged = async () => {
    await records.look();
    const [now] = await branches(one);
    return [now!.branches.find(({ name }) => name === FIRST)!.isMerged ?? false, one.store.chat('c')!.repositories[0]!.branches![0]!.isMerged ?? false];
  };
  expect(await isMerged()).toEqual([false, false]);
  for (const name of NAMES) git(join(home, name), 'branch', '-f', 'elsewhere', FIRST); // Another branch that has it says nothing.
  expect(await isMerged()).toEqual([false, false]);
  await nextTurn(one, writes('second.txt'));
  for (const name of NAMES) {
    git(join(home, name), 'stash', '-q', '-u');
    git(join(home, name), 'merge', '-q', FIRST);
    git(join(home, name), 'stash', 'pop', '-q');
  }
  expect(await isMerged()).toEqual([true, true]);
  await expect(one.results.accept(idOf(lastResult(one)))).rejects.toEqual(refused('cannot-accept', /fix\/one is merged into the default branch already/));
  await expect(choose(one, null)).resolves.toEqual([]);
  await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
  expect(subjectsOf(join(home, 'api'), 'main..fix/two')).toHaveLength(1);
  await expect(choose(one, FIRST)).rejects.toEqual(refused('cannot-accept', /merged into the default branch already/));
  // It stays so when the user removes the branch.
  git(join(home, 'api'), 'branch', '-qd', FIRST);
  await records.look();
  expect(one.store.chat('c')!.repositories[0]!.branches![0]).toMatchObject({ isGone: true, isMerged: true });
  records.stop();
  one.store.close();
}));

test('a branch without commits of its own is not merged, and after a squash git does not know', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const state = async () => (await branches(one))[0]!.branches.find(({ name }) => name === FIRST)!;
  const at = git(api, 'rev-parse', FIRST);
  git(api, 'branch', '-f', FIRST, 'main'); // The user took the work out.
  expect(await state()).not.toHaveProperty('isMerged');
  git(api, 'branch', '-f', FIRST, at);
  git(api, 'stash', '-q', '-u');
  git(api, 'merge', '-q', '--squash', FIRST);
  git(api, 'commit', '-qm', 'Squashed');
  expect(await state()).not.toHaveProperty('isMerged');
  one.store.close();
}));

test('offline after a merge: the chat goes on from the default branch as known here when that has the merge, and says so', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  for (const name of NAMES) {
    const other = withRemote(join(home, name), 'main', FIRST);
    git(other, 'merge', '-q', '--squash', `origin/${FIRST}`);
    git(other, 'commit', '-qm', 'One (#7)');
    git(other, 'push', '-q', 'origin', 'main');
  }
  one.copies.pullOf = (_, branch) => Promise.resolve(branch === FIRST ? { number: 7, url: 'https://github.com/a/b/pull/7', state: 'merged', remote: 'origin' } : null);
  await branches(one, true);
  await nextTurn(one, writes('second.txt'));
  const addresses = NAMES.map((name) => git(join(home, name), 'remote', 'get-url', 'origin'));
  const goOffline = () => NAMES.forEach((name) => git(join(home, name), 'remote', 'set-url', 'origin', 'https://127.0.0.1:1/nobody.git'));
  goOffline();
  await expect(choose(one, null)).rejects.toEqual(refused('cannot-accept', /could not reach the remote, and main as this computer knows it does not have the merged work of fix\/one/));
  expect([targetsIn(one), one.store.jobs()]).toEqual([[FIRST, FIRST], []]);

  NAMES.forEach((name, at) => {
    git(join(home, name), 'remote', 'set-url', 'origin', addresses[at]!);
    git(join(home, name), 'fetch', '-q');
  });
  goOffline();
  expect(await choose(one, null)).toEqual([]);
  expect(copiesIn(one).map((copy) => subjectsOf(copy, 'HEAD'))).toEqual([['One (#7)', 'start'], ['One (#7)', 'start']]);
  const steps = one.store.items('c').filter((item) => item.kind === 'step' && item.title === 'Your next message starts from main');
  expect(steps.map((item) => item.kind === 'step' && item.about)).toEqual([expect.stringContaining('could not reach the remote, so it can have newer commits')]);
  await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
  expect(git(join(home, 'api'), 'diff', '--name-only', 'origin/main', 'fix/two')).toBe('second.txt');
  one.store.close();
}));

test('nothing in the first line of a commit can hide what a push would send', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  withRemote(api, 'main', FIRST);
  one.copies.pullOf = (_, branch) => Promise.resolve(branch === FIRST ? { number: 7, url: 'https://github.com/a/b/pull/7', state: 'open', remote: 'origin' } : null);
  const tree = git(api, 'rev-parse', `${FIRST}^{tree}`);
  git(api, 'branch', '-f', FIRST, git(api, 'commit-tree', tree, '-p', FIRST, '-m', 'Only \u202Esdrow \u001b[31mred'));
  expect((await branches(one, true))[0]!.branches[0]!.toPush!.subjects).toEqual(['Only ⟨U+202E⟩sdrow ⟨U+001B⟩[31mred']);
  one.store.close();
}));

test('back to the pull request that the chat began on, whose branch the user does not have', LIMIT, () => alone(async (home) => {
  reset(home);
  const one = open(home);
  const api = join(home, 'api');
  git(api, 'branch', 'pr');
  const other = withRemote(api, 'main', 'pr');
  theyPush(other, 'pr', 'theirs.txt');
  git(api, 'branch', '-qD', 'pr');
  git(api, 'update-ref', '-d', 'refs/remotes/origin/pr');
  const { repositoryId } = one.store.chat('c')!.repositories[0]!;
  const change = (more: object, target: string) => one.store.putChat({ ...one.store.chat('c')!, repositories: one.store.chat('c')!.repositories.map((it) => (it.repositoryId === repositoryId ? { ...it, ...more, worktree: { ...it.worktree!, target } } : it)) });
  change({ onPull: { number: 7, remote: 'origin', branch: 'pr', isPlaced: true } }, 'pr');
  await one.copies.beginOn(one.store.chat('c')!, repositoryId, (await one.copies.fetchPull(one.store.chat('c')!, repositoryId, AbortSignal.timeout(60_000)))!);
  await nextTurn(one, writes('second.txt'));
  const list = async (looks = false) => (await branches(one, looks))[0]!.branches.find(({ name }) => name === 'pr')!;
  const to = (branch: string | null) => one.results.chooseBranch('c', [{ repositoryId, branch }]);
  expect(await to(null)).toEqual([]);
  expect(one.store.chat('c')!.repositories[0]).not.toHaveProperty('onPull');
  expect([existsSync(join(copiesIn(one)[0]!, 'theirs.txt')), (await list(true)).state, (await list()).state, (await list()).isOnRemote]).toEqual([false, 'here', 'here', true]);
  const records = new BranchRecords(one.store, () => true);
  await records.look();
  records.stop();
  expect(one.store.chat('c')!.repositories[0]!.branches!.find(({ name }) => name === 'pr')).not.toHaveProperty('isGone');

  expect(await to('pr')).toEqual([]);
  expect(one.store.chat('c')!.repositories[0]).toMatchObject({ onPull: { number: 7, remote: 'origin', branch: 'pr', isPlaced: true }, worktree: { target: 'pr' } });
  expect(existsSync(join(copiesIn(one)[0]!, 'theirs.txt'))).toBe(true);
  expect(git(api, 'branch', '--list', 'pr')).toBe('');
  await one.results.accept({ ...idOf(lastResult(one)), ...(lastResult(one).repositories.length > 1 && { newBranch: 'pr' }) });
  expect(subjectsOf(api, 'main..pr')).toEqual([expect.any(String), 'theirs in theirs.txt']);

  // Now it has work that was never pushed. When the user takes the branch away, the one on the remote is not the same.
  await to(null);
  const mine = git(api, 'rev-parse', 'pr');
  git(api, 'branch', '-qD', 'pr');
  await expect(to('pr')).rejects.toEqual(refused('cannot-accept', /pr is not there any more/));
  git(api, 'push', '-q', 'origin', `${mine}:refs/heads/pr`);
  git(api, 'update-ref', '-d', 'refs/remotes/origin/pr');
  expect(await to('pr')).toEqual([]);
  await to(null);
  git(other, 'push', '-q', 'origin', ':pr');
  await expect(to('pr')).rejects.toEqual(refused('cannot-accept', /pr is not there any more/));
  expect((await list()).state).toBe('gone');
  one.store.close();
}));
