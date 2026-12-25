import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { capture } from '../src/engine/git.ts';

// A disk on which A.txt and a.txt are two files. The temporary folder stays on the usual one.

let room: string;
let folder: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, encoding: 'utf8' }).trim();
const write = (path: string, text: string) => writeFileSync(join(folder, path), text);
const captured = async () => git('ls-tree', '-r', '--name-only', (await capture(folder)).tree).split('\n');

function begin(name: string, ...settings: string[]) {
  folder = join(room, name);
  mkdirSync(folder);
  git('init', '-qb', 'main');
  if (settings.length) git('config', ...settings);
  write('.gitignore', 'Secret.env\n');
  write('secret.env', 'a sample\n');
  write('a.txt', 'a\n');
  git('add', '.');
  git('commit', '-qm', 'one');
}

describe.skipIf(platform() !== 'darwin')('a disk where capitals count', () => {
  beforeAll(() => {
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-capitals-')));
    room = join(outside, 'at');
    mkdirSync(room);
    const image = join(outside, 'disk.dmg');
    execFileSync('/usr/bin/hdiutil', ['create', '-quiet', '-size', '50m', '-fs', 'Case-sensitive APFS', '-volname', 'puffin-capitals', image]);
    execFileSync('/usr/bin/hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', room, image]);
    return () => {
      execFileSync('/usr/bin/hdiutil', ['detach', '-quiet', '-force', room]);
      rmSync(outside, { recursive: true });
    };
  }, 60_000);

  // Not by the setting: a repository can have it from another disk.
  for (const settings of [[], ['core.ignorecase', 'true']]) {
    test(`an ignored file with other capitals is not the one that was deleted (${settings.join(' ') || 'nothing set'})`, async () => {
      begin(`ignored${settings.length}`, ...settings);
      write('Secret.env', 'KEY=1\n');
      rmSync(join(folder, 'secret.env'));
      expect(await captured()).toEqual(['.gitignore', 'a.txt']);
    });
  }

  test('a new file beside one with other capitals is there too', async () => {
    begin('beside');
    write('A.txt', 'another\n');
    expect(await captured()).toEqual(['.gitignore', 'A.txt', 'a.txt', 'secret.env']);
    renameSync(join(folder, 'a.txt'), join(folder, 'B.txt'));
    expect(await captured()).toEqual(['.gitignore', 'A.txt', 'B.txt', 'secret.env']);
  });
});
