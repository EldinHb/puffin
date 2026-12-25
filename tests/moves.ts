import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { forEach, isDown, withFaults } from './steps.ts';
import { Moves } from '../src/engine/moves.ts';
import { Queue } from '../src/engine/queue.ts';
import { Store } from '../src/engine/store.ts';
import { all, commits, copy, filesOf, folder, gitIn, problemOf, room, template } from './take-project.ts';

// What is not an Accept but goes with its steps: another branch, a pull, and discarding. The user is in the
// middle of something in `take-project.ts`, and none of that may be lost.

/** A crash can leave a small file for the lock in git's folder, which the next one that locks takes away. */
const leftOf = (place: string) => all(place).left.filter((name) => !name.startsWith('puffin-lock-'));
export const bytes = (place = folder) => ({ ...all(place), left: leftOf(place), index: gitIn(place)('ls-files', '--stage'), head: readFileSync(join(place, '.git/HEAD'), 'utf8'), refs: gitIn(place)('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags') });
/** With a full disk an empty folder can stay, and what was moved away can stay where it is until the next time. Nothing of that is lost. */
const withoutFolders = ({ files, left, ...rest }: ReturnType<typeof bytes>) => ({ ...rest, left: left.filter((name) => name !== 'puffin-accept'), files: Object.fromEntries(Object.entries(files).filter(([name]) => !name.endsWith('/'))) });
/** The discard of everything that the user is doing, but what git ignores. */
export const DIRTY = ['mine-unstaged.txt', 'mine-staged.txt', 'mine-both.txt', 'mine-deleted.txt', 'mine-new.txt'];

const homes: string[] = [];
/** As an engine with this data folder. */
export async function withMoves<T>(place: string, work: (moves: Moves, id: string, store: Store) => Promise<T>, home = join(room, `home-${homes.push('')}`)): Promise<T> {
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

// Each of these breaks off at every step, as with a crash. The next engine finishes it, or it never began.
interface Work {
  prepare?: (place: string) => void;
  work: (moves: Moves, id: string) => Promise<unknown>;
  least: number;
}
const WORK: Record<'switch' | 'pull' | 'discard', Work> = {
  switch: { prepare: (place) => void gitIn(place)('branch', 'other', commits.to), work: (moves, id) => moves.switchTo(id, 'other'), least: 10 },
  pull: { work: (moves, id) => moves.goTo(id, commits.to, null, 'origin/main'), least: 10 },
  discard: { work: (moves, id) => moves.discard(id, DIRTY), least: 10 },
};
/** In a file of its own for each, so that they go side by side. */
export function breakOffEverywhere(name: keyof typeof WORK) {
  const { prepare = () => {}, work, least } = WORK[name];
  test(`a ${name} that breaks off at any step is finished by the next engine, or never began`, { timeout: 1_800_000 }, async () => {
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
      const state = JSON.stringify([filesOf(place), Object.keys(filesOf(own)).filter((one) => /puffin|lock|HEAD/.test(one)).map((one) => one.replace(/(prepared|lock)-[0-9a-f]{8}/, '$1')), readFileSync(join(own, 'HEAD'), 'utf8'), readFileSync(join(own, 'index')).toString('latin1')]);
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

  test(`a ${name} that meets a full disk at any step changes nothing, or is whole`, { timeout: 1_800_000 }, async () => {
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
