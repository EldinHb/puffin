import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { closedEnv, FAKE_TOKEN } from './real/closed.ts';

// The tests with real agents may not be able to post anything. Here that rule itself is tested.

let home: string;
beforeEach(() => void (home = mkdtempSync(join(tmpdir(), 'puffin-closed-'))));
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true });
});

test('no token of the user is in it, and a test that adds one does not start', () => {
  vi.stubEnv('GH_TOKEN', 'real');
  vi.stubEnv('SOME_API_KEY', 'real');
  vi.stubEnv('SSH_AUTH_SOCK', '/real');
  const env = closedEnv(home);
  expect(Object.values(env)).not.toEqual(expect.arrayContaining(['real']));
  expect(env.SSH_AUTH_SOCK).not.toBe('/real');
  expect(closedEnv(home, { GH_TOKEN: FAKE_TOKEN }).GH_TOKEN).toBe(FAKE_TOKEN);
  expect(() => closedEnv(home, { GH_TOKEN: 'real' })).toThrow('GH_TOKEN would reach the agent');
});

test('with a real program that can post in reach, it does not start', () => {
  const other = join(home, 'other');
  mkdirSync(other);
  writeFileSync(join(other, 'gh'), '#!/bin/sh\n', { mode: 0o755 });
  expect(() => closedEnv(home, { PATH: `${other}:/usr/bin:/bin`, BASH_ENV: '' })).toThrow('the real gh, ');
});
