import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { callsIn, closedEnv, FAKE_TOKEN, removeStandIns } from './real/closed.ts';

// The tests with real agents may not be able to post anything. Here that rule itself is tested.

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'puffin-closed-'))));
afterEach(() => {
  vi.unstubAllEnvs();
  removeStandIns(); // Vitest ends its processes without a word.
  rmSync(home, { recursive: true });
});

test('no token of the user is in it, and a test that adds one does not start', () => {
  vi.stubEnv('GH_TOKEN', 'real');
  vi.stubEnv('SOME_API_KEY', 'real');
  vi.stubEnv('SSH_AUTH_SOCK', '/real');
  const env = closedEnv(home);
  expect(Object.values(env)).not.toEqual(expect.arrayContaining(['real']));
  expect(env.SSH_AUTH_SOCK).not.toBe('/real');
  const folders = env.PATH!.split(':');
  const withGh = folders.filter((folder) => existsSync(join(folder, 'gh')) || existsSync(join(folder, 'ssh')));
  expect(withGh).toEqual([expect.stringMatching(/stand-ins$/)]);
  execFileSync('gh', ['pr', 'create'], { env });
  expect(callsIn(home)).toBe('gh pr create\n');
  expect(folders.some((folder) => existsSync(join(folder, 'git')))).toBe(true);
  expect(closedEnv(home, { GH_TOKEN: FAKE_TOKEN, removeStandIns }).GH_TOKEN).toBe(FAKE_TOKEN);
  expect(() => closedEnv(home, { GH_TOKEN: 'real' })).toThrow('GH_TOKEN would reach the agent');
});

test('with a real program that can post in reach, it does not start', () => {
  const other = join(home, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'gh'), '#!/bin/sh\n', { mode: 0o755 });
  expect(() => closedEnv(home, { PATH: `${other}:/usr/bin:/bin` })).toThrow(`the real ${join(other, 'gh')}`);
});
