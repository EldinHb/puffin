import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { forEach, isDown, withFaults } from './steps.ts';
import { Moves } from '../src/engine/moves.ts';
import { Queue } from '../src/engine/queue.ts';
import { Store } from '../src/engine/store.ts';
import { checkTake, doTake, stateOfTake, undoing, type Take } from '../src/engine/take.ts';
import { all, commits, copy, filesOf, folder, git, gitIn, MINE, problemOf, room, setFolder, take, template, write } from './take-project.ts';

// What is not an Accept but goes with its steps: another branch, a pull, and discarding. The user is in the
// middle of something in `take-project.ts`, and none of that may be lost.

/** A crash can leave a small file for the lock in git's folder, which the next one that locks takes away. */
const leftOf = (place: string) => all(place).left.filter((name) => !name.startsWith('puffin-lock-'));
const bytes = (place = folder) => ({ ...all(place), left: leftOf(place), index: gitIn(place)('ls-files', '--stage'), head: readFileSync(join(place, '.git/HEAD'), 'utf8'), refs: gitIn(place)('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags') });
/** With a full disk an empty folder can stay, and what was moved away can stay where it is until the next time. Nothing of that is lost. */
const withoutFolders = ({ files, left, ...rest }: ReturnType<typeof bytes>) => ({ ...rest, left: left.filter((name) => name !== 'puffin-accept'), files: Object.fromEntries(Object.entries(files).filter(([name]) => !name.endsWith('/'))) });
/** The discard of everything that the user is doing, but what git ignores. */
const DIRTY = ['mine-unstaged.txt', 'mine-staged.txt', 'mine-both.txt', 'mine-deleted.txt', 'mine-new.txt'];

const homes: string[] = [];
/** As an engine with this data folder. */
async function withMoves<T>(place: string, work: (moves: Moves, id: string, store: Store) => Promise<T>, home = join(room, `home-${homes.push('')}`)): Promise<T> {
  mkdirSync(home, { recursive: true });
  const store = new Store(home);
  const remove = store.removeSetting.bind(store);
  store.removeSetting = (setting) => {
    if (isDown()) throw new Error('crashed');
    remove(setting);
  };
  const known = store.repositories()[0];
  if (!known) store.putRepository({ id: 'r', folder: place, name: 'project', addedAt: 1 } as never);
  try {
    const moves = new Moves(store, new Queue(), join(home, 'kept'));
    await moves.start();
    return await work(moves, 'r', store);
  } finally {
    store.close();
  }
}

test('going to another branch keeps what the user is doing, and says what is in the way', async () => {
  git('branch', 'other', commits.to);
  const before = bytes();
  await withMoves(folder, async (moves, id) => {
    expect(await moves.switchTo(id, 'other')).toEqual([]);
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('other');
    for (const name of MINE) expect(readFileSync(join(folder, name), 'utf8')).toBe(readFileSync(join(template, name), 'utf8'));
    expect(git('reflog', '-1', '--format=%gs')).toBe('checkout: moving from main to other');
    expect([git('rev-parse', 'main'), git('rev-parse', 'other')]).toEqual([commits.from, commits.to]);
    await moves.switchTo(id, 'main');
    expect(bytes()).toEqual(before);

    write('changed.txt', 'mine\n');
    const now = bytes();
    expect((await problemOf(moves.switchTo(id, 'other')))?.message).toBe('You are changing changed.txt yourself. Nothing was changed.');
    expect(bytes()).toEqual(now);
    git('checkout', '-q', '--', 'changed.txt');
    // From no branch, and back to no branch when that breaks off.
    git('checkout', '-q', '--detach');
    await moves.switchTo(id, 'other');
    expect(git('symbolic-ref', '--short', 'HEAD')).toBe('other');
    git('worktree', 'add', '-q', join(room, 'beside'), 'main');
    expect((await problemOf(moves.switchTo(id, 'main')))?.message).toContain('main is open in');
    git('worktree', 'remove', join(room, 'beside'));
    write('.git/MERGE_HEAD', `${commits.from}\n`);
    expect((await problemOf(moves.switchTo(id, 'main')))?.message).toContain('in the middle of a merge');
  });
});

// Each of these breaks off at every step, as with a crash. The next engine finishes it, or it never began.
const WORK: Record<string, { prepare?: (place: string) => void; work: (moves: Moves, id: string) => Promise<unknown>; least: number }> = {
  switch: { prepare: (place) => void gitIn(place)('branch', 'other', commits.to), work: (moves, id) => moves.switchTo(id, 'other'), least: 10 },
  pull: { work: (moves, id) => moves.goTo(id, commits.to, null, 'origin/main'), least: 10 },
  discard: { work: (moves, id) => moves.discard(id, DIRTY), least: 10 },
};
for (const [name, { prepare = () => {}, work, least }] of Object.entries(WORK)) {
  test(`a ${name} that breaks off at any step is finished by the next engine, or never began`, { timeout: 600_000 }, async () => {
    const start = join(room, `${name}-start`);
    copy(template, start);
    prepare(start);
    const whole = join(room, `${name}-whole`);
    copy(start, whole);
    const { count } = (await withMoves(whole, (moves, id) => withFaults({}, () => work(moves, id)))).faults;
    const [before, after] = [bytes(start), bytes(whole)];
    expect(after).not.toEqual(before);
    const outcomes = { before: 0, after: 0 };
    const seen = new Set<string>();
    await forEach(count, async (at) => {
      const place = join(room, `${name}-${at}`);
      const home = join(room, `${name}-home-${at}`);
      copy(start, place);
      await withMoves(place, (moves, id) => withFaults({ at }, () => work(moves, id).catch(() => {})), home);
      const own = join(place, '.git');
      const state = JSON.stringify([filesOf(place), Object.keys(filesOf(own)).filter((one) => /puffin|lock|HEAD/.test(one)), readFileSync(join(own, 'HEAD'), 'utf8'), readFileSync(join(own, 'index')).toString('latin1')]);
      if (!seen.has(state)) {
        seen.add(state);
        // A crash leaves its lock with the number of a process that is gone. Here that is this one, and it holds none.
        await withMoves(place, (_, __, store) => Promise.resolve(expect(store.settings('moving:'), `step ${at}`).toEqual([])), home);
        const now = bytes(place);
        const isBefore = JSON.stringify(now) === JSON.stringify(before);
        if (!isBefore) expect(now, `step ${at}`).toEqual(after);
        outcomes[isBefore ? 'before' : 'after']++;
        // Every version of every file is somewhere.
        const everything = JSON.stringify([filesOf(place), existsSync(join(home, 'kept')) ? filesOf(join(home, 'kept')) : {}]);
        for (const mine of ['mine 2\\n', 'KEY=1\\n', 'built\\n']) expect(everything, `step ${at}`).toContain(mine);
      }
      for (const one of [place, home]) rmSync(one, { recursive: true, force: true });
    });
    expect([seen.size, outcomes.before, outcomes.after].every((one, index) => one >= [least, 1, 3][index]!), JSON.stringify([seen.size, outcomes])).toBe(true);
  });

  test(`a ${name} that meets a full disk at any step changes nothing, or is whole`, { timeout: 600_000 }, async () => {
    const start = join(room, `${name}-full`);
    copy(template, start);
    prepare(start);
    const before = bytes(start);
    const whole = join(room, `${name}-full-whole`);
    copy(start, whole);
    const { count } = (await withMoves(whole, (moves, id) => withFaults({}, () => work(moves, id)))).faults;
    const after = bytes(whole);
    const SOME = 3;
    await forEach(Math.floor(count / SOME), async (number) => {
      const at = number * SOME;
      const place = join(room, `${name}-full-${at}`);
      copy(start, place);
      const { result } = await withMoves(place, (moves, id) => withFaults({ at, isCrash: false }, () => problemOf(work(moves, id))));
      expect(withoutFolders(bytes(place)), `step ${at}`).toEqual(withoutFolders(result ? before : after));
      if (result) expect(result.message, `step ${at}`).toMatch(/Nothing was changed|no room/);
      rmSync(place, { recursive: true });
    });
  });
}

test('what was discarded comes back byte for byte, with what was staged, and never over something new', async () => {
  writeFileSync(join(folder, 'mine-unstaged.txt'), Buffer.from([0xff, 0, 13, 10, 10]), { mode: 0o755 });
  const before = bytes();
  await withMoves(folder, async (moves, id) => {
    const { undo, saved } = await moves.discard(id, DIRTY);
    expect(saved).toEqual([]);
    expect(git('status', '--short')).toBe('');
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe('KEY=1\n');
    write('mine-new.txt', 'another\n');
    const now = bytes();
    expect((await problemOf(moves.bringBack(id, undo)))?.message).toMatch(/mine-new\.txt .*Nothing was changed\.$/);
    expect(bytes()).toEqual(now);
    rmSync(join(folder, 'mine-new.txt'));
    await moves.bringBack(id, undo);
    expect(bytes()).toEqual(before);
    // Twice changes nothing more, and only a few files leave the others.
    expect(await problemOf(moves.bringBack(id, undo))).toBeNull();
    expect(bytes()).toEqual(before);
    await moves.discard(id, ['mine-both.txt']);
    expect(git('diff', '--name-only', 'HEAD').split('\n')).toEqual(['mine-deleted.txt', 'mine-staged.txt', 'mine-unstaged.txt']);
    expect((await problemOf(moves.bringBack(id, 'other')))?.message).toBe('Puffin does not have this any more.');
  });
});

test('what a program saves in the same moment as a discard is not lost', async () => {
  const file = openSync(join(folder, 'mine-new.txt'), 'a');
  let isDone = false;
  await withMoves(folder, async (moves, id) => {
    const { result } = await withFaults({ onStep: () => {
      if (isDone || existsSync(join(folder, 'mine-new.txt'))) return;
      isDone = true;
      writeSync(file, 'the last line\n');
    } }, () => problemOf(moves.discard(id, ['mine-new.txt'])));
    closeSync(file);
    expect([isDone, result?.message]).toEqual([true, expect.stringContaining('Nothing was changed.')]);
    expect(readFileSync(join(folder, 'mine-new.txt'), 'utf8')).toBe('mine\nthe last line\n');
  });
});

test('files that the user changes after they were looked at are in the way', async () => {
  const entry = (path: string, text: string) => ({ path, from: { mode: '100644', oid: git('rev-parse', `:${path}`) }, to: { mode: '100644', oid: git('rev-parse', `HEAD:${text}`) } });
  const given: Take = take({ to: commits.from, branch: '', of: 'x', files: { changes: [entry('mine-staged.txt', 'mine-staged.txt')], now: { 'mine-staged.txt': 'something else' } } });
  expect((await problemOf(checkTake({ ...given, branch: 'main' })))?.message).toContain('You are changing mine-staged.txt yourself');
});

test('the steps of a branch switch can be undone by themselves', async () => {
  git('branch', 'other', commits.to);
  const before = bytes();
  const given = take({ switchTo: 'other' });
  await doTake(given);
  expect(await stateOfTake(given)).toBe('done');
  await doTake(undoing(given));
  expect([await stateOfTake(given), bytes()]).toEqual(['before', before]);
});

const commitIn = (text: string, path: string) => {
  write(path, text);
  git('add', path);
  git('commit', '-qm', `add ${path}`, '--author=Else <else@example.com>');
};
test('both sides have new commits: it asks how, and refuses the same lines without touching a file', async () => {
  // Only main, without what the user is doing.
  const clean = join(room, 'clean');
  git('clone', '-q', folder, clean);
  setFolder(clean);
  onTestFinished(() => rmSync(join(room, 'project'), { recursive: true }));
  git('config', 'user.name', 'Ada');
  git('config', 'user.email', 'ada@example.com');
  git('switch', '-qc', 'theirs');
  commitIn('theirs\n', 'theirs.txt');
  commitIn('same\n', 'same.txt');
  const theirs = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  commitIn('mine\n', 'mine.txt');
  commitIn('same\n', 'same.txt');
  commitIn('last\n', 'last.txt');
  write('dirty.txt', 'not yet\n');
  const mine = git('rev-parse', 'HEAD');
  await withMoves(clean, async (moves, id) => {
    expect((await problemOf(moves.goTo(id, theirs, null, 'origin/main')))?.problem.code).toBe('diverged');
    await moves.goTo(id, theirs, 'merge', 'origin/main');
    expect([git('show', '-s', '--format=%s|%an|%P'), git('status', '--short')]).toEqual([`Merge origin/main into main|Ada|${mine} ${theirs}`, '?? dirty.txt']);
    git('reset', '-q', '--hard', mine);
    await moves.goTo(id, theirs, 'rebase', 'origin/main');
    expect(git('log', '--format=%s|%an|%cn', `${theirs}..HEAD`).split('\n')).toEqual(['add last.txt|Else|Ada', 'add mine.txt|Else|Ada']);
    expect([git('merge-base', theirs, 'HEAD'), git('status', '--short'), statSync(join(clean, 'dirty.txt')).size]).toEqual([theirs, '?? dirty.txt', 8]);

    git('reset', '-q', '--hard', mine);
    commitIn('ours\n', 'theirs.txt');
    const before = bytes();
    for (const how of ['merge', 'rebase'] as const) {
      expect((await problemOf(moves.goTo(id, theirs, how, 'origin/main')))?.problem, how).toMatchObject({ code: 'conflict', message: 'Both sides changed the same lines in theirs.txt. Nothing was changed.' });
      expect(bytes()).toEqual(before);
    }
  });
});

test('a filter of the repository itself is not started, and nothing is written without it', async () => {
  write('.gitattributes', '*.txt filter=own\n');
  git('add', '.gitattributes');
  git('commit', '-qm', 'attributes');
  git('config', 'filter.own.smudge', `touch '${join(room, 'ran')}'; cat`);
  git('config', 'filter.own.clean', 'cat');
  await withMoves(folder, async (moves, id) => {
    expect((await problemOf(moves.discard(id, ['mine-unstaged.txt'])))?.message).toContain('goes through a filter of this repository, “own”');
  });
  expect([existsSync(join(room, 'ran')), readFileSync(join(folder, 'mine-unstaged.txt'), 'utf8')]).toEqual([false, 'mine\n']);
});
