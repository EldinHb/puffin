import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { Store } from '../src/engine/store.ts';
import { Summaries } from '../src/engine/summaries.ts';
import type { Change, Done } from '../src/protocol/index.ts';

// When it is time for a summary, and what is counted in it. The clock is that of the test.

/** In December, unless it has a month. */
const at = (time: string) => Date.parse(`2026-${time.length > 9 && time[5] === 'T' ? '' : '12-'}${time}Z`);

function begin(time: string, zone = 'UTC') {
  const folder = mkdtempSync(join(tmpdir(), 'puffin-summaries-'));
  const clock = { time: at(time), zone, now: () => clock.time };
  const changes: Change[] = [];
  const open = () => {
    const store = new Store(folder);
    store.onChange = ({ change }) => void changes.push(change);
    return { store, summaries: new Summaries(store, { now: clock.now, zone: () => clock.zone }) };
  };
  let now = open();
  onTestFinished(() => {
    now.store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  return {
    shown: () => now.summaries.shown(),
    set: (isOn: boolean, times: string[]) => now.summaries.set(isOn, times),
    seen: () => now.summaries.seen(now.summaries.shown().due!.until),
    did(when: string, by: Done['by'] = 'itself') {
      now.store.putDone({ id: `${when} ${by}`, at: at(when), what: 'run', by, project: null, chatId: null, source: null, about: null, url: null, commit: null, facts: [] });
      now.summaries.tell();
    },
    /** The clock goes on, or back, and the engine looks. */
    to(when: string, there = clock.zone) {
      Object.assign(clock, { time: at(when), zone: there });
      now.summaries.look();
    },
    /** Puffin was not running for a while. */
    again(when: string) {
      now.store.close();
      clock.time = at(when);
      now = open();
    },
    told: () => changes.flatMap((change) => (change.type === 'summary' && change.summary.due ? [change.summary.due.until] : [])),
  };
}

test('at each time it tells how much was done without the user since the one before', () => {
  const one = begin('27T10:00');
  expect(one.shown()).toEqual({ isOn: true, times: ['09:00', '14:00'], since: at('27T09:00'), next: at('27T14:00'), done: 0, due: null });
  one.did('27T11:00');
  one.did('27T12:00');
  one.did('27T12:30', 'yes');
  one.did('27T12:40', 'user');
  expect(one.shown().done).toBe(2);
  one.to('27T13:59');
  expect(one.shown().due).toBeNull();
  one.to('27T14:00');
  expect(one.shown()).toMatchObject({ since: at('27T14:00'), next: at('28T09:00'), done: 0, due: { since: at('27T09:00'), until: at('27T14:00'), done: 2 } });
  one.did('27T14:00:30');
  expect(one.shown()).toMatchObject({ done: 1, due: { done: 2 } });
  one.seen();
  one.to('27T14:01');
  expect(one.shown()).toMatchObject({ done: 1, due: null });
});

test('after sleep, and after Puffin was off, it is one summary for all of that time, and never a second time', () => {
  const one = begin('25T10:00');
  one.did('25T11:00');
  one.to('27T15:30');
  expect(one.shown()).toMatchObject({ since: at('27T14:00'), due: { since: at('25T09:00'), until: at('27T14:00'), done: 1 } });
  expect(one.told()).toEqual([at('27T14:00')]);
  one.seen();
  one.again('27T15:31');
  expect(one.shown().due).toBeNull();
  one.did('27T16:00');
  one.again('28T10:00');
  expect(one.shown().due).toEqual({ since: at('27T14:00'), until: at('28T09:00'), done: 1 });
  // Nobody was told, also not after another start. So the next one is for both.
  one.again('28T10:05');
  one.did('28T11:00');
  one.to('28T14:00');
  expect(one.shown().due).toEqual({ since: at('27T14:00'), until: at('28T14:00'), done: 2 });
});

test('switched off there is no summary, and the stretches go on', () => {
  const one = begin('27T10:00');
  one.set(false, ['09:00', '14:00']);
  one.to('27T14:00');
  expect(one.shown()).toMatchObject({ isOn: false, since: at('27T14:00'), due: null });
  one.set(true, ['09:00', '14:00']);
  one.to('27T14:01');
  expect(one.shown().due).toBeNull();
});

test('a new time that was there already today comes tomorrow, and one that is still to come today', () => {
  const one = begin('27T10:00');
  one.set(true, ['16:00', '09:30', '16:00']);
  one.to('27T10:01');
  expect(one.shown()).toMatchObject({ times: ['09:30', '16:00'], since: at('27T09:00'), next: at('27T16:00'), due: null });
  one.to('27T16:00');
  expect(one.shown().due).toMatchObject({ since: at('27T09:00'), until: at('27T16:00') });
});

test('the times are those on the clock where the user is, also after a journey and when the clock was set back', () => {
  const one = begin('27T07:00', 'Europe/Amsterdam');
  expect(one.shown()).toMatchObject({ since: at('26T13:00'), next: at('27T08:00') });
  one.to('27T08:00');
  expect(one.shown().due!.until).toBe(at('27T08:00'));
  one.seen();
  one.to('27T10:00', 'America/New_York');
  expect(one.shown()).toMatchObject({ next: at('27T14:00'), due: null });
  one.to('26T10:00');
  expect(one.shown()).toMatchObject({ since: at('25T19:00'), next: at('26T14:00'), due: null });
});

test.each(['03-28', '10-24'])('in the night after %s, when the clock changes, each time has its turn once', (day) => {
  const one = begin(`${day}T20:00`, 'Europe/Amsterdam');
  one.set(true, ['02:30', '09:00']);
  const first = at(`${day}T20:00`);
  for (let minutes = 0; minutes <= 24 * 60; minutes += 5) {
    one.to(new Date(first + minutes * 60_000).toISOString().slice(5, 16));
    if (one.shown().due) one.seen();
  }
  expect(one.told()).toHaveLength(2);
});
