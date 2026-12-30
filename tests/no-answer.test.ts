import { chmodSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { bytes, DIRTY, withMoves } from './moves.ts';
import { capture, checkpointCommit } from '../src/engine/git.ts';
import { keepAndGoBack } from '../src/engine/go-back.ts';
import type { Moves } from '../src/engine/moves.ts';
import { keepOthers } from '../src/engine/own-repository.ts';
import { doTake, stateOfTake, tidyAfter, TornError, undoing } from '../src/engine/take.ts';
import { commits, copy, folder, git, gitIn, problemOf, room, take, template, write } from './take-project.ts';

// On a computer that is too busy, a git command does not start. That is no answer, and never “there is none”:
// of each piece of work a git command fails once like that, and then all of it is done, or nothing. Of each command
// the first and the last call of it, and with PUFFIN_EVERY_STEP=1 every call. Where commits or a stash could be lost,
// every call always.

/** Which steps are commands of git. How many there are can differ a little, so the last can be missed. */
async function gitSteps(work: () => Promise<unknown>, isEveryCall = !!process.env.PUFFIN_EVERY_STEP): Promise<number[]> {
  const names: string[] = [];
  await withFaults({ isEveryGit: true, onStep: (name) => void (name.startsWith('after ') || names.push(name)) }, work);
  const isOuter = (name: string, index: number) => isEveryCall || names.indexOf(name) === index || names.lastIndexOf(name) === index;
  return names.flatMap((name, index) => (name.startsWith('git ') && isOuter(name, index) ? [index + 1] : []));
}
const once = <T>(at: number, work: () => Promise<T>) => withFaults({ at, isCrash: false, code: 'EAGAIN', isEveryGit: true, mayMiss: true }, work);
/** Does this in a new copy of `start` for every command that can fail. */
async function atEach(name: string, start: string, work: (place: string) => Promise<unknown>, look: (place: string, result: unknown, at: number) => unknown, isEveryCall?: boolean) {
  const whole = join(room, `${name}-whole`);
  copy(start, whole);
  const steps = await gitSteps(() => work(whole), isEveryCall);
  expect(steps.length).toBeGreaterThan(2);
  await forEach(steps.length, async (number) => {
    const at = steps[number - 1]!;
    const place = join(room, `${name}-${at}`);
    copy(start, place);
    const { result } = await once(at, () => problemOf(work(place)));
    expect(result, `step ${at}`).not.toBeInstanceOf(TornError);
    await look(place, result, at);
    rmSync(place, { recursive: true });
  });
  return whole;
}
/** What an empty folder or a lock leaves goes with the next try. */
const seen = (place: string) => ({ ...bytes(place), left: [], files: Object.fromEntries(Object.entries(bytes(place).files).filter(([name]) => !name.endsWith('/'))) });
/** All of `end` when it says that it worked, and otherwise nothing. */
const allOrNothing = (start: string, end: () => ReturnType<typeof seen>) => {
  const before = seen(start);
  let after: ReturnType<typeof seen> | null = null;
  return (place: string, result: unknown, at: number) => expect(seen(place), `step ${at}`).toEqual(result ? before : (after ??= end()));
};
const FROM_THE_COPY = (name: string) => () => seen(join(room, `${name}-whole`));

test('an Accept and its undo', { timeout: 600_000 }, async () => {
  await atEach('accept', template, (place) => doTake(take({ repository: place })), allOrNothing(template, FROM_THE_COPY('accept')));
  const done = join(room, 'accepted');
  copy(template, done);
  await doTake(take({ repository: done }));
  await atEach('undo', done, (place) => doTake(undoing(take({ repository: place }))), allOrNothing(done, FROM_THE_COPY('undo')));
});

test('an Accept into a branch that is open in another folder', { timeout: 600_000 }, async () => {
  const outcomes = new Set<boolean>();
  const make = (name: string) => {
    const place = join(room, name);
    copy(template, place);
    git('--git-dir', join(place, '.git'), '--work-tree', place, 'symbolic-ref', 'HEAD', 'refs/heads/other');
    gitIn(place)('update-ref', 'refs/heads/other', commits.from);
    gitIn(place)('worktree', 'add', '-q', `${place}-linked`, 'main');
    return place;
  };
  const whole = make('linked-whole');
  const steps = await gitSteps(() => doTake(take({ repository: whole })));
  await forEach(steps.length, async (number) => {
    const place = make(`linked-${number}`);
    const { result } = await once(steps[number - 1]!, () => problemOf(doTake(take({ repository: place }))));
    outcomes.add(result === null);
    // The folder goes with the branch, or neither moves.
    expect(gitIn(place)('rev-parse', 'main'), `step ${number}`).toBe(result ? commits.from : commits.to);
    expect(gitIn(`${place}-linked`)('status', '--porcelain'), `step ${number}`).toBe('');
    for (const one of [place, `${place}-linked`]) rmSync(one, { recursive: true });
  });
  expect(outcomes).toEqual(new Set([true, false]));
});

test('an Accept of which only the question what branch is open fails changes nothing', async () => {
  const names: string[] = [];
  const whole = join(room, 'asked-whole');
  copy(template, whole);
  await withFaults({ isEveryGit: true, onStep: (name) => void (name.startsWith('after ') || names.push(name)) }, () => doTake(take({ repository: whole })));
  const asked = names.flatMap((name, index) => (name === 'git symbolic-ref' ? [index + 1] : []));
  expect(asked.length).toBeGreaterThan(0);
  const before = seen(folder);
  for (const at of asked) {
    const { faults, result } = await once(at, () => problemOf(doTake(take())));
    expect([faults.kind, result?.message]).toEqual(['git symbolic-ref', expect.stringContaining('Nothing was changed')]);
    expect(seen(folder)).toEqual(before);
  }
});

test('an Accept into a folder that shows only a part of the project writes nothing outside that part', { timeout: 600_000 }, async () => {
  const start = join(room, 'sparse');
  copy(template, start);
  gitIn(start)('stash', '-qu');
  gitIn(start)('sparse-checkout', 'set', '--no-cone', '/*', '!/new/');
  const end = () => {
    const now = seen(join(room, 'sparse-whole'));
    expect(Object.keys(now.files).filter((name) => name.startsWith('new/'))).toEqual([]);
    expect(now.files['changed.txt']).toContain('the work');
    return now;
  };
  await atEach('sparse', start, (place) => doTake(take({ repository: place })), allOrNothing(start, end));
});

test('a new branch, and undoing it while the user is on it', { timeout: 600_000 }, async () => {
  const mine = (place: string) => take({ repository: place, branch: 'new', isNewBranch: true });
  await atEach('new', template, (place) => doTake(mine(place)), allOrNothing(template, FROM_THE_COPY('new')));
  const start = join(room, 'on-new');
  copy(template, start);
  await doTake(mine(start));
  gitIn(start)('symbolic-ref', 'HEAD', 'refs/heads/new');
  const before = seen(start);
  await atEach('gone', start, (place) => problemOf(doTake(undoing(mine(place)))), (place, _, at) => expect(seen(place), `step ${at}`).toEqual(before));
});

test('what is there after a crash is known, or it says that it could not look', { timeout: 600_000 }, async () => {
  const cases: [string, Parameters<typeof take>[0]][] = [['half', {}], ['begun', { branch: 'new', isNewBranch: true }]];
  for (const [name, more] of cases) {
    const start = join(room, name);
    copy(template, start);
    const steps: string[] = [];
    const whole = join(room, `${name}-whole`);
    copy(template, whole);
    await withFaults({ onStep: (step) => void (step.startsWith('after ') || steps.push(step)) }, () => doTake(take({ ...more, repository: whole })));
    // Right after the branch moved.
    const at = steps.indexOf('git update-ref') + 2;
    if (at <= steps.length) await withFaults({ at }, () => problemOf(doTake(take({ ...more, repository: start }))));
    else await doTake(take({ ...more, repository: start }));
    const state = await stateOfTake(take({ ...more, repository: start }));
    expect(state).toBe(name === 'half' ? 'begun' : 'done');
    const mine = take({ ...more, repository: start });
    for (const step of await gitSteps(() => stateOfTake(mine))) {
      const { result } = await once(step, () => stateOfTake(mine).catch(() => 'no answer'));
      expect([state, 'no answer'], `step ${step}`).toContain(result);
    }
    await doTake(mine);
    await tidyAfter(mine);
    expect(gitIn(start)('rev-parse', `refs/heads/${more?.branch ?? 'main'}`)).toBe(commits.to);
  }
});

const WORK: [string, (place: string) => void, (moves: Moves, id: string) => Promise<unknown>][] = [
  ['switch', (place) => void gitIn(place)('branch', 'other', commits.to), (moves, id) => moves.switchTo(id, 'other')],
  ['pull', () => {}, (moves, id) => moves.goTo(id, commits.to, null, 'origin/main')],
  ['discard', () => {}, (moves, id) => moves.discard(id, DIRTY)],
];
test.each(WORK)('a %s', { timeout: 600_000 }, async (name, prepare, work) => {
  const start = join(room, `${name}-start`);
  copy(template, start);
  prepare(start);
  // The work alone breaks off, and not the engine that begins.
  const inside = (place: string) => withMoves(place, work);
  await atEach(name, start, inside, allOrNothing(start, FROM_THE_COPY(name)));
});

test('bringing back what was discarded', { timeout: 600_000 }, async () => {
  const start = seen(template);
  const steps = await withMoves(folder, async (moves, id) => {
    const { undo } = await moves.discard(id, DIRTY);
    return gitSteps(() => moves.bringBack(id, undo));
  });
  expect(seen(folder)).toEqual(start);
  await forEach(steps.length, async (number) => {
    const place = join(room, `back-${number}`);
    copy(template, place);
    await withMoves(place, async (moves, id) => {
      const { undo } = await moves.discard(id, DIRTY);
      const discarded = seen(place);
      const { result } = await once(steps[number - 1]!, () => problemOf(moves.bringBack(id, undo)));
      expect(seen(place), `step ${number}`).toEqual(result ? discarded : start);
      if (result) await moves.bringBack(id, undo);
      expect(seen(place), `step ${number}`).toEqual(start);
    });
    rmSync(place, { recursive: true });
  });
});

test('commits that leave a branch are kept, or the branch stays', { timeout: 600_000 }, async () => {
  const start = join(room, 'back-start');
  copy(template, start);
  gitIn(start)('stash', '-qu');
  gitIn(start)('stash', 'drop', '-q');
  gitIn(start)('commit', '-q', '--allow-empty', '-m', 'only here');
  const own = gitIn(start)('rev-parse', 'HEAD');
  const kept = (place: string) => gitIn(place)('for-each-ref', '--format=%(objectname)', 'refs/puffin').split('\n').includes(own);
  const goBack = (place: string) => keepAndGoBack(place, `${place}-kept`, { to: commits.from, changed: [], what: 'Going back' }, () => Promise.resolve(void gitIn(place)('reset', '-q', '--hard', commits.from)));
  await atEach('back', start, goBack, (place, result, at) => {
    const isBack = gitIn(place)('rev-parse', 'HEAD') === commits.from;
    if (!result) expect(isBack, `step ${at}`).toBe(true);
    expect(!isBack || kept(place), `step ${at}`).toBe(true);
  }, true);
});

test('what is kept of a stash and of other branches stays, whatever git could not say', { timeout: 600_000 }, async () => {
  const top = join(room, 'copy');
  gitIn(room)('clone', '-q', folder, top);
  const inCopy = gitIn(top);
  for (const text of ['one\n', 'two\n']) {
    write('changed.txt', text, top);
    inCopy('stash', '-q');
  }
  inCopy('branch', 'side');
  inCopy('update-ref', 'refs/heads/side', inCopy('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'side'));
  const kept = 'refs/puffin/kept/chat';
  const keep = () => keepOthers(top, folder, 'main', kept);
  const refs = () => git('for-each-ref', '--format=%(refname) %(objectname)', kept);
  await keep();
  const all = refs();
  expect(all.split('\n')).toHaveLength(3);
  for (const at of await gitSteps(keep, true)) {
    await once(at, () => problemOf(keep()));
    expect(refs(), `step ${at}`).toBe(all);
  }
  // Git says nothing when it cannot read the list of them, or when it is empty.
  const log = join(top, '.git/logs/refs/stash');
  const lines = readFileSync(log);
  chmodSync(log, 0);
  await keep();
  expect(refs()).toBe(all);
  chmodSync(log, 0o644);
  truncateSync(log);
  await keep();
  expect(refs()).toBe(all);
  git('for-each-ref', '--format=delete %(refname)', kept).split('\n').forEach((line) => git('update-ref', '-d', line.split(' ')[1]!));
  await keep();
  expect(refs()).toContain(`${kept}/stash/0 ${inCopy('rev-parse', 'refs/stash')}`);
  writeFileSync(log, lines);
  await keep();
  expect(refs()).toBe(all);
  // One that the agent took away is no fault.
  inCopy('stash', 'clear');
  await keep();
  expect(refs().split('\n').map((line) => line.split(' ')[0])).toEqual([`${kept}/heads/side`]);
});

test('a checkpoint has the commit that it stands on', async () => {
  const now = await capture(folder);
  for (const at of await gitSteps(() => checkpointCommit(folder, now))) {
    const { result } = await once(at, () => checkpointCommit(folder, now).catch(() => null));
    if (result) expect(git('rev-parse', `${result}^1`), `step ${at}`).toBe(commits.from);
  }
  const empty = join(room, 'empty');
  mkdirSync(empty);
  gitIn(empty)('init', '-q');
  write('a.txt', 'a\n', empty);
  expect(gitIn(empty)('rev-list', '--parents', await checkpointCommit(empty, await capture(empty))).split(' ').length).toBeLessThan(3);
});
