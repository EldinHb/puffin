import { expect, test } from 'vitest';
import type { Done } from '../../src/protocol/index.ts';
import { doneIn, groupsOf, nameOfStretch, stretchesOf, summaryNotice, timeOf } from '../../src/ui/inbox/stretches.ts';
import { freeTime } from '../../src/ui/settings/times.ts';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const did = (time: number, what: Done['what'] = 'run'): Done => ({ id: `${time} ${what}`, at: time, what, by: 'itself', project: null, chatId: null, source: null, about: null, url: null, commit: null, facts: [] });
const names = (since: number, now: number, times = ['09:00', '14:00']) => stretchesOf({ since, times }, now).map((one) => nameOfStretch(one, now));

test('the stretches of today, the rest of yesterday, and all before that, without a gap or anything twice', () => {
  expect(names(at(27, 14), at(27, 16))).toEqual(['Since 14:00', '09:00 to 14:00', 'Yesterday 14:00 to today 09:00', 'Yesterday until 14:00', 'Older']);
  expect(names(at(26, 14), at(27, 8))).toEqual(['Since yesterday 14:00', 'Yesterday until 14:00', 'Older']);
  // Puffin was not running for days.
  expect(names(at(24, 14), at(27, 8))).toEqual(['Since Thursday 14:00', 'Older']);
  for (const [since, now] of [[at(27, 14), at(27, 16)], [at(26, 14), at(27, 8)], [at(24, 14), at(27, 8)]] as const) {
    const all = stretchesOf({ since, times: ['09:00', '14:00'] }, now);
    expect(all.slice(1).map(({ until }) => until)).toEqual(all.slice(0, -1).map(({ since }) => since));
    expect(all.at(-1)!.since).toBe(0);
  }
});

test('what was done is in one stretch, and in the oldest it has its day too', () => {
  const [now, before] = stretchesOf({ since: at(27, 14), times: ['09:00', '14:00'] }, at(27, 16));
  const all = [did(at(27, 15)), did(at(27, 14)), did(at(27, 13, 59))];
  expect(doneIn(all, now!)).toHaveLength(2);
  expect(doneIn(all, before!)).toHaveLength(1);
  expect(timeOf(all[2]!, before!)).toBe('13:59');
  expect(timeOf(did(at(20, 9, 5)), { since: 0, until: at(26, 0) })).toBe('20 Dec, 09:05');
  expect(groupsOf([did(1, 'run'), did(2, 'push'), did(3, 'push'), did(4, 'answer')]).map(({ text }) => text)).toEqual(['Pushed 2 times', 'Answered 1 comment', '1 scheduled run went well']);
});

test('what plugins sent and asked is there too', () => {
  expect(groupsOf([did(1, 'send'), did(2, 'ask'), did(3, 'ask')]).map(({ text }) => text)).toEqual(['Plugins sent 1 thing for you', 'Plugins asked an agent 2 times']);
});

test('a summary says what waits and what was done, and nothing when there is neither', () => {
  expect(summaryNotice(3, 15)).toEqual({ title: '3 things need you', text: '15 things were done without you' });
  expect(summaryNotice(0, 1)).toEqual({ title: 'Nothing needs you', text: '1 thing was done without you' });
  expect(summaryNotice(1, 0)).toEqual({ title: '1 thing needs you', text: 'Nothing was done without you' });
  expect(summaryNotice(0, 0)).toBeNull();
});

test('a time that is added is not there yet', () => {
  const times = ['09:00', '14:00'];
  while (times.length < 4) times.push(freeTime(times));
  expect(new Set(times).size).toBe(4);
});
