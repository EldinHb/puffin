import { expect, test } from 'vitest';
import { dollars, dollarsAtLeast, plainOutput, sharedStart } from '../../src/ui/lib/text.ts';

test('output loses the codes of a terminal and nothing else', () => {
  expect(plainOutput('\u001B[33mtrue\u001B[39m [33m] \u001B[1;32mok\u001B[0m')).toBe('true [33m] ok');
  expect(plainOutput('\u001B]8;;https://example.com\u0007link\u001B]8;;\u0007')).toBe('link');
  expect(plainOutput('10%\r50%\r100%\ndone\r\n  next')).toBe('100%\ndone\n  next');
  expect(plainOutput('100%\r')).toContain('100%');
});

test('a price is a guess, and a tiny one says so once', () => {
  expect([0, 0.004, 0.014, 1.5].map(dollars)).toEqual(['about $0.00', 'under $0.01', 'about $0.01', 'about $1.50']);
});

test('the start that two names share ends at a whole word, and leaves something to show', () => {
  expect(sharedStart('topic 1 of the work', ['topic 2 of the work', 'Apples'])).toBe('topic '.length);
  expect(sharedStart('Fix the date', ['Fix the data'])).toBe('Fix the '.length);
  expect(sharedStart('Same', ['Same'])).toBe(0);
  expect(sharedStart('A pear', ['A plum'])).toBe(0);
  expect(sharedStart('topics', ['topic one'])).toBe(0);
});

test('a sum that misses a price never says too much', () => {
  expect([0.0049, 0.019, 1.999].map(dollarsAtLeast)).toEqual(['at least $0.004', 'at least $0.01', 'at least $1.99']);
});
