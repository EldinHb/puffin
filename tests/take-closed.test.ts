import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { withFaults } from './steps.ts';
import { ProblemError } from '../src/protocol/index.ts';
import { checkTake, doTake, undoing } from '../src/engine/take.ts';
import { all, commits, folder, git, gitIn, problemOf, room, take } from './take-project.ts';

// A worktree of the user that Puffin cannot look into. Git's own list says which branch it has.

const ALL_RIGHTS = 0o755;
let above: string;
let linked: string;
beforeEach(() => {
  above = join(room, 'above');
  linked = join(above, 'linked');
  mkdirSync(above);
});
afterEach(() => {
  chmodSync(above, ALL_RIGHTS);
  if (existsSync(linked)) chmodSync(linked, ALL_RIGHTS);
  rmSync(above, { recursive: true, force: true });
});

/** The project has another branch open, and `linked` has this one. */
function open(branch: 'main' | 'other') {
  git('branch', 'other', 'main');
  if (branch === 'main') git('symbolic-ref', 'HEAD', 'refs/heads/other');
  git('worktree', 'add', '-q', linked, branch);
}
const STATES: Record<string, () => void> = {
  'closed itself': () => chmodSync(linked, 0),
  'in a closed folder': () => chmodSync(above, 0),
  deleted: () => rmSync(linked, { recursive: true }),
  'locked and not there': () => {
    git('worktree', 'lock', '--reason', 'on a stick', linked);
    rmSync(linked, { recursive: true });
  },
  'on a disk that is not there': () => {
    rmSync(linked, { recursive: true });
    writeFileSync(join(folder, '.git/worktrees/linked/gitdir'), '/Volumes/puffin-no-such-disk/linked/.git\n');
  },
};
const closed = (where: string, how: string, fix: string) => ({ code: 'cannot-accept', message: `Puffin cannot look into ${where}, where main is ${how}. Nothing was changed.`, fix: `${fix}, then accept again.` });
const ACCESS = 'Give Puffin access to it or remove that worktree';
const REFUSED: [string, () => string, string][] = [
  ['closed itself', () => linked, ACCESS],
  ['in a closed folder', () => linked, ACCESS],
  ['locked and not there', () => linked, 'Put that folder back, or unlock and remove that worktree'],
  ['on a disk that is not there', () => '/Volumes/puffin-no-such-disk/linked', 'Connect its disk or remove that worktree'],
];

test.each(Object.keys(STATES))('one with another branch that is %s keeps no Accept from its work', async (state) => {
  open('other');
  STATES[state]!();
  await checkTake(take());
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
  expect(readFileSync(join(folder, 'changed.txt'), 'utf8')).toBe('the work\n');
  await doTake(undoing(take()));
  expect(git('rev-parse', 'main')).toBe(commits.from);
});

test.each(Object.keys(STATES))('and none on a new branch, also when it is on no branch and %s', async (state) => {
  git('branch', 'other', 'main');
  git('worktree', 'add', '-q', '--detach', linked, 'main');
  STATES[state]!();
  const onNew = take({ branch: 'new', isNewBranch: true });
  await checkTake(onNew);
  await doTake(onNew);
  expect(git('rev-parse', 'new')).toBe(commits.to);
  await doTake(undoing(onNew));
  expect(git('for-each-ref', 'refs/heads/new')).toBe('');
});

test.each(REFUSED)('one with this branch that is %s is named, and nothing changes', async (state, where, fix) => {
  open('main');
  STATES[state]!();
  const before = all();
  for (const work of [checkTake, doTake]) expect((await problemOf(work(take())))?.problem).toEqual(closed(where(), 'open', fix));
  expect(all()).toEqual(before);
  expect(git('rev-parse', 'main')).toBe(commits.from);
});

test('one with this branch that was just deleted does not count', async () => {
  open('main');
  STATES.deleted!();
  await checkTake(take());
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
});

test.each([
  ['rebase', () => void gitIn(linked)('-c', 'sequence.editor=sed -i.bak s/^pick/edit/', 'rebase', '-q', '-i', '--root')],
  ['bisect', () => {
    gitIn(linked)('bisect', 'start');
    gitIn(linked)('checkout', '-q', '--detach');
  }],
])('a %s of this branch hides it from the list, and it is found all the same', async (what, begin) => {
  open('main');
  begin();
  expect(git('worktree', 'list', '--porcelain')).not.toContain('refs/heads/main');
  expect(await problemOf(doTake(take()))).toMatchObject({ message: `You are in the middle of a ${what} of main in ${linked}. Nothing was changed.` });
  for (const [state, where, fix] of REFUSED.slice(0, 3)) {
    STATES[state]!();
    expect((await problemOf(doTake(take())))?.problem, state).toEqual(closed(where(), `in the middle of a ${what}`, fix));
    if (state !== 'locked and not there') for (const place of [above, linked]) chmodSync(place, ALL_RIGHTS);
  }
  expect(git('rev-parse', 'main')).toBe(commits.from);
  git('worktree', 'unlock', linked);
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
});

test('a git that only did not start is not called a closed folder', async () => {
  open('main');
  let count = 0;
  await withFaults({ isEveryGit: true, onStep: () => void count++ }, () => checkTake(take()));
  for (let at = 1; at <= count; at++) {
    const { result } = await withFaults({ at, isCrash: false, code: 'EAGAIN', isEveryGit: true, mayMiss: true }, () => checkTake(take()).then(() => null, (error: unknown) => error));
    if (result instanceof ProblemError) expect(result.message, `step ${at}`).not.toContain('cannot look into');
  }
});
