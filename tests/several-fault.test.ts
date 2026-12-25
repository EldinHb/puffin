import { expect, test } from 'vitest';
import { acceptIn, AFTER, BEFORE, forAll, homes, open, placesIn, reset, resultIn, useHomes } from './two-homes.ts';

// One Accept for two repositories, with a fault at every step of it.

useHomes();

// In parts, each with its own time: a busy computer makes all of it slow.
const PARTS = 4;
test.each(Array.from({ length: PARTS }, (_, part) => part))('a fault at any step leaves both as they were, or both done, part %i', { timeout: 1_800_000 }, async (part) => {
  reset(homes[0]!);
  const count = await acceptIn(homes[0]!);
  expect(placesIn(homes[0]!)).toEqual([AFTER, AFTER]);
  const ends = await forAll(Math.ceil((count - part) / PARTS), async (home, index) => {
    const at = index * PARTS + part + 1;
    reset(home);
    await acceptIn(home, at);
    const { store, results } = open(home);
    await results.start();
    const [first, second] = placesIn(home);
    expect(second, `step ${at}`).toEqual(first);
    expect([BEFORE, AFTER]).toContainEqual(first);
    const { state } = resultIn(store);
    expect(state, `step ${at}`).toBe(first!.count === 2 ? 'accepted' : 'open');
    store.close();
    return state;
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'accepted']));
});
