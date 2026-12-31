import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { oneStep, someSteps, stepsOf, withFaults } from './steps.ts';
import { Results } from '../src/engine/results.ts';
import type { Store } from '../src/engine/store.ts';
import { AFTER, BEFORE, forAll, homes, idOf, NAMES, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';

// An Accept for two repositories that a crash broke off, and that the next engine could not finish yet. The user goes on with something else.

const turnOf = (store: Store) => store.turns('c')[0]!;
/** Everything that changes a result or a copy, and is not that Accept. It is refused, in one place. */
const REFUSED: Record<string, (results: Results, store: Store) => Promise<unknown>> = {
  update: (results, store) => results.update(idOf(resultIn(store))),
  lookAgain: (results, store) => results.lookAgain(idOf(resultIn(store))),
  throwAway: (results, store) => results.throwAway(idOf(resultIn(store))),
  bringBack: (results, store) => {
    store.putItem({ ...resultIn(store), canBringBack: true });
    return results.bringBack(idOf(resultIn(store)));
  },
  rewind: (results, store) => results.rewind('c', turnOf(store), () => {}),
  undoRewind: (results, store) => {
    store.putChat({ ...store.chat('c')!, rewoundAt: 5 });
    return results.undoRewind('c', () => {});
  },
  chooseBranch: (results, store) => results.chooseBranch('c', store.chat('c')!.repositories.map(({ repositoryId }) => ({ repositoryId, branch: null }))),
  withCommand: (results) => results.withCommand('c', { plugin: 'p', text: 'true' }, () => Promise.resolve({ answer: null, changed: null })),
};
/** What only looks, belongs to an Accept or to a turn, or is a part of the others. */
const OTHERS = ['constructor', 'nameBranch', 'isTesting', 'start', 'show', 'putKept', 'clashIn', 'isBehind', 'setSeen', 'tellUnseen', 'tellWhere', 'markUnseen', 'troubleOf', 'subjectFor', 'test', 'putTests', 'testsOver', 'isTestingCard', 'finishAccepts', 'endTests', 'goOn', 'diff', 'accept', 'checkWish', 'saveLate', 'settle', 'refresh', 'change', 'toShow', 'putCard', 'isPut', 'carryOut', 'showAgain', 'hasHidden', 'tellHidden', 'tellCommand', 'markSaid', 'leftIn', 'addStep', 'last', 'open', 'find', 'findOpen'];

useHomes(undefined, 4);

test('an action that is new has to say here whether it is refused', () => {
  expect(Object.getOwnPropertyNames(Results.prototype).sort()).toEqual([...Object.keys(REFUSED), ...OTHERS].sort());
});

/** What git or the user would trip over. */
const leftIn = (home: string) => NAMES.flatMap((name) => readdirSync(join(home, name, '.git')).filter((file) => file === 'index.lock' || file.startsWith('puffin-')));

async function breakOff(home: string, at: number) {
  reset(home);
  const { store, results } = open(home);
  await withFaults({ at }, () => results.accept(idOf(resultIn(store))).catch(() => {}));
  const isBegun = store.jobs().some(({ kind }) => kind === 'accept');
  store.close();
  return isBegun;
}

async function stepsOfAccept(home: string) {
  reset(home);
  const { store, results } = open(home);
  const names = await stepsOf(() => results.accept(idOf(resultIn(store))));
  store.close();
  return names;
}

/** At the steps of an Accept that `choose` takes. */
async function atSteps(work: (home: string, where: string) => Promise<string>, choose = someSteps) {
  const names = await stepsOfAccept(homes[0]!);
  const chosen = choose(names);
  return forAll(chosen.length, async (home, index) => ((await breakOff(home, chosen[index]!)) ? work(home, `step ${chosen[index]} of ${names.length}`) : 'not begun'));
}

test.each(Object.keys(REFUSED))('%s waits until that Accept is finished', { timeout: 600_000 }, async (name) => {
  // By default right after the first branch moved: it is begun, and not finished.
  const ends = await atSteps(async (home, where) => {
    const { store, results } = open(home);
    const chat = store.chat('c')!;
    const outcome = await REFUSED[name]!(results, store).then(() => null, (error: unknown) => error as Error);
    const isRefused = outcome?.message.startsWith('An Accept of this is not finished yet') ?? false;
    if (!isRefused) {
      // Then nothing of it is in a folder, and nothing comes there later.
      expect(placesIn(home), where).toEqual([BEFORE, BEFORE]);
      store.close();
      return 'done';
    }
    expect(resultIn(store).state, where).toBe('open');
    expect(store.turns('c'), where).toHaveLength(1);
    store.putChat({ ...store.chat('c')!, rewoundAt: chat.rewoundAt });
    store.close();
    const next = open(home);
    await next.results.start();
    expect([placesIn(home), resultIn(next.store).state], where).toEqual([[AFTER, AFTER], 'accepted']);
    expect(leftIn(home), where).toEqual([]);
    next.store.close();
    return 'refused';
  }, oneStep);
  expect(ends).toContain('refused');
});

test('a message finishes it first, and the card says so', { timeout: 600_000 }, async () => {
  const ends = await atSteps(async (home, where) => {
    const { store, results } = open(home);
    await results.finishAccepts('c');
    const { state } = resultIn(store);
    expect(placesIn(home), where).toEqual(state === 'accepted' ? [AFTER, AFTER] : [BEFORE, BEFORE]);
    // The turn after it changes nothing.
    await results.show({ ...turnOf(store), id: 't2', number: 2 }, { messages: new Map(), branch: null }, (item) => store.putItem({ id: 'r2', chatId: 'c', turnId: 't', number: 2, createdAt: 2, ...item }));
    expect([resultIn(store).state, store.item('r2')], where).toEqual([state, undefined]);
    store.close();
    return state;
  });
  expect(new Set(ends)).toEqual(new Set(['not begun', 'open', 'accepted']));
});

test('when the card made way for another, what is there is accepted, and nothing stays behind in git', { timeout: 600_000 }, async () => {
  const ends = await atSteps(async (home, where) => {
    const { store } = open(home);
    store.putItem({ ...resultIn(store), state: 'replaced' });
    store.close();
    const next = open(home);
    await next.results.start();
    expect(leftIn(home), where).toEqual([]);
    expect(next.store.jobs().filter(({ kind }) => kind === 'accept'), where).toEqual([]);
    const { state } = resultIn(next.store);
    if (placesIn(home).every(({ count }) => count === 2)) expect(state, where).toBe('accepted');
    next.store.close();
    return state;
  });
  expect(ends).toContain('accepted');
});

test('a start clears what Accepts left in git, but not while git is busy, and nothing of others', { timeout: 60_000 }, async () => {
  const home = homes[0]!;
  reset(home);
  const inGit = (...path: string[]) => join(home, 'api/.git', ...path);
  const make = (path: string, text = '') => {
    mkdirSync(dirname(inGit(path)), { recursive: true });
    writeFileSync(inGit(path), text);
  };
  make('puffin-accept/new/a.txt', 'made by git\n');
  make('puffin-prepared-0123abcd/by', JSON.stringify({ pid: 999_999, started: 'long ago' }));
  make('puffin-prepared-0123abcd/new/a.txt');
  make('puffin-notes/mine.txt', 'of the user\n');
  // This one still says what is half done.
  make('../../web/.git/puffin-accept/index', 'x');
  make('../../web/.git/puffin-accept/list', JSON.stringify({ branch: 'main', from: 'a', to: 'b', steps: [] }));
  const left = () => readdirSync(inGit()).filter((name) => name.startsWith('puffin-') || name === 'index.lock').sort();
  const start = async () => {
    const { store, results, copies } = open(home);
    await results.start();
    await copies.cleared;
    store.close();
  };
  make('index.lock');
  await start();
  expect(left()).toEqual(['index.lock', 'puffin-accept', 'puffin-notes', 'puffin-prepared-0123abcd']);
  rmSync(inGit('index.lock'));
  await start();
  expect(left()).toEqual(['puffin-notes']);
  expect(readdirSync(join(home, 'web/.git/puffin-accept')).sort()).toEqual(['index', 'list']);
});
