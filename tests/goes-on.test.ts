import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withBranches } from '../src/engine/chat-branches.ts';
import type { PullNow } from '../src/engine/copies.ts';
import { acceptedOnce, copiesIn, FIRST, lastResult, nextTurn, placesTo, subjectsOf, targetsIn, theyPush, withRemote, type Opened } from './goes-on.ts';
import { withFaults } from './steps.ts';
import { forAll, git, idOf, NAMES, NEW, OLD, useHomes } from './two-homes.ts';

// After an Accept into a new branch the chat goes on: there, in a second branch apart from it, or back where it was.

useHomes(undefined, 1);
const LIMIT = { timeout: 300_000 };
const alone = (work: (home: string) => Promise<void>) => forAll(1, (home) => work(home).then(() => ''));
const second = (copy: string) => writeFileSync(join(copy, 'second.txt'), 'second\n');
const refused = (code: string, message: RegExp) => expect.objectContaining({ problem: expect.objectContaining({ code, message: expect.stringMatching(message) as string }) as object }) as Error;
const branches = (one: Opened, looks = false) => one.copies.branches(withBranches(one.store, one.store.chat('c')!), looks);
const pull = (state: PullNow['state']): PullNow => ({ number: 7, url: 'https://github.com/a/b/pull/7', state, remote: 'origin' });
const choose = (one: Opened, branch: string | null) => one.results.chooseBranch('c', placesTo(one, branch));

test('the next work goes on top of the new branch, and the one of the user stays', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  await nextTurn(one, second);
  const result = lastResult(one);
  expect(result.repositories.map(({ files }) => files.map(({ path }) => path))).toEqual([['second.txt'], ['second.txt']]);
  await one.results.accept(idOf(result));
  for (const name of NAMES) {
    const folder = join(home, name);
    expect([subjectsOf(folder, `main..${FIRST}`).length, subjectsOf(folder, 'main').length, git(folder, 'branch', '--show-current')]).toEqual([2, 1, 'main']);
    expect(readFileSync(join(folder, 'mine.txt'), 'utf8')).toBe('mine\n');
  }
  expect(one.store.chat('c')!.repositories[0]!.branches).toMatchObject([{ name: FIRST, base: 'main', last: { title: 'The work' } }]);
  one.store.close();
}));

test('another new branch says that it has the commits of the first one, and otherwise it is refused', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  await nextTurn(one, second);
  const id = idOf(lastResult(one));
  await expect(one.results.accept({ ...id, newBranch: 'fix/two' })).rejects.toEqual(refused('invalid', /fix\/two would have the commits of fix\/one too/));
  await expect(one.results.accept({ ...id, newBranch: 'fix/two', buildsOn: ['fix/other'] })).rejects.toThrow();
  expect(git(join(home, 'api'), 'branch', '--list', 'fix/two')).toBe('');
  await one.results.accept({ ...id, newBranch: 'fix/two', buildsOn: [FIRST] });
  expect(subjectsOf(join(home, 'api'), 'main..fix/two')).toHaveLength(2);
  expect(one.store.chat('c')!.repositories[0]!.branches).toMatchObject([{ name: FIRST, base: 'main' }, { name: 'fix/two', base: FIRST }]);
  one.store.close();
}));

test('apart from the first one: the result, the copy and the new branch have only the new work, and the chat can go back', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  await nextTurn(one, second);
  expect(await choose(one, null)).toEqual([]);
  expect(targetsIn(one)).toEqual(['main', 'main']);
  for (const copy of copiesIn(one)) expect([readFileSync(join(copy, 'a.txt'), 'utf8'), existsSync(join(copy, 'gone.txt')), existsSync(join(copy, 'second.txt'))]).toEqual([OLD, true, true]);
  expect(lastResult(one)).toMatchObject({ state: 'open', problem: null, repositories: [{ files: [{ path: 'second.txt' }] }, { files: [{ path: 'second.txt' }] }] });
  await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
  for (const name of NAMES) expect(git(join(home, name), 'diff', '--name-only', 'main', 'fix/two')).toBe('second.txt');

  // Back to the first one, before the agent works there.
  expect(await choose(one, FIRST)).toEqual([]);
  for (const copy of copiesIn(one)) expect([readFileSync(join(copy, 'a.txt'), 'utf8'), existsSync(join(copy, 'second.txt'))]).toEqual([NEW, false]);
  await nextTurn(one, (copy) => writeFileSync(join(copy, 'third.txt'), 'x\n'));
  await one.results.accept(idOf(lastResult(one)));
  for (const name of NAMES) expect(git(join(home, name), 'diff', '--name-only', `${FIRST}~1`, FIRST)).toBe('third.txt');
  const [api] = await branches(one);
  expect(api).toMatchObject({ target: FIRST, hasRemote: false, problem: null, branches: [{ name: FIRST, isOfChat: true, isShared: false }, { name: 'fix/two', isOfChat: true, state: 'here' }, { name: 'main', isOfChat: false, isOpen: true, isDefault: true, isShared: true }] });
  one.store.close();
}));

test('work that cannot be without the first branch stays where it is, in all repositories', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  await nextTurn(one, (copy) => (copy.includes('api') ? appendFileSync(join(copy, 'a.txt'), 'more\n') : second(copy)));
  const before = lastResult(one);
  expect(await choose(one, null)).toEqual([FIRST]);
  expect([targetsIn(one), lastResult(one), one.store.jobs()]).toEqual([[FIRST, FIRST], before, []]);
  expect(readFileSync(join(copiesIn(one)[0]!, 'a.txt'), 'utf8')).toBe(`${NEW}more\n`);
  // It says so, and goes.
  await one.results.accept({ ...idOf(before), newBranch: 'fix/two', buildsOn: [FIRST] });
  one.store.close();
}));

test('what others pushed to the branch is seen before anything goes in, and the list says so at once after that', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const other = withRemote(api, 'main', FIRST);
  await nextTurn(one, second);
  theyPush(other, FIRST, 'theirs.txt');
  const id = idOf(lastResult(one));
  const tip = git(api, 'rev-parse', FIRST);
  expect((await branches(one))[0]!.branches[0]).toMatchObject({ name: FIRST, state: 'here' }); // Nobody asked the remote.
  await expect(one.results.accept(id)).rejects.toEqual(refused('cannot-accept', /^api: The remote has newer commits on fix\/one/));
  expect([git(api, 'rev-parse', FIRST), subjectsOf(join(home, 'web'), `main..${FIRST}`).length]).toEqual([tip, 1]);
  expect((await branches(one))[0]!.branches[0]).toMatchObject({ name: FIRST, state: 'behind' });
  await expect(choose(one, 'main').then(() => choose(one, FIRST))).rejects.toEqual(refused('cannot-accept', /newer commits/));

  // The user pulls, and then it goes, beside theirs.
  git(api, 'fetch', '-q', 'origin', `${FIRST}:${FIRST}`);
  expect(await choose(one, FIRST)).toEqual([]);
  await one.results.accept(idOf(lastResult(one)));
  expect(git(api, 'show', '--stat', '--format=', FIRST)).toContain('second.txt');
  expect(git(api, 'ls-tree', '--name-only', FIRST)).toContain('theirs.txt');
  expect((await branches(one))[0]!.branches[0]).toMatchObject({ state: 'ahead' });
  // Both have something new.
  theyPush(other, FIRST, 'more.txt');
  expect((await branches(one, true))[0]!.branches[0]).toMatchObject({ state: 'diverged' });
  one.store.close();
}));

test('newer commits come to a branch that is open nowhere, and nothing else of the user changes', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  const other = withRemote(api, 'main', FIRST);
  const { repositoryId } = one.store.chat('c')!.repositories[0]!;
  const get = (branch = FIRST) => one.copies.getNewer(withBranches(one.store, one.store.chat('c')!), repositoryId, branch);
  const mine = () => [git(api, 'status', '--porcelain=v2', '--branch'), git(api, 'stash', 'list'), git(api, 'rev-parse', 'main'), readFileSync(join(api, 'mine.txt'), 'utf8'), git(api, 'for-each-ref', 'refs/puffin/newer')];
  const before = mine();
  expect(await get()).toBe(0);
  theyPush(other, FIRST, 'theirs.txt');
  theyPush(other, FIRST, 'more.txt');
  expect(await get()).toBe(2);
  expect([git(api, 'rev-parse', FIRST), mine()]).toEqual([git(other, 'rev-parse', FIRST), before]);
  expect((await branches(one))[0]!.branches[0]).toMatchObject({ state: 'here', last: { title: 'theirs in more.txt' } });
  await expect(get('main')).rejects.toEqual(refused('not-found', /main is not a branch of this chat/));

  // The user opens it while the remote answers.
  theyPush(other, FIRST, 'during.txt');
  let isOpened = false;
  const onStep = (name: string) => {
    if (name !== 'git fetch' || isOpened) return;
    isOpened = true;
    git(api, 'worktree', 'add', '-q', join(home, 'meanwhile'), FIRST);
  };
  const then = git(api, 'rev-parse', FIRST);
  await withFaults({ isEveryGit: true, onStep }, () => expect(get()).rejects.toEqual(refused('invalid', /is open in .*(meanwhile|second)/)));
  expect([isOpened, git(api, 'rev-parse', FIRST), git(join(home, 'meanwhile'), 'status', '--porcelain')]).toEqual([true, then, '']);
  git(api, 'worktree', 'remove', join(home, 'meanwhile'));

  // Open in another folder of the user: its files would not follow.
  git(api, 'worktree', 'add', '-q', join(home, 'second'), FIRST);
  theyPush(other, FIRST, 'third.txt');
  const at = git(api, 'rev-parse', FIRST);
  await expect(get()).rejects.toEqual(refused('invalid', /is open in .*(meanwhile|second)/));
  expect([git(api, 'rev-parse', FIRST), git(join(home, 'second'), 'status', '--porcelain')]).toEqual([at, '']);
  // Both have a commit: it never makes a merge.
  writeFileSync(join(home, 'second/own.txt'), 'own\n');
  git(join(home, 'second'), 'add', '.');
  git(join(home, 'second'), 'commit', '-qm', 'own');
  git(api, 'worktree', 'remove', join(home, 'second'));
  const own = git(api, 'rev-parse', FIRST);
  await expect(get()).rejects.toEqual(refused('diverged', /other commits on the remote/));
  expect([git(api, 'rev-parse', FIRST), mine()]).toEqual([own, before]);
  git(api, 'branch', '-qD', FIRST);
  await expect(get()).rejects.toEqual(refused('cannot-accept', /not there any more/));
  expect(git(api, 'branch', '--list', FIRST)).toBe('');
  one.store.close();
}));

test('without a connection the work comes in, and the card says that nobody looked', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const api = join(home, 'api');
  withRemote(api, 'main', FIRST);
  await nextTurn(one, second);
  git(api, 'remote', 'set-url', 'origin', join(home, 'nowhere'));
  await one.results.accept(idOf(lastResult(one)));
  const { state, repositories } = lastResult(one);
  expect([state, repositories[0]!.notes?.at(-1), repositories[1]!.notes?.at(-1) ?? null]).toEqual(['accepted', expect.stringContaining('could not look whether fix/one is still the same on the remote'), null]);
  one.store.close();
}));

test('after a merge the new work goes on the newest default branch, and what was merged does not come back', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const states = new Map<string, PullNow['state']>();
  const ids = one.store.chat('c')!.repositories.map(({ repositoryId }) => repositoryId);
  one.copies.pullOf = (id, branch) => Promise.resolve(branch === FIRST && states.has(id) ? pull(states.get(id)!) : null);
  const others = new Map<string, string>();
  for (const name of NAMES) {
    const folder = join(home, name);
    const other = withRemote(folder, 'main', FIRST);
    others.set(name, other);
    git(other, 'merge', '-q', '--squash', `origin/${FIRST}`);
    git(other, 'commit', '-qm', 'One (#7)');
    git(other, 'push', '-q', 'origin', 'main');
  }
  await nextTurn(one, (copy) => writeFileSync(join(copy, 'a.txt'), `${NEW}after\n`)); // On top of the lines that were merged.
  for (const id of ids) states.set(id, 'merged');
  const id = idOf(lastResult(one));
  await expect(one.results.accept(id)).rejects.toEqual(refused('cannot-accept', /Pull request 7 of fix\/one is merged already/));
  await expect(one.results.accept({ ...id, newBranch: 'fix/two', buildsOn: [FIRST] })).rejects.toEqual(refused('cannot-accept', /merged already/));
  expect(await choose(one, null)).toEqual([]);
  expect(lastResult(one)).toMatchObject({ problem: null, repositories: [{ files: [{ path: 'a.txt', added: 1, removed: 0 }] }, {}] });
  // The user did not pull, so their own branch does not get commits of others along with it.
  await expect(one.results.accept(idOf(lastResult(one)))).rejects.toEqual(refused('cannot-accept', /main does not have the newest commits of its remote/));
  await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
  for (const name of NAMES) {
    const folder = join(home, name);
    expect([subjectsOf(folder, 'origin/main..fix/two').length > 1, git(folder, 'rev-parse', 'main')]).toEqual([true, git(folder, 'rev-parse', 'origin/main')]); // Known here is only the old one.
    expect(subjectsOf(others.get(name)!, 'main')).toContain('One (#7)');
    expect(subjectsOf(folder, 'fix/two')).toEqual([expect.any(String), 'One (#7)', 'start']);
  }
  expect(one.store.chat('c')!.repositories[0]).toMatchObject({ onRemote: expect.any(String) as string, branches: [{ name: FIRST, pull: { number: 7, wasMerged: true, endedAt: expect.any(Number) as number } }, { name: 'fix/two', base: 'main' }] });
  // It stays in the list, also when the branch is gone and nobody can ask.
  git(join(home, 'api'), 'branch', '-qD', FIRST);
  one.copies.pullOf = () => Promise.reject(new Error('offline'));
  expect((await branches(one))[0]!.branches).toContainEqual(expect.objectContaining({ name: FIRST, state: 'gone', pull: expect.objectContaining({ number: 7, url: pull('merged').url, state: 'merged' }) as object }));
  one.store.close();
}));

test('a closed pull request takes no more work, and one that was opened again does', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  let state: PullNow['state'] = 'closed';
  one.copies.pullOf = (_, branch) => Promise.resolve(branch === FIRST ? pull(state) : null);
  await nextTurn(one, second);
  const id = idOf(lastResult(one));
  await expect(one.results.accept(id)).rejects.toEqual(refused('cannot-accept', /Pull request 7 of fix\/one is closed/));
  state = 'open';
  await one.results.accept(id);
  expect(one.store.chat('c')!.repositories[0]!.branches![0]!.pull).toEqual({ number: 7, url: pull('open').url, seenAt: expect.any(Number) as number });
  one.store.close();
}));

test('the branch is gone: it says so, and the work can still go elsewhere', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  await nextTurn(one, second);
  for (const name of NAMES) git(join(home, name), 'branch', '-qD', FIRST);
  await expect(one.results.accept(idOf(lastResult(one)))).rejects.toEqual(refused('cannot-accept', /fix\/one is not there any more/));
  expect((await branches(one))[0]!.branches[0]).toMatchObject({ name: FIRST, state: 'gone' });
  expect(await choose(one, null)).toEqual([]);
  await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
  expect(git(join(home, 'api'), 'diff', '--name-only', 'main', 'fix/two')).toBe('second.txt');
  one.store.close();
}));

test('a rewind and its undo bring the branch along', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  const turn = await nextTurn(one, second);
  await choose(one, null);
  // What changes in the chat while Puffin puts the files stays.
  const renamedDuring = async (title: string, work: () => Promise<unknown>) => {
    let isRenamed = false;
    const onStep = () => {
      if (isRenamed) return;
      isRenamed = true;
      one.store.putChat({ ...one.store.chat('c')!, title });
    };
    await withFaults({ onStep }, work);
    expect([isRenamed, one.store.chat('c')!.title]).toEqual([true, title]);
  };
  await renamedDuring('During the rewind', () => one.results.rewind('c', turn, () => {}));
  expect(targetsIn(one)).toEqual([FIRST, FIRST]);
  expect(copiesIn(one).map((copy) => [readFileSync(join(copy, 'a.txt'), 'utf8'), existsSync(join(copy, 'second.txt'))])).toEqual([[NEW, false], [NEW, false]]);
  await renamedDuring('During its undo', () => one.results.undoRewind('c', () => {}));
  expect(targetsIn(one)).toEqual(['main', 'main']);
  expect(copiesIn(one).map((copy) => [readFileSync(join(copy, 'a.txt'), 'utf8'), existsSync(join(copy, 'second.txt'))])).toEqual([[OLD, true], [OLD, true]]);
  await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
  expect(git(join(home, 'api'), 'diff', '--name-only', 'main', 'fix/two')).toBe('second.txt');
  one.store.close();
}));

test('what was thrown away comes back on the branch where it was', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  await nextTurn(one, second);
  const id = idOf(lastResult(one));
  await one.results.throwAway(id);
  expect(await choose(one, null)).toEqual([]);
  expect(copiesIn(one).map((copy) => readFileSync(join(copy, 'a.txt'), 'utf8'))).toEqual([OLD, OLD]);
  await one.results.bringBack(id);
  expect(targetsIn(one)).toEqual([FIRST, FIRST]);
  await one.results.accept(id);
  expect(git(join(home, 'api'), 'diff', '--name-only', `${FIRST}~1`, FIRST)).toBe('second.txt');
  one.store.close();
}));

test('only branches of the chat, the open one and the default one can be chosen, and all repositories move or none', LIMIT, () => alone(async (home) => {
  const one = await acceptedOnce(home);
  git(join(home, 'api'), 'branch', 'others');
  await expect(choose(one, 'others')).rejects.toEqual(refused('invalid', /others is not a branch of this chat/));
  git(join(home, 'web'), 'branch', '-qD', FIRST);
  await choose(one, null);
  await expect(choose(one, FIRST)).rejects.toEqual(refused('cannot-accept', /not there any more/));
  expect([targetsIn(one), one.store.jobs()]).toEqual([['main', 'main'], []]);
  one.store.close();
}));
