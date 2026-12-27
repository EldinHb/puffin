import { afterEach, expect, test, vi } from 'vitest';
import { day, dollars, dollarsAtLeast, goesOnAt, listed, moment, plainOutput, sharedStart, withNames } from '../../src/ui/lib/text.ts';

test('output loses the codes of a terminal and nothing else', () => {
  expect(plainOutput('\u001B[33mtrue\u001B[39m [33m] \u001B[1;32mok\u001B[0m')).toBe('true [33m] ok');
  expect(plainOutput('\u001B]8;;https://example.com\u0007link\u001B]8;;\u0007')).toBe('link');
  expect(plainOutput('10%\r50%\r100%\ndone\r\n  next')).toBe('100%\ndone\n  next');
  expect(plainOutput('100%\r')).toContain('100%');
});

test('words are one sentence, and a comma in one of them does not cut it in two', () => {
  expect([[], ['.env, which often holds keys'], ['a', 'b'], ['a', 'b', 'c, d']].map(listed)).toEqual(['', '.env, which often holds keys', 'a and b', 'a, b and c, d']);
});

test('a price is a guess, and a tiny one says so once', () => {
  expect([0, 0.004, 0.014, 1.5].map(dollars)).toEqual(['about $0.00', 'under $0.01', 'about $0.01', 'about $1.50']);
});

test('the start that two names share ends at a whole word, and leaves something to show', () => {
  expect(sharedStart('topic 1 of the work', ['topic 2 of the work', 'Apples'])).toBe('topic '.length);
  expect(sharedStart('Fix the date', ['Fix the data'])).toBe('Fix the '.length);
  expect(sharedStart('Same', ['Same'])).toBe(0);
  expect(sharedStart('A pear', ['A plum'])).toBe(0);
  expect(sharedStart('What Puffin may approve', ['What is allowed'])).toBe(0);
  expect(sharedStart('topics', ['topic one'])).toBe(0);
});

test('a sum that misses a price never says too much', () => {
  expect([0.0049, 0.019, 1.999].map(dollarsAtLeast)).toEqual(['at least $0.004', 'at least $0.01', 'at least $1.99']);
  expect([0, 0.0009].map(dollarsAtLeast)).toEqual([null, null]); // “at least $0.000” says nothing.
});

test('a day has its year only when that is another one', () => {
  const year = new Date().getFullYear();
  expect(day(new Date(year, 11, 24).getTime())).toBe('24 December');
  expect(day(new Date(year + 1, 0, 8).getTime())).toBe(`8 January ${year + 1}`);
});

test('a file of the user is named by its name, and other paths stay', () => {
  const [chat, beds, plan] = ['89864b11-0c1d-4e5f-8a9b-1c2d3e4f5a6b', '6abc05c2-0c1d-4e5f-8a9b-1c2d3e4f5a6b', '7df9caaa-0c1d-4e5f-8a9b-1c2d3e4f5a6b~89864b11'];
  const at = (id: string, name: string) => `/Users/robin/Library/Application Support/Puffin-files/${chat}/${id}/${name}`;
  expect(withNames(`Use ${at(beds, 'beds (1) in spring.png')}, and "${at(plan, 'plan.pdf')}".`)).toBe('Use beds (1) in spring.png, and "plan.pdf".');
  expect(withNames(`Compare /src/beds.ts with ${at(beds, 'b.png')}\n\`${at(plan, 'p.pdf')}\``)).toBe('Compare /src/beds.ts with b.png\n`p.pdf`');
  const others = `Use /src/beds.ts, /tmp/my-files/notes/plan.pdf and /tmp/${chat}/${beds}/x.png`;
  expect(withNames(others)).toBe(others);
  const long = '/a b'.repeat(20_000);
  const began = performance.now();
  expect(withNames(long)).toBe(long);
  expect(performance.now() - began).toBeLessThan(500);
});

afterEach(() => void vi.useRealTimers());

test('something to come says its day as soon as that is another one', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  vi.useFakeTimers({ now: at(27, 23, 45) }); // A Sunday.
  expect([at(27, 23, 59), at(28, 1, 45), at(30, 9), at(28 + 7, 9)].map((time) => moment(time))).toEqual(['at 23:59', 'on Mon at 01:45', 'on Wed at 09:00', 'on 4 January 2027 at 09:00']);
  expect([goesOnAt(at(27, 23, 59), 'Goes'), goesOnAt(at(28, 1, 45), 'Goes')]).toEqual(['Goes on at 23:59', 'Goes on Mon at 01:45']);
  vi.setSystemTime(at(28, 0));
  expect(moment(at(28, 1, 45))).toBe('at 01:45');
});
