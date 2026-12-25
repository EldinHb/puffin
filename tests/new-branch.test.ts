import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withFaults } from './steps.ts';
import { AFTER, forAll, git, homes, idOf, NAMES, NEW, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';

// Accept into a new branch, in two repositories, for a pull request. The branch, files and index of the
// user stay as they are, whatever happens.

const NAME = 'fix/frost';
/** Everything of the user, without what is hidden. */
const mineIn = (home: string) => {
  const places = placesIn(home);
  return NAMES.map((name, index) => ({ ...places[index], head: git(join(home, name), 'symbolic-ref', 'HEAD'), main: git(join(home, name), 'rev-parse', 'main'), status: git(join(home, name), 'status', '--porcelain=v2') }));
};
const branchesIn = (home: string) => NAMES.map((name) => git(join(home, name), 'for-each-ref', '--format=%(refname:short)', 'refs/heads'));
const workIn = (home: string) => NAMES.map((name) => git(join(home, name), 'show', `${NAME}:a.txt`));

let steps: number;
useHomes(async () => {
  const home = homes[0]!;
  const mine = mineIn(home);
  const { store, results } = open(home);
  const { faults } = await withFaults({}, () => results.accept({ ...idOf(resultIn(store)), newBranch: NAME }));
  steps = faults.count;
  expect(resultIn(store)).toMatchObject({ state: 'accepted', repositories: NAMES.map((name) => ({ accepted: { branch: NAME, isNewBranch: true, isElsewhere: false, newer: 0, commit: git(join(home, name), 'rev-parse', NAME) } })) });
  expect(mineIn(home)).toEqual(mine);
  expect(workIn(home)).toEqual([NEW.trimEnd(), NEW.trimEnd()]);
  // What the chat does next belongs on that branch.
  expect(store.chat('c')!.repositories.map(({ worktree }) => worktree!.target)).toEqual([NAME, NAME]);
  expect(store.jobs()).toEqual([]);
  // It cannot also go to the branch of the user.
  await expect(results.accept(idOf(resultIn(store)))).rejects.toThrow();
  store.close();
});

for (const isCrash of [true, false]) {
  test(`${isCrash ? 'a crash' : 'a fault'} at any step leaves the branch in both or in none, and nothing else of the user changes`, { timeout: 600_000 }, async () => {
    const ends = await forAll(steps, async (home, index) => {
      reset(home);
      const mine = mineIn(home);
      const where = `step ${index + 1}`;
      const first = open(home);
      await withFaults({ at: index + 1, isCrash }, () => first.results.accept({ ...idOf(resultIn(first.store)), newBranch: NAME }).catch(() => {}));
      first.store.close();
      const { store, results } = open(home);
      await results.start();
      expect(mineIn(home), where).toEqual(mine);
      const { state } = resultIn(store);
      expect(branchesIn(home), where).toEqual(Array(2).fill(state === 'accepted' ? `${NAME}\nmain` : 'main'));
      expect(store.jobs().filter(({ kind }) => kind !== 'accept'), where).toEqual([]);
      if (state !== 'accepted') await results.accept({ ...idOf(resultIn(store)), newBranch: NAME });
      expect([resultIn(store).state, workIn(home)], where).toEqual(['accepted', [NEW.trimEnd(), NEW.trimEnd()]]);
      expect(mineIn(home), where).toEqual(mine);
      store.close();
      return state;
    });
    expect(new Set(ends)).toEqual(new Set(['open', 'accepted']));
  });
}

test('a name that one of them cannot have changes nothing in any, and the result can still be accepted', async () => {
  await forAll(1, async (home) => {
    reset(home);
    git(join(home, 'web'), 'branch', 'taken');
    const mine = mineIn(home);
    const { store, results } = open(home);
    for (const [name, why] of [['taken', /^web: There is a branch taken already\./], ['Taken', /taken already, and git cannot have Taken beside it/], ['taken/more', /cannot have taken\/more beside it/], ['main', /^api: There is a branch main already/], ['no spaces', /cannot have a branch with the name/], ['-d', /cannot have a branch/], ['a..b', /cannot have a branch/]] as const) {
      await expect(results.accept({ ...idOf(resultIn(store)), newBranch: name }), name).rejects.toMatchObject({ problem: { code: 'invalid', message: expect.stringMatching(why) as string } });
    }
    expect([mineIn(home), branchesIn(home), store.jobs()]).toEqual([mine, ['main', 'main\ntaken'], []]);
    expect(resultIn(store)).toMatchObject({ state: 'open', problem: null }); // A wrong name says nothing about the work.
    await results.accept(idOf(resultIn(store)));
    expect(placesIn(home)).toEqual([AFTER, AFTER]);
    store.close();
    return '';
  });
});

test('when somebody makes that branch in the second one at the same moment, the first one loses it again and theirs stays', async () => {
  await forAll(1, async (home) => {
    reset(home);
    const mine = mineIn(home);
    const { store, results } = open(home);
    const web = join(home, 'web');
    let isMade = false;
    await withFaults({ onStep: () => {
      if (isMade || !git(join(home, 'api'), 'branch', '--list', NAME)) return;
      isMade = true;
      git(web, 'branch', NAME);
    } }, () => expect(results.accept({ ...idOf(resultIn(store)), newBranch: NAME })).rejects.toMatchObject({ problem: { code: 'cannot-accept' } }));
    expect([isMade, mineIn(home), branchesIn(home)]).toEqual([true, mine, ['main', `${NAME}\nmain`]]);
    expect(git(web, 'rev-parse', NAME)).toBe(git(web, 'rev-parse', 'main'));
    store.close();
    return '';
  });
});

test('it also goes when the user is on no branch, or their branch is gone; and clashing lines are said', async () => {
  await forAll(1, async (home) => {
    reset(home);
    for (const name of NAMES) {
      git(join(home, name), 'switch', '-q', '--detach');
      git(join(home, name), 'branch', '-qD', 'main');
    }
    const { store, results } = open(home);
    await expect(results.accept(idOf(resultIn(store)))).rejects.toMatchObject({ problem: { fix: expect.stringContaining('Accept into a new branch') as string } });
    await results.accept({ ...idOf(resultIn(store)), newBranch: NAME });
    expect([resultIn(store).state, workIn(home)]).toEqual(['accepted', [NEW.trimEnd(), NEW.trimEnd()]]);
    store.close();

    reset(home);
    const api = join(home, 'api');
    writeFileSync(join(api, 'a.txt'), 'one\nother\n');
    git(api, 'commit', '-qm', 'mine', '--', 'a.txt');
    const next = open(home);
    await expect(next.results.accept({ ...idOf(resultIn(next.store)), newBranch: NAME })).rejects.toMatchObject({ problem: { code: 'conflict' } });
    expect(branchesIn(home)).toEqual(['main', 'main']);
    next.store.close();
    return '';
  });
});
