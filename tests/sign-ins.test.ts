import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { SignIns } from '../src/plugins/git/sign-ins.ts';
import type { Problem } from '../src/protocol/index.ts';

const MINUTE = 60_000;
const no: Problem = { code: 'agent-not-signed-in', message: 'Nobody is signed in.', fix: null };
let says: Problem | null;
let asked: string[];
let signIns: SignIns;

beforeEach(() => {
  vi.useFakeTimers();
  says = no;
  asked = [];
  signIns = new SignIns((agentId) => {
    asked.push(agentId);
    return Promise.resolve(says);
  }, MINUTE);
});
afterEach(() => void vi.useRealTimers());

/** The minutes between two questions when something wants to know it all the time. */
async function pauses(count: number) {
  const all: number[] = [];
  let last = Date.now();
  await signIns.ask('a');
  while (all.length < count) {
    const before = asked.length;
    vi.advanceTimersByTime(MINUTE / 2);
    await signIns.ask('a');
    if (asked.length === before) continue;
    all.push((Date.now() - last) / MINUTE);
    last = Date.now();
  }
  return all;
}

test('all that wait for an agent share one answer, and each agent has its own', async () => {
  await Promise.all([signIns.ask('a'), signIns.ask('a'), signIns.ask('b')]);
  await signIns.ask('a');
  expect(asked).toEqual(['a', 'b']);
});

test('it is asked less often after a few noes, and at least every ten minutes', async () => {
  expect(await pauses(8)).toEqual([1, 1, 1, 2, 4, 8, 10, 10]);
});

test('when the user is there it is asked now, but not at each click', async () => {
  await pauses(7);
  vi.advanceTimersByTime(MINUTE / 2);
  const before = asked.length;
  for (let click = 0; click < 5; click++) {
    signIns.hurry();
    await signIns.ask('a');
  }
  expect(asked).toHaveLength(before + 1);
  expect(await pauses(5)).toEqual([0.5, 1, 1, 1, 2]); // The last clicks count as soon as it may be asked again.
});

test('a yes is asked again, unless it may be that old', async () => {
  says = null;
  await signIns.ask('a');
  await signIns.ask('a', MINUTE);
  expect(asked).toHaveLength(1);
  says = no;
  expect((await signIns.ask('a')).problem).toEqual(no);
});

test('when asking fails, the next one asks again', async () => {
  let isBroken = true;
  signIns = new SignIns(() => (isBroken ? Promise.reject(new Error('no')) : Promise.resolve(null)), MINUTE);
  await expect(signIns.ask('a')).rejects.toThrow('no');
  isBroken = false;
  expect((await signIns.ask('a')).problem).toBeNull();
});
