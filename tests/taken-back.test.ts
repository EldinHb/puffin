import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { ResultItem, Turn } from '../src/protocol/index.ts';
import type { Results } from '../src/engine/results.ts';
import type { Store } from '../src/engine/store.ts';
import type { Worktrees } from '../src/engine/worktrees.ts';
import { acceptIn, AFTER, BEFORE, forAll, git, homes, idOf, NAMES, OLD, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';
import { withFaults } from './steps.ts';

// After an Accept that did not get everything in, the agent takes work back. Nothing that it took back comes in after that.

useHomes(undefined, 4);

interface Engine { store: Store; copies: Worktrees; results: Results }
const cardsIn = (store: Store) => store.lastItems('c').filter((item): item is ResultItem => item.kind === 'result');
const lastIn = (store: Store) => cardsIn(store).at(-1)!;
const nameOf = (store: Store, id: string) => store.repository(id)!.name;
/** Per repository that is not accepted yet, the files on the card. */
const offered = (store: Store) => Object.fromEntries(lastIn(store).repositories.flatMap(({ repositoryId, files, accepted }) => (accepted ? [] : [[nameOf(store, repositoryId), files.map(({ path }) => path)]])));
const toldIn = (store: Store, id = 'r') => (store.item(id) as ResultItem).repositories.map(({ accepted }) => accepted !== null);
const acceptsIn = (store: Store) => store.jobs().filter(({ kind }) => kind === 'accept');
const saidIn = (store: Store) => store.lastItems('c').flatMap((item) => (item.kind === 'step' ? [item.about ?? ''] : [])).join('\n');
/** What git or the user would trip over. */
const leftIn = (home: string) => NAMES.flatMap((name) => readdirSync(join(home, name, '.git')).filter((file) => file === 'index.lock' || file.startsWith('puffin-')));

/** A turn as the engine does it, in which the agent does this in the copies with these names. */
async function turn({ store, copies, results }: Engine, number: number, work: (copy: string, name: string) => void, beforeShow = () => {}) {
  await results.finishAccepts('c');
  await copies.finishPut(store.chat('c')!);
  const one: Turn = { ...store.turns('c')[0]!, id: `t${number}`, number, checkpointId: `t${number}` };
  store.putTurn(one);
  await copies.begin(store.chat('c')!, one);
  for (const { repositoryId, worktree } of store.chat('c')!.repositories) work(worktree!.folder, nameOf(store, repositoryId));
  beforeShow();
  await results.show(one, new Map(), (item) => store.putItem({ id: `${item.kind}-${store.nextItemNumber('c')}`, chatId: 'c', turnId: one.id, number: store.nextItemNumber('c'), createdAt: number, ...item }));
}
const takeBack = (copy: string) => {
  writeFileSync(join(copy, 'a.txt'), OLD);
  rmSync(join(copy, 'new.txt'), { force: true });
  writeFileSync(join(copy, 'gone.txt'), 'x\n');
};

/** The work is in "api", where the user went on right away. In "web" a file of the user came in the way. */
async function acceptInPart(home: string) {
  reset(home);
  const engine = open(home);
  const [api, web] = NAMES.map((name) => join(home, name)) as [string, string];
  let isDone = false;
  await withFaults({ onStep: () => {
    if (isDone || existsSync(join(api, '.git/index.lock')) || git(api, 'rev-list', '--count', 'main') !== '2' || !existsSync(join(api, 'new.txt'))) return;
    isDone = true;
    git(api, 'update-ref', 'refs/heads/main', git(api, 'commit-tree', '-p', 'main', '-m', 'mine', 'main^{tree}'));
    writeFileSync(join(web, 'new.txt'), 'of the user\n');
  } }, () => engine.results.accept(idOf(resultIn(engine.store))));
  expect([lastIn(engine.store).state, toldIn(engine.store), acceptsIn(engine.store).length]).toEqual(['partly-accepted', [true, false], 1]);
  return { ...engine, web };
}
const webOf = (web: string) => [git(web, 'rev-list', '--count', 'main'), git(web, 'show', 'main:a.txt')];

test('the rest of a partly accepted result that the agent took back cannot be accepted any more', async () => {
  const home = homes[0]!;
  const { web, ...engine } = await acceptInPart(home);
  await turn(engine, 2, (copy, name) => name === 'web' && takeBack(copy));
  rmSync(join(web, 'new.txt')); // Out of the way.
  expect([cardsIn(engine.store).length, lastIn(engine.store).state, toldIn(engine.store), acceptsIn(engine.store)]).toEqual([1, 'replaced', [true, false], []]);
  await expect(engine.results.accept(idOf(lastIn(engine.store)))).rejects.toThrow();
  engine.store.close();
  const next = open(home);
  await next.results.start();
  expect([webOf(web), lastIn(next.store).state, acceptsIn(next.store), leftIn(home)]).toEqual([['1', 'one'], 'replaced', [], []]);
  next.store.close();
});

test('when the agent takes back only a part of the rest, the new result has only what is left', async () => {
  const home = homes[1]!;
  const { web, ...engine } = await acceptInPart(home);
  await turn(engine, 2, (copy, name) => name === 'web' && writeFileSync(join(copy, 'a.txt'), OLD));
  rmSync(join(web, 'new.txt'));
  expect([(engine.store.item('r') as ResultItem).state, lastIn(engine.store).state, offered(engine.store), acceptsIn(engine.store)]).toEqual(['replaced', 'open', { web: ['gone.txt', 'new.txt'] }, []]);
  await engine.results.accept(idOf(lastIn(engine.store)));
  expect([lastIn(engine.store).state, webOf(web), git(web, 'show', '--name-status', '--format=', 'main').split('\n')]).toEqual(['accepted', ['2', 'one'], ['D\tgone.txt', 'A\tnew.txt']]);
  expect(toldIn(engine.store)).toEqual([true, false]);
  engine.store.close();
});

// The steps in parts, so that they can go side by side: with PUFFIN_EVERY_STEP=1/4 the second of four.
const [part = 0, parts = 1] = (process.env.PUFFIN_EVERY_STEP ?? '').split('/').map(Number);

test.each([
  ['is free again at the end of that turn', false],
  ['is still busy then', true],
])('an Accept that waits for a repository is over when the agent takes everything back, and the repository %s', { timeout: 600_000 }, async (_, isStillBusy) => {
  reset(homes[0]!);
  const count = await acceptIn(homes[0]!);
  const isEvery = process.env.PUFFIN_EVERY_STEP !== undefined;
  const steps = Array.from({ length: count }, (__, step) => step + 1).filter((step) => (isEvery ? step % parts === part % parts : step % 12 === 1));
  const ends = await forAll(steps.length, async (home, index) => {
    const at = steps[index]!;
    const where = `step ${at} of ${count}`;
    reset(home);
    const first = open(home);
    await withFaults({ at }, () => first.results.accept(idOf(resultIn(first.store))).catch(() => {}));
    const isBegun = acceptsIn(first.store).length > 0;
    first.store.close();
    if (!isBegun) return 'not begun';
    // The user is busy with git wherever Puffin is not.
    const locks = NAMES.map((name) => join(home, name, '.git/index.lock')).filter((lock) => !existsSync(lock));
    const lock = () => locks.forEach((one) => writeFileSync(one, ''));
    const unlock = () => locks.forEach((one) => rmSync(one, { force: true }));
    lock();
    const engine = open(home);
    await engine.results.start();
    const hasHeard = lastIn(engine.store).state === 'partly-accepted';
    await turn(engine, 2, takeBack, isStillBusy ? undefined : unlock);
    expect((engine.store.item('r') as ResultItem).state, where).not.toBe('open');
    unlock();
    engine.store.close();

    const next = open(home);
    await next.results.start();
    const places = placesIn(home);
    const isIn = places.map((one) => one.count === 2);
    expect(places, where).toEqual(isIn.map((one) => (one ? AFTER : BEFORE)));
    expect([toldIn(next.store), acceptsIn(next.store)], where).toEqual([isIn, []]);
    // What was prepared in a repository that got its work while the user held it goes with the next Accept there.
    const isPrepared = (name: string) => hasHeard && name.startsWith('puffin-prepared-');
    expect(leftIn(home).filter((name) => !isPrepared(name)), where).toEqual([]);
    if (isIn.includes(true) && isIn.includes(false) && !hasHeard) expect(saidIn(next.store), where).toContain(`Only ${NAMES[isIn.indexOf(true)]} has the work`);
    // What came in although the agent took it back, is the next result: taking it out.
    await turn(next, 3, () => {});
    const names = NAMES.filter((__, one) => isIn[one]);
    const last = lastIn(next.store);
    expect(last.state === 'open' ? Object.keys(offered(next.store)) : [], where).toEqual(names);
    if (names.length) {
      await next.results.accept(idOf(last));
      expect([placesIn(home).map(({ files }) => files), leftIn(home)], where).toEqual([[BEFORE.files, BEFORE.files], []]);
    }
    next.store.close();
    return `${isIn.join()}${hasHeard ? ' heard' : ''}`;
  });
  if (!isEvery) expect(ends.some((end) => end.includes('true')) && ends.includes('false,false')).toBe(true);
});
