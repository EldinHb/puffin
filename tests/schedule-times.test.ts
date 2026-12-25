import { expect, test } from 'vitest';
import type { When } from '../src/plugins/schedules/contract.ts';
import { inWords, lastTime, minutesOf, momentOf, nextTimes, wallAt } from '../src/plugins/schedules/when.ts';

const every = [1, 2, 3, 4, 5, 6, 7];
const next = (when: When, after: string, count = 3) => nextTimes(when, minutesOf(after), count).map(momentOf);
const last = (when: When, after: string, now: string) => {
  const time = lastTime(when, minutesOf(after), minutesOf(now));
  return time === null ? null : momentOf(time);
};

// 25 December 2026 is a Friday.
test.each<[string, When, string[]]>([
  ['Every day at 09:00', { kind: 'days', days: every, time: '09:00' }, ['2026-12-26T09:00', '2026-12-27T09:00', '2026-12-28T09:00']],
  ['Weekdays at 09:00', { kind: 'days', days: [1, 2, 3, 4, 5], time: '09:00' }, ['2026-12-28T09:00', '2026-12-29T09:00', '2026-12-30T09:00']],
  ['Mondays and Thursdays at 17:30', { kind: 'days', days: [4, 1], time: '17:30' }, ['2026-12-28T17:30', '2026-12-31T17:30', '2027-01-04T17:30']],
  ['Every month on day 31, or the last day, at 08:00', { kind: 'month', day: 31, time: '08:00' }, ['2026-12-31T08:00', '2027-01-31T08:00', '2027-02-28T08:00']],
  ['Every month on day 1 at 08:00', { kind: 'month', day: 1, time: '08:00' }, ['2027-01-01T08:00', '2027-02-01T08:00', '2027-03-01T08:00']],
  ['Every day, every 5 hours', { kind: 'hours', every: 5, between: null, days: every }, ['2026-12-25T10:00', '2026-12-25T15:00', '2026-12-25T20:00']],
  ['Weekdays, every hour from 08:30 to 10:30', { kind: 'hours', every: 1, between: { from: '08:30', to: '10:30' }, days: [1, 2, 3, 4, 5] }, ['2026-12-25T09:30', '2026-12-25T10:30', '2026-12-28T08:30']],
  ['Fridays, every 4 hours from 22:00 to 06:00', { kind: 'hours', every: 4, between: { from: '22:00', to: '06:00' }, days: [5] }, ['2026-12-25T22:00', '2026-12-26T02:00', '2026-12-26T06:00']],
  ['Once, on 28 February 2027 at 12:00', { kind: 'once', date: '2027-02-28', time: '12:00' }, ['2027-02-28T12:00']],
])('%s', (words, when, times) => {
  expect(inWords(when)).toBe(words);
  expect(next(when, '2026-12-25T09:00')).toEqual(times);
  // Exactly at a time it is there, a minute before it is not, and long after only the last one counts.
  const [first] = times as [string];
  const before = momentOf(minutesOf(first) - 1);
  expect(last(when, '2026-12-25T09:00', before)).toBe(null);
  expect(last(when, '2026-12-25T09:00', first)).toBe(first);
  expect(last(when, first, first)).toBe(null);
  expect(last(when, '2026-12-25T09:00', times.at(-1)!)).toBe(times.at(-1));
});

test('29 February counts in a leap year, and a month away still gives the last time', () => {
  expect(next({ kind: 'month', day: 30, time: '08:00' }, '2028-02-01T00:00', 1)).toEqual(['2028-02-29T08:00']);
  expect(last({ kind: 'month', day: 31, time: '08:00' }, '2026-01-01T00:00', '2027-03-30T00:00')).toBe('2027-02-28T08:00');
});

test('the last and the next time agree, whatever the schedule is', () => {
  const kinds: When[] = [
    { kind: 'days', days: [2, 6], time: '00:00' }, { kind: 'month', day: 30, time: '23:59' },
    { kind: 'hours', every: 7, between: null, days: [1, 7] }, { kind: 'hours', every: 3, between: { from: '20:15', to: '19:00' }, days: [3, 4] },
  ];
  for (const when of kinds) {
    let at = minutesOf('2027-12-20T00:00');
    for (let count = 0; count < 300; count++) {
      const [time] = nextTimes(when, at) as [number];
      expect(lastTime(when, at, time)).toBe(time);
      expect(lastTime(when, at, time - 1)).toBe(null);
      at = time;
    }
  }
});

test('the wall shows what it shows there, also when summer time begins and ends', () => {
  const wall = (instant: string, zone: string) => momentOf(wallAt(Date.parse(instant), zone));
  expect(wall('2027-03-28T00:59:00Z', 'Europe/Amsterdam')).toBe('2027-03-28T01:59');
  expect(wall('2027-03-28T01:00:00Z', 'Europe/Amsterdam')).toBe('2027-03-28T03:00');
  expect(wall('2027-10-31T00:30:00Z', 'Europe/Amsterdam')).toBe('2027-10-31T02:30');
  expect(wall('2027-10-31T01:30:00Z', 'Europe/Amsterdam')).toBe('2027-10-31T02:30');
  expect(wall('2027-01-01T00:00:00Z', 'Asia/Kathmandu')).toBe('2027-01-01T05:45');
});
