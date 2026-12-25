import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { cases, contentsOf, isLoose, namesIn, projectWith, room } from './names.ts';
import { bytes, withMoves } from './moves.ts';
import { copy, gitIn, problemOf, write } from './take-project.ts';

// Where Accept once lost something, for what the user does in the Git view: another branch, a pull and discarding.

const DEAD = JSON.stringify({ pid: 99_998, started: 'long ago' });
const other = (place: string, commit: string) => void gitIn(place)('branch', 'other', commit);

describe.runIf(isLoose)('names that only differ in capitals or accents', () => {
  for (const [index, [what, [before, after]]] of Object.entries(cases).entries()) {
    test(`${what}: with another branch and back, a pull, and a discard and back`, async () => {
      const { repository: place, from, to } = projectWith(`moves-${index}`, before, after);
      const git = gitIn(place);
      other(place, to);
      const isAt = (files: typeof before) => expect([namesIn(place), contentsOf(place, files), git('status', '--porcelain')]).toEqual([Object.keys(files).sort(), files, '']);
      await withMoves(place, async (moves, id) => {
        await moves.switchTo(id, 'other');
        isAt(after);
        await moves.switchTo(id, 'main');
        isAt(before);
        await moves.goTo(id, to, null, 'origin/main');
        isAt(after);
        // Now the user has the old names staged, with other content in one of them.
        git('read-tree', '-u', '--reset', from);
        git('update-ref', 'refs/heads/main', to);
        const [name] = Object.keys(before);
        write(name!, 'mine\n', place);
        const mine = { ...before, [name!]: 'mine\n' };
        const { undo } = await moves.discard(id, [...new Set([...Object.keys(before), ...Object.keys(after)])]);
        isAt(after);
        await moves.bringBack(id, undo);
        expect([namesIn(place), contentsOf(place, mine)]).toEqual([Object.keys(mine).sort(), mine]);
      });
    });
  }

  test('another branch that breaks off at any step is finished by the next engine, or never began', { timeout: 600_000 }, async () => {
    const before = { 'Src/in/a.txt': 'a\n', Foo: 'A\n', bar: 'B\n' };
    const after = { 'src/in/a.txt': 'new\n', foo: 'B\n', bar: 'A\n' };
    const start = projectWith('moves-steps', before, after);
    other(start.repository, start.to);
    const whole = join(room, 'moves-steps-whole');
    copy(start.repository, whole);
    const { count } = (await withMoves(whole, (moves, id) => withFaults({}, () => moves.switchTo(id, 'other')))).faults;
    const ends = new Set<string>();
    await forEach(Math.ceil(count / 2), async (number) => {
      const [place, home] = [join(room, `moves-steps-${number}`), join(room, `moves-steps-home-${number}`)];
      copy(start.repository, place);
      await withMoves(place, (moves, id) => withFaults({ at: number * 2 + 1, mayMiss: number * 2 + 1 > count }, () => moves.switchTo(id, 'other').catch(() => {})), home);
      await withMoves(place, () => Promise.resolve(), home);
      const branch = gitIn(place)('symbolic-ref', '--short', 'HEAD');
      const files = branch === 'other' ? after : before;
      expect([contentsOf(place, files), gitIn(place)('status', '--porcelain')], `step ${number * 2 + 1}`).toEqual([files, '']);
      ends.add(branch);
      for (const one of [place, home]) rmSync(one, { recursive: true, force: true });
    });
    expect([...ends].sort()).toEqual(['main', 'other']);
  });
});

const [before, after] = [{ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'the work\n', 'b.txt': 'the work\n' }];

test('files with skip-worktree or assume-unchanged get the content of another branch and of a pull, and keep their mark', async () => {
  const { repository: place, to } = projectWith('moves-marks', before, after);
  const git = gitIn(place);
  other(place, to);
  git('update-index', '--skip-worktree', 'a.txt');
  git('update-index', '--assume-unchanged', 'b.txt');
  await withMoves(place, async (moves, id) => {
    for (const [go, files] of [[() => moves.switchTo(id, 'other'), after], [() => moves.switchTo(id, 'main'), before], [() => moves.goTo(id, to, null, 'origin/main'), after]] as const) {
      await go();
      expect([contentsOf(place, files), git('ls-files', '-v')]).toEqual([files, 'S a.txt\nh b.txt']);
    }
  });
});

test('a change of the user behind such a mark is named, and stays', async () => {
  for (const flag of ['--skip-worktree', '--assume-unchanged']) {
    const { repository: place, to } = projectWith(`moves-marks-mine${flag}`, before, after);
    other(place, to);
    gitIn(place)('update-index', flag, 'a.txt');
    write('a.txt', 'mine\n', place);
    const was = bytes(place);
    await withMoves(place, async (moves, id) => {
      for (const go of [() => moves.switchTo(id, 'other'), () => moves.goTo(id, to, null, 'origin/main')]) expect((await problemOf(go()))?.message, flag).toBe('You are changing a.txt yourself. Nothing was changed.');
    });
    expect(bytes(place)).toEqual(was);
  }
});

test('a remote branch that was rewritten is not taken for newer commits', async () => {
  const { repository: place, from, to } = projectWith('moves-rewritten', before, after);
  const git = gitIn(place);
  git('reset', '-q', '--hard', to);
  // The others put something else in the place of the commit that the user has.
  const rewritten = git('commit-tree', `${from}^{tree}`, '-p', from, '-m', 'rewritten');
  const was = bytes(place);
  await withMoves(place, async (moves, id) => {
    expect((await problemOf(moves.goTo(id, rewritten, null, 'origin/main')))?.message).toBe('main and origin/main both have new commits.');
  });
  expect(bytes(place)).toEqual(was);
});

for (const what of ['switch', 'pull', 'discard'] as const) {
  const start = () => {
    const { repository: place, to } = projectWith(`moves-lock-${what}`, before, after);
    other(place, to);
    write('mine.txt', 'mine\n', place);
    if (what === 'discard') write('a.txt', 'mine\n', place);
    return { place, to };
  };

  test(`a ${what} takes over the lock of a dead engine, once, and never that of git itself`, async () => {
    const { place, to } = start();
    const lock = join(place, '.git/index.lock');
    const work = () => withMoves<unknown>(place, (moves, id) => (what === 'switch' ? moves.switchTo(id, 'other') : what === 'pull' ? moves.goTo(id, to, null, 'origin/main') : moves.discard(id, ['a.txt'])));
    const was = bytes(place);
    writeFileSync(lock, '');
    expect((await problemOf(work()))?.message).toContain('Another git command is busy');
    rmSync(lock);
    expect(bytes(place)).toEqual(was);
    writeFileSync(lock, DEAD);
    // Of engines with data of their own.
    const ends = await Promise.all([1, 2, 3, 4].map(() => problemOf(work())));
    expect(ends.filter((one) => one === null).length).toBeGreaterThan(0);
    expect([existsSync(lock), readFileSync(join(place, 'mine.txt'), 'utf8'), readFileSync(join(place, 'a.txt'), 'utf8')]).toEqual([false, 'mine\n', what === 'discard' ? 'a\n' : 'the work\n']);
    rmSync(place, { recursive: true });
  });

  test(`when someone deletes the lock during a ${what}, what they stage then stays, or the ${what} undoes itself`, { timeout: 600_000 }, async () => {
    const { place: template, to } = start();
    const work = (place: string, onStep: () => void) => withMoves(place, (moves, id) => withFaults({ onStep }, () => problemOf((what === 'switch' ? moves.switchTo(id, 'other') : what === 'pull' ? moves.goTo(id, to, null, 'origin/main') : moves.discard(id, ['a.txt'])))));
    const whole = join(room, `moves-unlocked-${what}`);
    copy(template, whole);
    const index = () => readFileSync(join(whole, '.git/index')).toString('latin1');
    const first = index();
    let [count, last] = [0, 0];
    await work(whole, () => {
      count++;
      if (!last && index() !== first) last = count - 1; // Between the last look at the lock and the new index only a test gets in between.
    });
    const ends = new Set<string>();
    await forEach(Math.ceil(count / 4), async (number) => {
      const at = number * 4 + 1;
      const place = join(room, `moves-unlocked-${what}-${at}`);
      copy(template, place);
      let [step, isDeleted] = [0, false];
      const { result } = await work(place, () => {
        if (++step < at || step === last || isDeleted || !existsSync(join(place, '.git/index.lock'))) return;
        isDeleted = true;
        rmSync(join(place, '.git/index.lock'));
        write('staged-now.txt', 'just staged\n', place);
        gitIn(place)('add', 'staged-now.txt');
      });
      if (isDeleted) expect(gitIn(place)('show', ':staged-now.txt'), `step ${at}`).toBe('just staged');
      expect(readFileSync(join(place, 'a.txt'), 'utf8'), `step ${at}`).toBe(what === 'discard' ? (result ? 'mine\n' : 'a\n') : result ? 'a\n' : 'the work\n');
      expect([existsSync(join(place, '.git/index.lock')), readFileSync(join(place, 'mine.txt'), 'utf8')]).toEqual([false, 'mine\n']);
      ends.add(`${isDeleted} ${result ? 'refused' : 'done'}`);
      rmSync(place, { recursive: true });
    });
    if (what !== 'discard') expect(ends).toContain('true refused');
  });
}
