import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { someSteps, stepsOf } from './steps.ts';
import { acceptIn, AFTER, BEFORE, clone, forAll, git, homes, idOf, NAMES, NEW, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';

// One Accept for two repositories, after a crash or a fault at its steps.

/** What a crash would leave behind, before every step of one Accept. The same state twice is kept once. */
let chosen: number[];
async function findCrashes(home: string) {
  const found = new Map<string, string>();
  await acceptIn(home, Infinity, (store) => {
    const state = JSON.stringify([store.jobs(), resultIn(store).state, ...NAMES.map((name) => {
      const git = join(home, name, '.git');
      const text = (path: string) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null);
      const copied = join(home, 'copies/c', name);
      return [...['a.txt', 'new.txt', 'gone.txt', '.git/index', '.git/index.lock', '.git/refs/heads/main'].map((file) => text(join(home, name, file))), existsSync(join(git, 'puffin-accept')) && readdirSync(join(git, 'puffin-accept'), { recursive: true }), ...['a.txt', 'new.txt', 'gone.txt'].map((file) => text(join(copied, file)))];
    })]);
    if (found.has(state)) return;
    const kept = `${home}-crash-${found.size}`;
    found.set(state, kept);
    if ((found.size - 1) % homes.length === homes.indexOf(home)) clone(home, kept); // Its paths only hold in this home.
  });
  expect(placesIn(home)).toEqual([AFTER, AFTER]);
  return found.size;
}

// What the user does after the crash, before Puffin starts again. Each returns what may not get lost, by its path.
type Edit = (home: string) => Record<string, string>;
const EDITS = {
  'changes a file in the first': (home: string) => edit(home, ['api/a.txt']),
  'changes a file in the second': (home: string) => edit(home, ['web/a.txt']),
  'changes a file in both': (home: string) => edit(home, ['api/a.txt', 'web/a.txt']),
  'makes a file where the agent has a new one': (home: string) => (existsSync(join(home, 'web/new.txt')) ? {} : edit(home, ['web/new.txt'])),
  'deletes the lock and commits in the first': (home: string) => {
    rmSync(join(home, 'api/.git/index.lock'), { force: true });
    writeFileSync(join(home, 'api/own.txt'), 'mine\n');
    git(join(home, 'api'), 'add', 'own.txt');
    git(join(home, 'api'), 'commit', '-qm', 'my own', '--', 'own.txt');
    return { 'api/own.txt': 'mine\n' };
  },
} satisfies Record<string, Edit>;
function edit(home: string, paths: string[]) {
  return Object.fromEntries(paths.map((path) => {
    const text = `${existsSync(join(home, path)) ? readFileSync(join(home, path), 'utf8') : ''}the user\n`;
    writeFileSync(join(home, path), text);
    return [path, text];
  }));
}

useHomes(async () => {
  const counts = await Promise.all(homes.map(findCrashes));
  expect(new Set(counts).size).toBe(1);
  const last = counts[0]! - 1;
  expect(last).toBeGreaterThan(20);
  // All that a crash can leave behind are known by now. A few that differ, unless all are asked for.
  chosen = process.env.PUFFIN_EVERY_STEP ? Array.from({ length: last + 1 }, (_, index) => index) : [0, 0.25, 0.5, 0.75, 1].map((part) => Math.round(part * last));
}, 4);

test('after a crash at any step, the next start finishes it in both, or it never began', { timeout: 1_800_000 }, async () => {
    const ends = await forAll(chosen.length, async (home, index) => {
      const at = chosen[index]!;
      reset(home, `${home}-crash-${at}`);
      const { store, results } = open(home);
      await results.start();
      const result = resultIn(store);
      const places = placesIn(home);
      expect(store.jobs(), `step ${at}`).toEqual([]);
      if (result.state === 'accepted') {
        expect(places, `step ${at}`).toEqual([AFTER, AFTER]);
        expect(result.repositories.map(({ accepted }) => accepted?.commit)).toEqual(NAMES.map((name) => git(join(home, name), 'rev-parse', 'main')));
        for (const { worktree } of store.chat('c')!.repositories) expect([git(worktree!.top, 'status', '--porcelain'), git(worktree!.top, 'log', '-1', '--format=%s')]).toEqual(['', 'The work']);
      } else expect([result.state, ...places], `step ${at}`).toEqual(['open', BEFORE, BEFORE]);
      store.close();
      return result.state;
    });
    expect(new Set(ends)).toEqual(new Set(['open', 'accepted']));
  });

test.each(Object.keys(EDITS) as (keyof typeof EDITS)[])('when the user %s after a crash, nothing is lost and no repository is left broken', { timeout: 1_800_000 }, async (what) => {
      const change: Edit = EDITS[what];
      const ends = await forAll(chosen.length, async (home, index) => {
        const at = chosen[index]!;
        reset(home, `${home}-crash-${at}`);
        const theirs = change(home);
        const { store, results } = open(home);
        await results.start();
        const kept = () => Object.entries(theirs).forEach(([path, text]) => expect(readFileSync(join(home, path), 'utf8'), `${path}, step ${at}`).toBe(text));
        kept();
        const { state, repositories, problem } = resultIn(store);
        for (const [index, name] of NAMES.entries()) {
          const where = `${name}, step ${at}: ${state}, ${problem?.message}`;
          const folder = join(home, name);
          expect(readdirSync(join(folder, '.git')).filter((one) => /lock$|puffin-accept$/.test(one)), where).toEqual([]);
          const hasWork = git(folder, 'log', '--format=%s').split('\n').includes('The work');
          expect(hasWork, where).toBe(repositories[index]!.accepted !== null);
          // Without edits in it, all of the work is there or nothing. When it is half there, the user is told where.
          const isEdited = Object.keys(theirs).some((path) => path.startsWith(name));
          const files = [['a.txt', NEW], ['new.txt', 'new\n'], ['gone.txt', null]].filter(([path]) => !(`${name}/${path}` in theirs)).map(([path, text]) => (existsSync(join(folder, path!)) ? readFileSync(join(folder, path!), 'utf8') : null) === text);
          const isWhole = files.every((one) => one === hasWork);
          if (!isEdited) expect(isWhole, where).toBe(true);
          if (!isWhole) expect(problem?.message, where).toContain(folder);
        }
        if (state === 'accepted') expect(repositories.every(({ accepted }) => accepted)).toBe(true);
        if (state === 'open') expect(repositories.some(({ accepted }) => accepted)).toBe(false);
        // The user puts their change away, and accepts what is left.
        if (state !== 'accepted') {
          for (const path of Object.keys(theirs)) {
            const folder = join(home, path.split('/')[0]!);
            const name = path.slice(path.indexOf('/') + 1);
            if (name === 'own.txt') continue;
            rmSync(join(folder, name));
            if (name !== 'new.txt') git(folder, 'checkout', '-q', 'HEAD', '--', name);
            if (problem?.message.includes(folder)) git(folder, 'checkout', '-q', 'HEAD', '--', 'a.txt', 'gone.txt');
            if (problem?.message.includes(folder)) rmSync(join(folder, 'new.txt'), { force: true });
          }
          await results.accept(idOf(resultIn(store)));
          expect(resultIn(store).state, `step ${at}`).toBe('accepted');
          expect(NAMES.map((name) => git(join(home, name), 'show', 'main:a.txt')), `step ${at}`).toEqual([NEW.trimEnd(), NEW.trimEnd()]);
        }
        expect(store.jobs().filter(({ kind }) => kind !== 'late'), `step ${at}`).toEqual([]); // It still looks what was saved at the last moment.
        store.close();
        return state;
      });
      expect(new Set(ends).size).toBeGreaterThan(1);
});

test('a fault at any step leaves both as they were, or both done', { timeout: 1_800_000 }, async () => {
  reset(homes[0]!);
  const first = open(homes[0]!);
  const names = await stepsOf(() => first.results.accept(idOf(resultIn(first.store))));
  first.store.close();
  expect(placesIn(homes[0]!)).toEqual([AFTER, AFTER]);
  const faults = someSteps(names);
  const ends = await forAll(faults.length, async (home, index) => {
    const at = faults[index]!;
    reset(home);
    await acceptIn(home, at);
    const { store, results } = open(home);
    await results.start();
    const [one, two] = placesIn(home);
    expect(two, `step ${at}`).toEqual(one);
    expect([BEFORE, AFTER]).toContainEqual(one);
    const { state } = resultIn(store);
    expect(state, `step ${at}`).toBe(one!.count === 2 ? 'accepted' : 'open');
    store.close();
    return state;
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'accepted']));
});
