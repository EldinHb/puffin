import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { lastSteps, oneStep, someSteps } from './steps.ts';

// The steps at which the tests that break work off do so. PUFFIN_EVERY_STEP has to take all of them.

const NAMES = ['git rev-parse', 'git update-ref', 'mkdir', 'store', ...Array.from({ length: 30 }, (_, index) => (index % 3 ? 'git diff' : 'rename')), 'git update-ref', 'store'];
const all = NAMES.map((_, index) => index + 1);
const reads = ['git rev-parse', 'git diff'];

beforeEach(() => void vi.stubEnv('PUFFIN_EVERY_STEP', ''));
afterEach(() => void vi.unstubAllEnvs());

test('by default a few steps, and of the end only where something is written next', () => {
  expect(someSteps(NAMES).length).toBeLessThan(8);
  expect(oneStep(NAMES)).toEqual([NAMES.lastIndexOf('git update-ref') + 2]);
  const lefts = lastSteps(NAMES, reads);
  expect(lefts.at(-1)).toBe(0);
  expect(lefts.length).toBeLessThan(15);
  expect(lefts.filter((left) => left && reads.includes(NAMES[NAMES.length - 1 - left]!))).toEqual([]);
});

test('with PUFFIN_EVERY_STEP all of them', () => {
  vi.stubEnv('PUFFIN_EVERY_STEP', '1');
  expect(someSteps(NAMES)).toEqual(all);
  expect(oneStep(NAMES)).toEqual(all);
  expect(lastSteps(NAMES, reads)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
});
