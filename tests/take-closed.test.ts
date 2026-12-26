import { execFileSync } from 'node:child_process';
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
function open(branch: 'main' | 'other', isRelative = false) {
  git('branch', 'other', 'main');
  if (branch === 'main') git('symbolic-ref', 'HEAD', 'refs/heads/other');
  git('-c', `worktree.useRelativePaths=${isRelative}`, 'worktree', 'add', '-q', linked, branch);
}
const STATES: Record<string, () => void> = {
  'closed itself': () => chmodSync(linked, 0),
  'in a closed folder': () => chmodSync(above, 0),
  'not to be entered': () => chmodSync(linked, 0o600),
  'locked and closed': () => {
    git('worktree', 'lock', linked);
    chmodSync(linked, 0);
  },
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
const closed = (where: string, how: string, fix: string) => ({ code: 'cannot-accept', message: `Puffin cannot look into ${where}, where main is ${how}. Nothing was changed.`, fix: `${fix} in your project, then accept again.` });
const REFUSED: [string, () => string, () => string][] = [
  ['closed itself', () => linked, () => 'Give Puffin access to it, or run `git worktree prune`'],
  ['in a closed folder', () => linked, () => `Give Puffin access to it, or run \`git worktree remove ${linked}\``],
  ['locked and not there', () => linked, () => `Put that folder back, or run \`git worktree unlock ${linked} && git worktree remove ${linked}\``],
  ['not to be entered', () => linked, () => 'Give Puffin access to it, or run `git worktree prune`'],
  ['locked and closed', () => linked, () => `Give Puffin access to it, or run \`git worktree unlock ${linked} && git worktree prune\``],
  ['on a disk that is not there', () => '/Volumes/puffin-no-such-disk/linked', () => 'Connect its disk, or run `git worktree remove /Volumes/puffin-no-such-disk/linked`'],
];
/** Does what the sentence says. */
const follow = (problem: ProblemError | null) => execFileSync('sh', ['-c', /`(.+)`/.exec(problem!.problem.fix!)![1]!], { cwd: folder, stdio: 'pipe' });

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

test.each(REFUSED)('one with this branch that is %s is named, nothing changes, and the command that it names works', async (state, where, fix) => {
  open('main');
  STATES[state]!();
  const before = all();
  for (const work of [checkTake, doTake]) expect((await problemOf(work(take())))?.problem).toEqual(closed(where(), 'open', fix()));
  expect(all()).toEqual(before);
  expect(git('rev-parse', 'main')).toBe(commits.from);
  follow(await problemOf(checkTake(take())));
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
});

test.each(['open', 'in the middle of a rebase'])('git does not name one with a relative path in a closed folder, and Puffin does: %s', async (how) => {
  open('main', true);
  if (how !== 'open') gitIn(linked)('-c', 'sequence.editor=sed -i.bak s/^pick/edit/', 'rebase', '-q', '-i', '--root');
  chmodSync(above, 0);
  expect(git('worktree', 'list', '--porcelain')).toMatch(/^worktree $/m);
  const problem = await problemOf(doTake(take()));
  expect(problem?.problem).toEqual(closed(linked, how, 'Give Puffin access to it, or run `git worktree prune`'));
  const whileOpen = (work: () => unknown) => {
    chmodSync(above, ALL_RIGHTS);
    work();
    chmodSync(above, 0);
  };
  whileOpen(() => git('worktree', 'lock', linked));
  expect((await problemOf(doTake(take())))?.problem.fix).toBe('Give Puffin access to it, then accept again.'); // Git does not find it by its path, to unlock it.
  whileOpen(() => git('worktree', 'unlock', linked));
  follow(problem);
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
});

test('one with a relative path and another branch keeps nothing from its work', async () => {
  open('other', true);
  chmodSync(above, 0);
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
});

test('a name with a space and a quote is one word in the command', async () => {
  linked = join(above, "it's mine");
  open('main');
  chmodSync(above, 0);
  follow(await problemOf(doTake(take())));
  await doTake(take());
  expect(git('rev-parse', 'main')).toBe(commits.to);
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
    expect((await problemOf(doTake(take())))?.problem, state).toEqual(closed(where(), `in the middle of a ${what}`, fix()));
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
