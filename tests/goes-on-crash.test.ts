import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { someSteps, stepsOf, withFaults } from './steps.ts';
import { acceptedOnce, copiesIn, FIRST, lastResult, nextTurn, placesTo, targetsIn, type Opened } from './goes-on.ts';
import { clone, forAll, git, homes, idOf, NAMES, NEW, OLD, open, reset, useHomes } from './two-homes.ts';

// Choosing another branch breaks off, at every step of it.

const choose = (one: Opened, branch: string | null) => one.results.chooseBranch('c', placesTo(one, branch));
let steps: string[];
useHomes(async () => {
  await Promise.all(homes.map(async (home) => {
    const one = await acceptedOnce(home);
    await nextTurn(one, (copy) => writeFileSync(join(copy, 'second.txt'), 'second\n'));
    one.store.close();
    clone(home, `${home}-ready`);
  }));
  const one = open(homes[0]!);
  steps = await stepsOf(() => choose(one, null));
  one.store.close();
}, 4);

for (const isCrash of [true, false]) {
  test(`${isCrash ? 'a crash' : 'a fault'} at any step leaves the copies and the chat on the same branch, with the work`, { timeout: 600_000 }, async () => {
    expect(steps.length).toBeGreaterThan(5);
    const chosen = someSteps(steps);
    const ends = await forAll(chosen.length, async (home, index) => {
      const at = chosen[index]!;
      const where = `step ${at}`;
      reset(home, `${home}-ready`);
      const first = open(home);
      await withFaults({ at, isCrash }, () => choose(first, null).catch(() => {}));
      first.store.close();
      const one = open(home);
      await one.results.start();
      const [target] = targetsIn(one);
      expect(targetsIn(one), where).toEqual([target, target]);
      for (const copy of copiesIn(one)) expect([readFileSync(join(copy, 'a.txt'), 'utf8'), existsSync(join(copy, 'second.txt'))], where).toEqual([target === 'main' ? OLD : NEW, true]);
      expect(lastResult(one).repositories.map(({ files }) => files.map(({ path }) => path)), where).toEqual([['second.txt'], ['second.txt']]);
      // The files were put, and only the look at them failed: the card says so, and a click brings it up to date.
      if (!isCrash && lastResult(one).problem) {
        expect(lastResult(one).problem, where).toMatchObject({ code: 'outdated' });
        expect(await one.results.update(idOf(lastResult(one))), where).toBeNull();
        expect(lastResult(one).problem, where).toBeNull();
      }
      if (target !== 'main') expect(await choose(one, null), where).toEqual([]);
      await one.results.accept({ ...idOf(lastResult(one)), newBranch: 'fix/two' });
      for (const name of NAMES) expect(git(join(home, name), 'diff', '--name-only', 'main', 'fix/two'), where).toBe('second.txt');
      one.store.close();
      return target!;
    });
    expect(new Set(ends)).toEqual(new Set(['main', FIRST]));
  });
}
