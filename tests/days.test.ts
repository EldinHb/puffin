import { expect, test } from 'vitest';
import { countDays } from '../src/engine/days.ts';
import { daysLeft, stays, type About } from '../src/engine/kept.ts';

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
  expect(count()).toBe(10);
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

test('with Puffin always on, something stays at least 14 whole days, and no later moment is promised', () => {
  for (const begin of [0, 1, 23]) {
    const settings = new Map<string, string>();
    const store = { setting: (name: string) => settings.get(name) ?? null, setSetting: (name: string, value: string) => void settings.set(name, value) };
    const start = Date.now();
    const daysAt = (hour: number) => countDays(store, { at: start + hour * HOUR, up: hour * HOUR, boot: 'one' });
    for (let hour = 0; hour < begin; hour++) daysAt(hour);
    const days = daysAt(begin);
    const about = { isKnown: true, keptAt: start, seen: { [days.id]: days.count } } as unknown as About;
    const said = stays(about, days);
    expect(said.daysLeft).toBe(14);
    let hour = begin;
    while (daysLeft(about, daysAt(hour)) !== 0) hour++;
    expect(hour - begin).toBeGreaterThanOrEqual(14 * 24);
    expect(hour - begin).toBeLessThanOrEqual(15 * 24);
    expect(Math.abs(said.until! - Date.now() - (hour - begin) * HOUR)).toBeLessThan(HOUR);
  }
});
