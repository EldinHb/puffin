import { expect, test } from 'vitest';
import { daysSince, folderOf, numberIn, pathsIn } from '../../src/ui/plugins/git/rule-text.ts';

test('a number is whole and between its ends, or nothing', () => {
  expect(['100', ' 7 ', '1', '1000'].map((text) => numberIn(text, 1, 1000))).toEqual([100, 7, 1, 1000]);
  expect(['', '0', '1001', '1.5', '-3', '1e2', 'ten'].map((text) => numberIn(text, 1, 1000))).toEqual(Array(7).fill(null));
});

test('paths are taken apart at a comma, once each', () => {
  expect(pathsIn(' billing/** ,migrations/**,, billing/**')).toEqual(['billing/**', 'migrations/**']);
  expect(pathsIn('')).toEqual([]);
  expect([folderOf('docs/setup/**'), folderOf('README.md')]).toEqual(['docs/setup/', 'README.md']);
});

test('a trial that began today has lasted a day', () => {
  const day = 24 * 60 * 60_000;
  expect([0, 1, day, day + 1, 8.6 * day].map((time) => daysSince(0, time))).toEqual([1, 1, 1, 2, 9]);
});
