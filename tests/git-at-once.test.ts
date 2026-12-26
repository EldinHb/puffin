import { execFileSync } from 'node:child_process';
import type * as childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { git } from '../src/engine/git.ts';

// However much is asked at once, the system never has to start more than a few git programs at the same time.

let now = 0;
let most = 0;
/** Pushes that hang, as with a network that does not answer. */
const hanging: (() => void)[] = [];
const timeouts: unknown[] = [];
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof childProcess>();
  const execFile = (program: string, args: string[], options: object, done: (...given: unknown[]) => void) => {
    if (args[0] === 'push') {
      timeouts.push((options as { timeout?: number }).timeout);
      hanging.push(() => done(null, '', ''));
      return { stdin: { on: () => {}, end: () => {} } };
    }
    most = Math.max(most, ++now);
    return real.execFile(program, args, options, (...given) => {
      now--;
      done(...given);
    });
  };
  return { ...real, execFile };
});

let place: string;
beforeEach(() => {
  place = mkdtempSync(join(tmpdir(), 'puffin-'));
  execFileSync('git', ['init', '-q'], { cwd: place });
  now = most = 0;
});
afterEach(() => rmSync(place, { recursive: true }));

test('three hundred questions at once are asked a few at a time, also when some fail or are stopped', async () => {
  const stop = new AbortController();
  const all = Array.from({ length: 300 }, (_, index) => {
    if (index % 3 === 1) return git(place, ['rev-parse', '--verify', 'nothing']);
    return git(place, ['rev-parse', '--git-dir'], index % 3 === 2 ? { signal: stop.signal } : {});
  });
  stop.abort();
  const ends = await Promise.allSettled(all);
  for (const [index, { status }] of ends.entries()) expect(status, String(index)).toBe(index % 3 === 0 ? 'fulfilled' : 'rejected');
  expect(most).toBeLessThanOrEqual(24);
  expect(most).toBeGreaterThan(5);
  // The places of those that failed are free again.
  expect(await Promise.all(Array.from({ length: 30 }, () => git(place, ['rev-parse', '--git-dir'])))).toEqual(Array(30).fill('.git'));
});

test('what waits for another computer never keeps the rest waiting, and its time counts from when it was asked for', async () => {
  const pushes = Array.from({ length: 30 }, () => git(place, ['push'], { timeout: 60_000, hooksOff: [] }));
  await vi.waitFor(() => expect(hanging.length).toBeGreaterThan(0));
  expect(await Promise.all(Array.from({ length: 40 }, () => git(place, ['rev-parse', '--git-dir'])))).toEqual(Array(40).fill('.git'));
  expect(hanging.length).toBeLessThan(10);
  // One that gives up while it waits never starts.
  await expect(git(place, ['push'], { timeout: 50, hooksOff: [] })).rejects.toMatchObject({ exitCode: null });
  let ended = 0;
  while (ended < 30) {
    await vi.waitFor(() => expect(hanging.length).toBeGreaterThan(ended));
    hanging[ended++]!();
  }
  await Promise.all(pushes);
  expect(hanging).toHaveLength(30);
  expect(timeouts[0]).toBeGreaterThan(59_000);
  expect(timeouts.at(-1)).toBeLessThan(Number(timeouts[0]));
});
