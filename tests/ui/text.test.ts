import { expect, test } from 'vitest';
import { dollars, plainOutput } from '../../src/ui/lib/text.ts';

test('output loses the codes of a terminal and nothing else', () => {
  expect(plainOutput('\u001B[33mtrue\u001B[39m [33m] \u001B[1;32mok\u001B[0m')).toBe('true [33m] ok');
  expect(plainOutput('\u001B]8;;https://example.com\u0007link\u001B]8;;\u0007')).toBe('link');
  expect(plainOutput('10%\r50%\r100%\ndone\r\n  next')).toBe('100%\ndone\n  next');
  expect(plainOutput('100%\r')).toContain('100%');
});

test('a price is a guess, and a tiny one says so once', () => {
  expect([0, 0.004, 0.014, 1.5].map(dollars)).toEqual(['about $0.00', 'under $0.01', 'about $0.01', 'about $1.50']);
});
