import type * as childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProcessTree, spawnRecorded } from '../src/engine/leftovers.ts';
import { Store } from '../src/engine/store.ts';
import { eventually } from './engine-client.ts';

// So many programs run on this computer that their list, with the environment of each, is very large.

vi.mock('node:child_process', async (original) => {
  const real = await original<typeof childProcess>();
  const before = `yes "$(printf '%09999d' 0)" | head -c 40000000; echo; exec ps "$@"`;
  const spawn = (program: string, args: string[], options: childProcess.SpawnOptions) => (program === 'ps' ? real.spawn('/bin/sh', ['-c', before, 'sh', ...args], options) : real.spawn(program, args, options));
  return { ...real, spawn };
});

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test.runIf(process.platform === 'darwin')('what an agent left running is still found and ended', async () => {
  const place = mkdtempSync(join(tmpdir(), 'puffin-'));
  mkdirSync(join(place, 'data'), { mode: 0o700 });
  const store = new Store(join(place, 'data'));
  const note = join(place, 'pid');
  // In a group of its own, and what started it is gone at once: only the mark leads to it.
  const inner = `require('fs').writeFileSync(${JSON.stringify(note)}, String(process.pid)); setTimeout(() => {}, 120000)`;
  const outer = `require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(inner)}], { detached: true, stdio: 'ignore' }).unref()`;
  let tree: ProcessTree;
  spawnRecorded(process.execPath, ['-e', outer], { env: process.env }, (pid) => (tree = new ProcessTree(store, pid)));
  await eventually(() => expect(existsSync(note) && readFileSync(note, 'utf8')).toBeTruthy());
  const pid = Number(readFileSync(note, 'utf8'));
  expect(isAlive(pid)).toBe(true);
  await tree!.end();
  await eventually(() => expect(isAlive(pid)).toBe(false));
  store.close();
  rmSync(place, { recursive: true });
});
