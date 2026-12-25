import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { forEach, withFaults } from './steps.ts';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The tests that break work off at every step prove nothing when nothing breaks off.

const save = () => writeFile(join(tmpdir(), 'puffin-steps-test'), '');

test('a planned step that never comes makes the test fail', async () => {
  await expect(withFaults({}, () => Promise.resolve())).rejects.toThrow('Nothing in this work was a step');
  await expect(withFaults({ at: 2 }, save)).rejects.toThrow('Step 2 was planned to break off, and there were only 1.');
  expect((await withFaults({ at: 2, mayMiss: true }, save)).faults.count).toBe(1);
  await withFaults({ at: 1 }, () => expect(save()).rejects.toThrow());
});

const done: number[] = [];
test.fails('a test that runs out of time', { timeout: 300 }, () => forEach(100, async (number) => {
  await sleep(200);
  done.push(number);
}));

test('works no longer when the next one begins', async () => {
  const before = done.length;
  expect(before).toBeGreaterThan(0);
  await sleep(500);
  expect(done.length).toBe(before);
});
