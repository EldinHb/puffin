import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { withFaults } from './steps.ts';
import { acceptIn, AFTER, BEFORE, forAll, git, homes, idOf, NAMES, NEW, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';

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
/** Of an Accept into the branch of the user, which writes in the folder too. */
let plainSteps: number;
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
  reset(home);
  plainSteps = await acceptIn(home);
});

const PARTS = 4;
for (const isCrash of [true, false]) {
  test.each(Array.from({ length: PARTS }, (_, part) => part))(`${isCrash ? 'a crash' : 'a fault'} at any step leaves the branch in both or in none, and nothing else of the user changes, part %i`, { timeout: 600_000 }, async (part) => {
    const ends = await forAll(Math.ceil((steps - part) / PARTS), async (home, count) => {
      const index = count * PARTS + part;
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

test('a name that one of them cannot have changes nothing in any, and the result can still be accepted', { timeout: 120_000 }, async () => {
  await forAll(1, async (home) => {
    reset(home);
    git(join(home, 'web'), 'branch', 'taken');
    git(join(home, 'web'), 'branch', 'caf\u00e9');
    const api = join(home, 'api');
    git(api, 'tag', 'v1');
    git(api, 'update-ref', 'refs/remotes/origin/dev', 'main');
    git(api, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/dev');
    const mine = mineIn(home);
    const { store, results } = open(home);
    for (const [name, why] of [['taken', /^web: There is a branch taken already\./], ['cafe\u0301', /^web: There is a branch caf\u00e9 already\./], ['caf\u00e9', /^web: There is a branch caf\u00e9 already\./], ['Taken', /taken already, and git cannot have Taken beside it/], ['taken/more', /cannot have taken\/more beside it/], ['main', /^api: There is a branch main already/], ...['@', 'head', 'HEAD', 'Orig_Head', 'FETCH_HEAD', 'refs/heads/main', 'heads/main', 'tags/x', 'stash', 'v1', 'V1', 'origin', 'origin/dev', 'a'.repeat(40)].map((name) => [name, /^api: Git reads “.*” as something else\./] as const), ['no spaces', /cannot have a branch with the name/], ['-d', /cannot have a branch/], ['@{-1}', /cannot have a branch/], ['a..b', /cannot have a branch/]] as const) {
      await expect(results.accept({ ...idOf(resultIn(store)), newBranch: name }), name).rejects.toMatchObject({ problem: { code: 'invalid', message: expect.stringMatching(why) as string } });
    }
    expect([mineIn(home), branchesIn(home), store.jobs()]).toEqual([mine, ['main', 'caf\u00e9\nmain\ntaken'], []]);
    expect(resultIn(store)).toMatchObject({ state: 'open', problem: null }); // A wrong name says nothing about the work.
    await results.accept(idOf(resultIn(store)));
    expect(placesIn(home)).toEqual([AFTER, AFTER]);
    store.close();
    return '';
  });
});

test('one name is suggested for all, which none of them has', async () => {
  await forAll(1, async (home) => {
    reset(home);
    const { store, results } = open(home);
    store.putItem({ ...resultIn(store), branch: 'fix/frost' });
    expect(await results.nameBranch(idOf(resultIn(store)))).toBe('fix/frost');
    git(join(home, 'web'), 'branch', 'fix/frost');
    git(join(home, 'api'), 'branch', 'fix/frost-2');
    const name = await results.nameBranch(idOf(resultIn(store)));
    expect(name).toBe('fix/frost-3');
    await results.accept({ ...idOf(resultIn(store)), newBranch: name });
    expect(resultIn(store)).toMatchObject({ state: 'accepted', repositories: NAMES.map(() => ({ accepted: { branch: name } })) });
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

test('the rest of a result goes where the first part went, and another wish is refused', async () => {
  await forAll(1, async (home) => {
    for (const isNewBranch of [false, true]) {
      reset(home);
      const { store, results } = open(home);
      // The first is accepted, and the second is not.
      const api = join(home, 'api');
      const before = resultIn(store);
      const branch = isNewBranch ? NAME : 'main';
      const [first, second] = before.repositories;
      const accepted = { commit: git(api, 'rev-parse', 'main'), branch, isNewBranch, newer: 0, isElsewhere: false, saved: [] };
      store.putItem({ ...before, state: 'partly-accepted', repositories: [{ ...first!, accepted }, second!], problem: { code: 'cannot-accept', message: 'Broken off.', fix: null } });
      const [mine, branches] = [mineIn(home), branchesIn(home)];
      const [wrong, right] = isNewBranch ? [[undefined, 'other', 'main'], NAME] : [[NAME, 'main'], undefined];
      for (const newBranch of wrong) {
        await expect(results.accept({ ...idOf(before), newBranch }), String(newBranch)).rejects.toMatchObject({ problem: { code: 'invalid', message: expect.stringContaining(`api is in ${isNewBranch ? 'the new branch ' : ''}${branch} already`) as string } });
      }
      expect([mineIn(home), branchesIn(home), store.jobs(), resultIn(store).state]).toEqual([mine, branches, [], 'partly-accepted']);
      await results.accept({ ...idOf(before), newBranch: right });
      expect(resultIn(store)).toMatchObject({ state: 'accepted', repositories: [{ accepted: { branch } }, { accepted: { branch, isNewBranch } }] });
      if (isNewBranch) expect([mineIn(home), git(join(home, 'web'), 'show', `${NAME}:a.txt`)]).toEqual([mine, NEW.trimEnd()]);
      else expect([placesIn(home)[1], branchesIn(home)]).toEqual([AFTER, branches]);
      store.close();
    }
    return '';
  });
});

// In parts, so that they can go side by side.
test.each(Array.from({ length: PARTS }, (_, part) => part))('what is half done after a crash is finished as it was asked then, and another wish is done or refused, part %i', { timeout: 600_000 }, async (part) => {
  const wishes = [{ newBranch: NAME }, {}, { messages: 'Other words' }] as const;
  const ends = await forAll(Math.ceil((steps * 2 - part) / PARTS), async (home, count) => {
    const index = count * PARTS + part;
    // Now one wish after the other, now the other way round.
    const isOther = index % 2 === 1;
    const at = 1 + Math.floor((Math.floor(index / 2) * (isOther ? plainSteps : steps)) / steps);
    const [asked, next] = isOther ? [wishes[1], wishes[index % 4 === 1 ? 0 : 2]] : [wishes[0], wishes[1]];
    reset(home);
    const first = open(home);
    const given = (wish: { newBranch?: string; messages?: string }) => ({
      ...idOf(resultIn(first.store)),
      ...(wish.newBranch && { newBranch: wish.newBranch }),
      ...(wish.messages && { messages: resultIn(first.store).repositories.map(({ repositoryId }) => ({ repositoryId, message: wish.messages! })) }),
    });
    const [before, after] = [given(asked), given(next)];
    await withFaults({ at, isCrash: true }, () => first.results.accept(before).catch(() => {}));
    first.store.close();
    const { store, results } = open(home); // Without start(), as after a repository was away then.
    const where = `step ${at}, ${JSON.stringify([asked, next])}`;
    if (resultIn(store).state === 'accepted') return store.close(), 'accepted';
    const isRefused = await results.accept(after).then(() => false, (error: unknown) => {
      expect(error, where).toMatchObject({ problem: { code: 'cannot-accept', message: expect.stringContaining('half done') as string } });
      return true;
    });
    if (isRefused) await results.accept(before);
    const done = isRefused ? asked : next;
    expect(resultIn(store).state, where).toBe('accepted');
    const isNew = 'newBranch' in done;
    expect(placesIn(home), where).toEqual(Array(2).fill(isNew ? BEFORE : AFTER));
    expect(branchesIn(home), where).toEqual(Array(2).fill(isNew ? `${NAME}\nmain` : 'main'));
    const subject = 'messages' in done ? 'Other words' : 'The work';
    expect(NAMES.map((name) => git(join(home, name), 'log', '-1', '--format=%s', isNew ? NAME : 'main')), where).toEqual([subject, subject]);
    store.close();
    return isRefused ? 'refused' : 'done';
  });
  expect(new Set(ends)).toContain('refused');
  expect(new Set(ends)).toContain('done');
});

test('a message for what is not in the result, or is accepted already, is refused', async () => {
  await forAll(1, async (home) => {
    reset(home);
    const { store, results } = open(home);
    const mine = mineIn(home);
    const [first] = resultIn(store).repositories;
    const accept = (repositoryId: string) => results.accept({ ...idOf(resultIn(store)), messages: [{ repositoryId, message: 'Words' }] });
    await expect(accept('other')).rejects.toMatchObject({ problem: { code: 'not-found' } });
    store.putItem({ ...resultIn(store), state: 'partly-accepted', repositories: resultIn(store).repositories.map((one) => (one === first || one.repositoryId === first!.repositoryId ? { ...one, accepted: { commit: 'x', branch: 'main', newer: 0, isElsewhere: false, saved: [] } } : one)) });
    await expect(accept(first!.repositoryId)).rejects.toMatchObject({ problem: { code: 'invalid', message: expect.stringContaining('api') as string } });
    expect(mineIn(home)).toEqual(mine);
    store.close();
    return '';
  });
});

test('a branch that the user made at the same commit is theirs: it stays, and is not taken for ours', async () => {
  await forAll(1, async (home) => {
    reset(home);
    const mine = mineIn(home);
    const { store, results } = open(home);
    // What Puffin plans for the second is known by then, and the user has the same name at that very commit.
    let theirs: string | null = null;
    await withFaults({ onStep: () => {
      const job = store.jobs().find((one) => one.kind === 'accept');
      if (theirs || job?.kind !== 'accept') return;
      const { to } = job.takes[1]!;
      git(join(home, 'web'), 'branch', NAME, to);
      theirs = to;
    } }, () => expect(results.accept({ ...idOf(resultIn(store)), newBranch: NAME })).rejects.toMatchObject({ problem: { message: expect.stringContaining(`There is a branch ${NAME} already`) as string } }));
    expect([mineIn(home), branchesIn(home)]).toEqual([mine, ['main', `${NAME}\nmain`]]);
    expect(git(join(home, 'web'), 'rev-parse', NAME)).toBe(theirs);
    expect(resultIn(store).state).toBe('open');
    store.close();
    return '';
  });
});

test('after the user moved a made branch back, the next new branch says what is so and what to do', async () => {
  await forAll(1, async (home) => {
    reset(home);
    const { store, copies, results } = open(home);
    await results.accept({ ...idOf(resultIn(store)), newBranch: NAME });
    for (const name of NAMES) git(join(home, name), 'branch', '-qf', NAME, 'main');
    // The chat goes on.
    const chat = store.chat('c')!;
    const turn = { ...store.lastTurn('c')!, id: 't2', number: 2, checkpointId: 't2' };
    store.putTurn(turn);
    await copies.begin(chat, turn);
    writeFileSync(join(chat.repositories[0]!.worktree!.folder, 'later.txt'), 'later\n');
    await results.show(turn, { messages: new Map(), branch: null }, (item) => store.putItem({ id: 'r2', chatId: 'c', turnId: 't2', number: 9, createdAt: 9, ...item }));
    const next = () => store.item('r2') as ReturnType<typeof resultIn>;
    await expect(results.accept({ ...idOf(next()), newBranch: 'second', buildsOn: [NAME] })).rejects.toMatchObject({ problem: { code: 'outdated', message: expect.stringContaining(`began on ${NAME}, and ${NAME} does not have all of those commits any more`) as string, fix: expect.stringContaining('accept into the new branch again') as string } });
    await results.update(idOf(next()));
    expect(next().problem).toBeNull();
    await results.accept({ ...idOf(next()), newBranch: 'second', buildsOn: [NAME] });
    expect(git(join(home, 'api'), 'show', 'second:later.txt')).toBe('later');
    expect(git(join(home, 'api'), 'rev-parse', NAME)).toBe(git(join(home, 'api'), 'rev-parse', 'main'));
    store.close();
    return '';
  });
});
