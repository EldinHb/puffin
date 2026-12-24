import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { acceptIn, AFTER, BEFORE, clone, forAll, git, homes, idOf, NAMES, NEW, OLD, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';

// One Accept for two repositories, after a crash at every step of it.

/** What a crash would leave behind, before every step of one Accept. The same state twice is kept once. */
let crashes: number;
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

useHomes(async () => {
  const counts = await Promise.all(homes.map(findCrashes));
  crashes = counts[0]!;
  expect(new Set(counts).size).toBe(1);
  expect(crashes).toBeGreaterThan(20);
});

test('after a crash at any step, the next start finishes it in both, or it never began', { timeout: 240_000 }, async () => {
  const ends = await forAll(crashes, async (home, at) => {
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

test('when the user changed a file after the crash, it goes back in both, or says which one has it', { timeout: 240_000 }, async () => {
  const ends = await forAll(crashes, async (home, at) => {
    reset(home, `${home}-crash-${at}`);
    const file = join(home, 'web/a.txt');
    const theirs = `${readFileSync(file, 'utf8')}the user\n`;
    writeFileSync(file, theirs);
    const { store, results } = open(home);
    await results.start();
    expect(readFileSync(file, 'utf8'), `step ${at}`).toBe(theirs);
    const { state, repositories, problem } = resultIn(store);
    const counts = NAMES.map((name) => Number(git(join(home, name), 'rev-list', '--count', 'main')));
    expect(repositories.map(({ accepted }) => (accepted ? 2 : 1)), `step ${at}: ${state}`).toEqual(counts);
    if (state === 'partly-accepted') {
      expect(problem!.message).toMatch(/^Accept was broken off, because a\.txt changed since then\. Only api has the work\./);
      expect(counts).toEqual([2, 1]);
    } else expect(counts[0], `step ${at}: ${state}`).toBe(counts[1]);
    // The user takes their change back, and accepts the rest.
    writeFileSync(file, counts[1] === 2 ? NEW : OLD);
    if (state !== 'accepted') await results.accept(idOf(resultIn(store)));
    expect(resultIn(store).state, `step ${at}`).toBe('accepted');
    expect(placesIn(home), `step ${at}: ${state}`).toEqual([AFTER, AFTER]);
    expect(store.jobs()).toEqual([]);
    store.close();
    return state;
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'partly-accepted', 'accepted']));
});
