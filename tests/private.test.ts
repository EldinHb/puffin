import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { isInside } from '../src/engine/paths.ts';
import { privatePlaces, secretNames } from '../src/engine/private.ts';

let home: string;
const at = (path: string) => join(home, path);
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-private-')));
  for (const folder of ['Documents', 'Projects/garden/.copies/one', 'Projects/other', '.volta/bin', '.cargo/bin', 'tools/bin', '.claude', '.config', 'Library/Keychains', 'Library/Caches', 'Library/Application Support/puffin/copies/a', 'Library/Application Support/Chrome']) mkdirSync(at(folder), { recursive: true });
  for (const file of ['notes.txt', '.zsh_history', '.zshrc', '.env', '.gitconfig']) writeFileSync(at(file), '');
});
afterEach(() => rmSync(home, { recursive: true }));

const isClosed = (all: string[], path: string) => all.some((one) => isInside(one, at(path)));

test('own files, keys and history are closed, and what programs need is not', () => {
  const all = privatePlaces([], { PATH: [at('.volta/bin'), at('tools/bin'), '/usr/bin'].join(':') }, home);
  for (const path of ['Documents/x', 'Projects/other/x', 'notes.txt', '.zsh_history', '.env', '.claude/x', 'Library/Keychains/x', 'Library/Application Support/Chrome/x']) expect(isClosed(all, path), path).toBe(true);
  for (const path of ['.volta/bin/node', 'tools/lib/x', '.gitconfig', '.zshrc', 'Library/Caches/x', '.cargo/bin/x']) expect(isClosed(all, path), path).toBe(false);
});

test('around the copy everything else is closed, wherever it lies', () => {
  const inProject = privatePlaces([at('Projects/garden/.copies/one')], { PATH: '' }, home);
  expect(isClosed(inProject, 'Projects/garden/.copies/one/a.txt')).toBe(false);
  expect(isClosed(inProject, 'Projects/other/x')).toBe(true);
  const inData = privatePlaces([at('Library/Application Support/puffin/copies/a')], { PATH: '' }, home);
  expect(isClosed(inData, 'Library/Application Support/puffin/copies/a/x')).toBe(false);
  expect(isClosed(inData, 'Library/Application Support/Chrome/x')).toBe(true);
});

test('variables that can hold a key', () => {
  const names = ['GH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'OPENAI_API_KEY', 'SSH_AUTH_SOCK', 'SENTRY_DSN', 'DATABASE_URL', 'AZURE_DEVOPS_PAT'];
  expect(secretNames(Object.fromEntries([...names, 'PATH', 'HOME', 'LANG', 'KEYBOARD', 'NODE_ENV'].map((name) => [name, 'x'])))).toEqual(names);
});
