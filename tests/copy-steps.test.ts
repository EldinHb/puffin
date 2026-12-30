import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { ResultItem, Turn, Worktree } from '../src/protocol/index.ts';
import type { Results } from '../src/engine/results.ts';
import type { Store } from '../src/engine/store.ts';
import { lastSteps, someSteps, withFaults } from './steps.ts';
import { clone, forAll, git, homes, idOf, NAMES, OLD, NEW, open, reset, useHomes } from './two-homes.ts';

// A rewind, its undo, throwing away, Bring back and bringing up to date, for two repositories, broken off
// at any step of it and at any call of git. The chat, the card and the copies say the same after that, or
// the card says that it does not have everything.

const last = (store: Store) => store.lastItems('c').findLast((item): item is ResultItem => item.kind === 'result');
const turnTwo = (store: Store) => store.turns('c').find(({ number }) => number === 2)!;
const card = (store: Store) => idOf(last(store)!);
const isMarked = (store: Store) => last(store)?.problem?.code === 'outdated';

const rewind = (results: Results, store: Store) => results.rewind('c', turnTwo(store), () => {});
const throwAway = (results: Results, store: Store) => results.throwAway(card(store));
const change = (home: string, name: string, file: string, text: string) => {
  writeFileSync(join(home, name, file), text);
  git(join(home, name), 'commit', '-qm', 'newer', '--', file);
};

/** What each needs before it, and what it does. */
const ACTIONS: Record<string, { before: (home: string, results: Results, store: Store) => unknown; act: (results: Results, store: Store) => Promise<unknown>; done: string }> = {
  rewind: { before: () => {}, act: rewind, done: 'one turn, open' },
  'undoing a rewind': { before: (_, results, store) => rewind(results, store), act: (results) => results.undoRewind('c', () => {}), done: 'two turns, open' },
  'throwing away': { before: () => {}, act: throwAway, done: 'two turns, thrown-away' },
  'Bring back': { before: (_, results, store) => throwAway(results, store), act: (results, store) => results.bringBack(card(store)), done: 'two turns, open' },
  'bringing up to date': {
    // In the first it clashes, and in the other it does not.
    before: (home) => {
      change(home, 'api', 'a.txt', 'one\nof the user\n');
      change(home, 'web', 'mine.txt', 'newer\n');
    },
    act: (results, store) => results.update(card(store)),
    done: 'two turns, open, newer',
  },
};

/** With a second turn, after which the card has the work of both. */
async function addTurn(home: string) {
  const { store, copies, results } = open(home);
  const turn: Turn = { ...store.turns('c')[0]!, id: 't2', number: 2, checkpointId: 't2' };
  store.putTurn(turn);
  store.keepSession(turn.id, 'c');
  await copies.begin(store.chat('c')!, turn);
  for (const { worktree } of store.chat('c')!.repositories) writeFileSync(join(worktree!.folder, 'two.txt'), 'two\n');
  await results.show(turn, { messages: new Map(), branch: null }, (item) => store.putItem({ id: 'r2', chatId: 'c', turnId: 't2', number: 2, createdAt: 2, ...item }));
  expect(last(store)).toMatchObject({ id: 'r2', state: 'open', problem: null });
  store.close();
}

/** What the copy differs in from the branch that it is on now, looked up with git itself. */
function changesIn(home: string, name: string, copy: string) {
  const base = git(join(home, name), 'merge-base', git(copy, 'rev-parse', 'HEAD'), 'main');
  return [...new Set([...git(copy, 'diff', '--name-only', base).split('\n'), ...git(copy, 'ls-files', '--others', '--exclude-standard').split('\n')])].filter(Boolean).sort();
}

/** One that is gone is made again, as the next message does. */
async function withCopies({ store, copies }: ReturnType<typeof open>) {
  for (const { repositoryId, worktree } of store.chat('c')!.repositories) {
    if (copies.isThere(worktree!)) continue;
    const put = (made: Worktree) => store.putChat({ ...store.chat('c')!, repositories: store.chat('c')!.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, worktree: made } : one)) });
    const made = await copies.create(store.chat('c')!, store.repository(repositoryId)!, new AbortController().signal);
    put(made);
    await copies.refill(store.chat('c')!, repositoryId);
    put({ ...made, isReady: true });
  }
}

/** Where the chat is. Throws when a copy is not there too, unless the card says so. */
function look(home: string, store: Store, about: string, mayBeMarked: boolean) {
  const chat = store.chat('c')!;
  const count = store.turns('c').length;
  const result = last(store)!;
  expect(count === 2 || chat.rewoundAt !== null, about).toBe(true);
  const where = `${count === 2 ? 'two turns' : 'one turn'}, ${result.state}`;
  if (mayBeMarked && (isMarked(store) || store.turns('c').at(-1)!.isUnseen)) return where;
  expect(result.problem === null || result.problem.message.includes('clash') || result.problem.message.includes('conflict'), `${about}: ${result.problem?.message}`).toBe(true);
  if (chat.repositories.some(({ worktree }) => !existsSync(worktree!.top))) return where;
  const isNewer = chat.repositories.map(({ worktree }, index) => {
    const name = NAMES[index]!;
    const copy = worktree!.top;
    const read = (file: string) => (existsSync(join(copy, file)) ? readFileSync(join(copy, file), 'utf8') : null);
    const isGone = result.state === 'thrown-away';
    expect([read('new.txt'), read('gone.txt'), read('two.txt')], `${about}, ${name}`).toEqual(isGone ? [null, 'x\n', null] : ['new\n', null, count === 2 ? 'two\n' : null]);
    const hasMarkers = read('a.txt')!.includes('<<<<<<<');
    if (!hasMarkers) expect(read('a.txt'), `${about}, ${name}`).toBe(isGone ? OLD : NEW);
    if (!isGone) {
      const shown = result.repositories.find((one) => one.repositoryId === chat.repositories[index]!.repositoryId)!;
      expect(shown.files.map(({ path }) => path).sort(), `${about}, ${name}`).toEqual(changesIn(home, name, copy));
      expect(shown.clashes ?? [], `${about}, ${name}`).toEqual(hasMarkers ? ['a.txt'] : []);
    }
    return git(copy, 'rev-parse', 'HEAD') === git(join(home, name), 'rev-parse', 'main') && Number(git(copy, 'rev-list', '--count', 'HEAD')) === 2;
  });
  expect(new Set(isNewer).size, `${about}: both the same`).toBe(1);
  return isNewer[0] ? `${where}, newer` : where;
}

/** A few steps that differ in kind: see someSteps. With PUFFIN_EVERY_STEP=0/4 every one of the first of four parts, which takes a long time. */
const EVERY_STEP = process.env.PUFFIN_EVERY_STEP;
const [PART, PARTS] = (EVERY_STEP?.includes('/') ? EVERY_STEP : '0/1').split('/').map(Number) as [number, number];
/** Broken off by a crash, by a fault that is over right after it, and by one that stays. */
const HOW = { 'a crash': { isCrash: true }, 'one fault': { isCrash: false }, 'a fault that stays': { isCrash: false, isAlways: true } };

/** A fault at a step goes the same way as a crash there, so two steps are enough: in the middle, and after the point of no return. */
const fewOf = (steps: number[]) => [steps[1]!, steps.at(-2)!];

/** Calls of git that change nothing: a crash before one leaves what a crash before the next step leaves. */
const READS = ['rev-parse', 'config', 'ls-files', 'diff', 'diff-index', 'diff-tree', 'merge-base', 'status', 'cat-file', 'rev-list', 'for-each-ref', 'show', 'ls-tree', 'symbolic-ref', 'check-ignore', 'log'].map((command) => `git ${command}`);

useHomes(async () => {
  await Promise.all(homes.map(async (home) => {
    await addTurn(home);
    clone(home, `${home}-two`);
  }));
}, 4);

describe.each(Object.keys(ACTIONS))('%s', (name) => {
  const { before, act, done } = ACTIONS[name]!;
  const from = (home: string) => `${home}-${Object.keys(ACTIONS).indexOf(name)}`;
  const prepare = async (home: string) => {
    if (existsSync(from(home))) return;
    reset(home, `${home}-two`);
    const { store, results } = open(home);
    await before(home, results, store);
    store.close();
    clone(home, from(home));
  };
  const run = async (home: string, given: Parameters<typeof withFaults>[0]) => {
    reset(home, from(home));
    const { store, results } = open(home);
    const names: string[] = [];
    const onStep = (name: string) => void (name.startsWith('after ') || names.push(name));
    const { faults } = await withFaults({ isEveryGit: true, onStep, mayMiss: true, ...given }, () => act(results, store).catch(() => {}));
    return { store, results, faults, names };
  };

  test.each(Object.keys(HOW))('%s at any step of it', { timeout: 1_800_000 }, async (how) => {
    await Promise.all(homes.map(prepare));
    const whole = await run(homes[0]!, {});
    expect(look(homes[0]!, whole.store, 'without a fault', false)).toBe(done);
    whole.store.close();
    const chosen = EVERY_STEP ? whole.names.map((_, index) => index + 1).filter((at) => (at - 1) % PARTS === PART) : how === 'a crash' ? someSteps(whole.names) : fewOf(someSteps(whole.names));
    const ends = await forAll(chosen.length, async (home, index) => {
      // Git needs a few calls more or less each time. When there were fewer than this, it breaks off at the last one of those.
      const tried = async (at: number): ReturnType<typeof run> => {
        const one = await run(home, { at, ...HOW[how as keyof typeof HOW] });
        if (one.faults.count >= at) return one;
        one.store.close();
        return tried(one.faults.count);
      };
      const { store, results, faults } = await tried(chosen[index]!);
      const about = `step ${faults.at} of ${whole.faults.count}`;
      const kind = `${about} (${faults.kind})`;
      // When nothing can be written any more, the card cannot say it either. Then it cannot be accepted.
      const isUnsaid = faults.isAlways && faults.kind === 'store' && !isMarked(store) && store.jobs().some((job) => job.kind === 'look');
      if (isUnsaid && last(store)!.state === 'open') await expect(results.accept(card(store)), kind).rejects.toMatchObject({ problem: { code: 'outdated' } });
      const first = faults.isCrash || isUnsaid ? null : look(home, store, kind, true);
      store.close();
      // The next engine, in which nothing is wrong.
      const next = open(home);
      await next.results.start();
      await withCopies(next);
      const then = look(home, next.store, `${kind}, next engine`, true);
      if (first) expect(then.replace(', newer', ''), kind).toBe(first.replace(', newer', ''));
      if (isMarked(next.store) && last(next.store)?.state === 'open') await next.results.update(card(next.store));
      const end = look(home, next.store, `${kind}, in the end`, false);
      next.store.close();
      return end;
    });
    expect(ends).toContain(done);
  });
});

test('a crash at the end of a look does not make the next one say that there is nothing new', { timeout: 600_000 }, async () => {
  // Nobody could look at the second turn, so the card of the first one does not have its work. Then the third is rewound.
  // Each home its own, because the records have the folders in them.
  const prepare = async (home: string) => {
    reset(home);
    const { store, copies, results } = open(home);
    for (const number of [2, 3]) {
      const turn: Turn = { ...store.turns('c')[0]!, id: `t${number}`, number, checkpointId: `t${number}` };
      store.putTurn(turn);
      store.keepSession(turn.id, 'c');
      await copies.begin(store.chat('c')!, turn);
      for (const { worktree } of store.chat('c')!.repositories) writeFileSync(join(worktree!.folder, number === 2 ? 'two.txt' : 'three.txt'), 'more\n');
      const show = () => results.show(turn, { messages: new Map(), branch: null }, (item) => store.putItem({ id: `r${number}`, chatId: 'c', turnId: turn.id, number, createdAt: number, ...item }));
      if (number === 3) await show();
      else {
        // It looks once more when git fails for no known reason, and that fails too.
        await expect(withFaults({ at: 1, isCrash: false, isEveryGit: true, isAlways: true }, show)).rejects.toThrow();
        store.putTurn({ ...turn, isUnseen: true });
        results.tellUnseen('c');
      }
    }
    store.close();
    clone(home, `${home}-unseen`);
  };
  await Promise.all(homes.map(prepare));
  const act = async (home: string, given: Parameters<typeof withFaults>[0]) => {
    reset(home, `${home}-unseen`);
    const engine = open(home);
    const onStep = (name: string) => void (name.startsWith('after ') || names.push(name));
    const { faults } = await withFaults({ isEveryGit: true, onStep, ...given }, () => engine.results.rewind('c', engine.store.turns('c')[2]!, () => {}).catch(() => {}));
    engine.store.close();
    return faults.count;
  };
  const names: string[] = [];
  const whole = await act(homes[0]!, {});
  const lefts = lastSteps(names, READS);
  await forAll(lefts.length, async (home, index) => {
    const left = lefts[index]!;
    let count = whole;
    let at = count - left;
    // Git needs a few calls more or less each time. A run that ended before the step proves nothing, so it is done again.
    for (let seen = await act(home, { at, mayMiss: true }); seen < at; seen = await act(home, { at, mayMiss: true })) {
      count = seen;
      at = count - left;
    }
    const next = open(home);
    await next.results.start();
    const card = last(next.store)!;
    expect([card.id, card.problem], `step ${at} of ${count}`).toEqual(['r', null]);
    for (const [index, { files }] of card.repositories.entries()) {
      const name = NAMES[index]!;
      expect(files.map(({ path }) => path), `step ${at} of ${count}, ${name}`).toEqual(changesIn(home, name, next.store.chat('c')!.repositories[index]!.worktree!.top));
      expect(files.map(({ path }) => path)).toContain('two.txt');
    }
    next.store.close();
    return card.id;
  });
});
