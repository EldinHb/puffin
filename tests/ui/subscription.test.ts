import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { usesOf } from '../../src/ui/chat/subscription.ts';

const NOW = new Date(2026, 11, 25, 16, 0).getTime();
const HOUR = 60 * 60 * 1000;

beforeEach(() => void vi.useFakeTimers({ now: NOW }));
afterEach(() => void vi.useRealTimers());

const texts = (...windows: [usedPercent: number, resetsAt: number | null][]) =>
  usesOf({ name: null, readAt: NOW, windows: windows.map(([usedPercent, resetsAt]) => ({ name: 'Week', usedPercent, resetsAt })) }).map(({ text }) => text);

test('says how much is used and when it starts again', () => {
  expect(texts([62.4, NOW + 2 * HOUR], [38, NOW + 72 * HOUR], [12, NOW + 24 * 20 * HOUR], [5, null])).toEqual([
    'Week: 62% used, starts again at 18:00',
    'Week: 38% used, starts again on Mon at 16:00',
    'Week: 12% used, starts again on 14 January 2027 at 16:00',
    'Week: 5% used',
  ]);
});

test('says nothing of a limit that started again since it was read, or of an agent that does not report it', () => {
  expect(texts([91, NOW - 1])).toEqual([]);
  expect(usesOf(undefined)).toEqual([]);
});

test('a bar is never longer than all of it', () => {
  expect(usesOf({ name: null, readAt: NOW, windows: [{ name: 'Week', usedPercent: 104, resetsAt: null }] })[0]!.percent).toBe(100);
});
