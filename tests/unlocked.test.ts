import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withFaults } from './steps.ts';
import { toProblem, type Problem } from '../src/protocol/index.ts';
import { forAll, git, homes, idOf, open, reset, resultIn, useHomes } from './two-homes.ts';

// Someone deletes git's lock during an Accept, as git tells people to do, and commits at once.

useHomes();

test('a commit of the user at any step after the lock was deleted: what Puffin says about the branch is true', { timeout: 480_000 }, async () => {
  const api = () => join(homes[0]!, 'api');
  const accept = async (home: string, at: number) => {
    const { store, results } = open(home);
    const place = join(home, 'api');
    let [step, isDone] = [0, false];
    const onStep = () => {
      if (++step < at || isDone || !existsSync(join(place, '.git/index.lock'))) return;
      isDone = true;
      rmSync(join(place, '.git/index.lock'));
      git(place, 'commit', '-qm', 'mine');
    };
    const { result: thrown } = await withFaults({ onStep }, () => results.accept(idOf(resultIn(store))).then(() => null, toProblem));
    const { state, problem } = resultIn(store);
    store.close();
    return { step, isDone, state, problem: thrown ?? problem };
  };
  reset(homes[0]!);
  const { step: count } = await accept(homes[0]!, Infinity);
  expect(git(api(), 'log', '-1', '--format=%s')).toBe('The work');
  // Only from where the branch moves on it is different, so it looks at a part of the steps.
  const EVERY = 7;
  const ends = await forAll(Math.ceil(count / EVERY), async (home, index) => {
    const at = index * EVERY + 1;
    reset(home);
    const { isDone, state, problem } = await accept(home, at);
    const place = join(home, 'api');
    const subjects = git(place, 'log', '--format=%s', 'main').split('\n');
    const hasWork = git(place, 'ls-tree', '--name-only', 'main').split('\n').includes('new.txt');
    const about = `step ${at}: ${state}, ${subjects.join(', ')}, ${problem?.message}`;
    expect(subjects.includes('mine'), about).toBe(isDone);
    expect(state, about).toBe(hasWork ? 'accepted' : 'open');
    if (hasWork || !subjects.includes('The work')) return state;
    const { message, fix } = problem as Problem;
    expect(message, about).toBe('Accept was broken off, because something else used git here at the same moment, or deleted its lock. main got a commit with this work, but your own commit came right after it and leaves the work out again.');
    expect(fix).toContain('Accept again.');
    const { store, results } = open(home);
    await results.accept(idOf(resultIn(store)));
    expect([resultIn(store).state, git(place, 'ls-tree', '--name-only', 'main').split('\n')], about).toEqual(['accepted', ['a.txt', 'mine.txt', 'new.txt', 'staged.txt']]);
    store.close();
    return 'left out';
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'left out', 'accepted']));
});
