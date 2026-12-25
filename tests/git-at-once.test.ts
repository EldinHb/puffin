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
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof childProcess>();
  const execFile = (program: string, args: string[], options: object, done: (...given: unknown[]) => void) => {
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
