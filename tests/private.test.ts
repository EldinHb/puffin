import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { isInside } from '../src/engine/paths.ts';
import { cannotOpen, makeRoom, secretNames, sightOf, wantedIn, type Sight } from '../src/engine/private.ts';

let home: string;
const at = (path: string) => join(home, path);
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-private-')));
  for (const folder of ['Documents', 'data', '.volta/bin', '.cargo/bin', '.cargo/registry', 'tools/bin', '.config/op', '.nvm/versions', 'Library/Caches']) mkdirSync(at(folder), { recursive: true });
  for (const file of ['notes.txt', '.cargo/credentials.toml', '.pgpass', 'data/set.json']) writeFileSync(at(file), '');
});
afterEach(() => rmSync(home, { recursive: true }));

const sees = ({ closed, open }: Sight, path: string) => !closed.some((one) => isInside(one, path)) || open.some((one) => isInside(one, path));

test('of the user everything is closed but what programs need, whatever its name', () => {
  const sight = sightOf({ PATH: [at('.volta/bin'), at('tools/bin'), home, '/usr/bin', 'here'].join(':') }, [at('data')], home);
  for (const path of ['Documents/x', 'notes.txt', '.pgpass', '.a-new-tool/key', '.config/op/x', '.cargo/credentials.toml', 'tools/keys', 'Library/Caches/x']) expect(sees(sight, at(path)), path).toBe(false);
  for (const path of ['/Volumes/Disk/x', '/Users/other/x', '/private/tmp/x']) expect(sees(sight, path), path).toBe(false);
  for (const path of [at('.volta/tools/node'), at('tools/bin/x'), at('.cargo/registry/x'), at('.nvm/versions/x'), at('data/set.json'), '/usr/bin/git', '/etc/hosts']) expect(sees(sight, path), path).toBe(true);
});

test('programs get a home of their own, with the tools in it', async () => {
  const env = { PATH: '/bin', HOME: home, XDG_CONFIG_HOME: at('.config'), NVM_DIR: at('.nvm'), MY_TOKEN: 'x', LANG: 'en' };
  const room = await makeRoom(env, sightOf(env, [], home), home);
  expect(room.env).toEqual({ HOME: room.home, TMPDIR: join(room.folder, 'tmp'), XDG_CONFIG_HOME: join(room.home, '.config'), MY_TOKEN: '', VOLTA_HOME: at('.volta'), CHOKIDAR_USEPOLLING: '1' });
  expect(realpathSync.native(join(room.home, '.cargo/registry'))).toBe(at('.cargo/registry'));
  await room.remove();
});

test('what a command asked for can be opened, but not everything, keys or what is not there', () => {
  const room = { folder: '/private/tmp/room', home: '/private/tmp/room/home' };
  const wanted = (output: string) => wantedIn(output, sightOf({}, [], home), room, [5000], [at('Library')], home);
  expect(wanted(`Error: EPERM: operation not permitted, open '${at('data/set.json')}'`)).toEqual([at('data/set.json')]);
  expect(wanted(`cat: ${room.home}/data/set.json: No such file or directory\ncat: ${room.home}/data/other.json: No such file or directory`)).toEqual([at('data/set.json')]);
  expect(wanted('connect EPERM 127.0.0.1:5432 - Local (0.0.0.0:0)\nconnect EPERM 127.0.0.1:5000\nError: EPERM at file.js:57:12')).toEqual(['localhost:5432']);
  expect(wanted(`EPERM ${home}\nEPERM ${at('Library/x')}\nEPERM ${room.folder}/x\nEPERM /etc/hosts`)).toEqual([]);
  expect(cannotOpen('/Users', [], home)).toContain('everything');
  expect(cannotOpen(at('none'), [], home)).toContain('not there');
  expect(cannotOpen(at('data'), [at('data/puffin')], home)).toContain('Puffin');
  expect(cannotOpen(at('data'), [], home)).toBeNull();
});

test('variables that can hold a key', () => {
  const names = ['GH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'OPENAI_API_KEY', 'SSH_AUTH_SOCK', 'SENTRY_DSN', 'DATABASE_URL', 'AZURE_DEVOPS_PAT'];
  expect(secretNames(Object.fromEntries([...names, 'PATH', 'HOME', 'LANG', 'KEYBOARD', 'NODE_ENV'].map((name) => [name, 'x'])))).toEqual(names);
});
