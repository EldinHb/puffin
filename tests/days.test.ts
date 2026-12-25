import { expect, test } from 'vitest';
import { countDays } from '../src/engine/days.ts';

// The days that count for what Puffin keeps.

const HOUR = 60 * 60 * 1000;
function counter() {
  const settings = new Map<string, string>();
  const store = { setting: (name: string) => settings.get(name) ?? null, setSetting: (name: string, value: string) => void settings.set(name, value) };
  const now = { at: 1_000_000 * HOUR, up: 5 * HOUR, boot: 'one' };
  return { now, count: () => countDays(store, { ...now }).count };
}

test('a day counts once, also when the engine looks every hour', () => {
  const { now, count } = counter();
  for (let hour = 0; hour < 24 * 10; hour++) {
    count();
    now.at += HOUR;
    now.up += HOUR;
  }
  expect(count()).toBeGreaterThanOrEqual(10);
  expect(count()).toBeLessThanOrEqual(12);
});

test('three weeks away are one day, with the computer off or asleep', () => {
  const { now, count } = counter();
  count();
  Object.assign(now, { at: now.at + 21 * 24 * HOUR, up: HOUR, boot: 'two' });
  expect([count(), count()]).toEqual([1, 1]);
  Object.assign(now, { at: now.at + 21 * 24 * HOUR, up: now.up + 21 * 24 * HOUR });
  expect([count(), count()]).toEqual([2, 2]);
});

test('a clock that jumps does not count, and one that went back does not stop the count', () => {
  const { now, count } = counter();
  count();
  now.at += 1000 * 24 * HOUR;
  expect(count()).toBe(0);
  now.at -= 3000 * 24 * HOUR;
  expect(count()).toBe(0);
  Object.assign(now, { up: 0, boot: 'two' });
  expect(count()).toBe(0);
  Object.assign(now, { at: now.at + 24 * HOUR, boot: 'three' });
  expect(count()).toBe(1);
});
