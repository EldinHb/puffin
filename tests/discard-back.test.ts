import { execFileSync } from 'node:child_process';
import { chmodSync, linkSync, lstatSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import './steps.ts';
import { findLate } from '../src/engine/take.ts';
import { bytes, withMoves } from './moves.ts';
import { commits, folder, git, room, write } from './take-project.ts';

// Everything that can be discarded comes back, also what was only staged and also when git cleaned up in between.

const at = (path: string) => join(folder, path);
/** Also what `git gc` of the user throws away when nothing names it any more. */
const cleanUp = () => {
  git('reflog', 'expire', '--expire=now', '--all');
  git('gc', '-q', '--prune=now');
};
/** The flags too: marks of the user, and files with only their name in the index. */
const debug = () => git('ls-files', '--debug').split('\n').filter((line) => !/^ +(ctime|mtime|dev|uid):/.test(line)).join('\n').replaceAll(/size: \d+/g, '');

/** Discards these, and brings them back. */
async function thereAndBack(paths: string[], between = () => {}) {
  const before = [bytes(), debug()];
  await withMoves(folder, async (moves, id) => {
    const { undo } = await moves.discard(id, paths);
    expect(git('status', '--porcelain', '--', ...paths)).toBe('');
    between();
    cleanUp();
    expect(await moves.bringBack(id, undo)).toEqual([]);
  });
  // Git may write its trees and refs in other places, but not the user's.
  expect([bytes(), debug()]).toEqual(before);
}

test.each<[string, () => void]>([
  ['a staged edit whose file was put back by hand', () => {
    write('changed.txt', 'staged\n');
    git('add', 'changed.txt');
    write('changed.txt', 'changed.txt\n');
  }],
  ['a new file that was staged and then deleted', () => {
    write('changed-new.txt', 'staged\n');
    git('add', 'changed-new.txt');
    rmSync(at('changed-new.txt'));
  }],
  ['a staged edit whose file was deleted', () => {
    write('changed.txt', 'staged\n');
    git('add', 'changed.txt');
    rmSync(at('changed.txt'));
  }],
  ['staged bytes that git would write otherwise, and a link', () => {
    write('.gitattributes', '*.bin text eol=crlf ident\n');
    writeFileSync(at('changed.bin'), Buffer.from('one\n$Id$\n\xff\n', 'latin1'));
    symlinkSync('mine-new.txt', at('changed-link'));
    git('add', 'changed.bin', 'changed-link');
    rmSync(at('changed.bin'));
    rmSync(at('changed-link'));
  }],
  ['a file that was deleted', () => rmSync(at('changed.txt'))],
  ['git rm', () => void git('rm', '-q', 'changed.txt')],
  ['git rm --cached', () => void git('rm', '-q', '--cached', 'changed.txt')],
  ['a new file with only its name in the index', () => {
    write('changed-new.sh', 'echo\n');
    chmodSync(at('changed-new.sh'), 0o755);
    git('add', '-N', 'changed-new.sh');
  }],
  ['a file with only its name in the index, that was deleted', () => {
    write('changed-new.txt', 'x\n');
    git('add', '-N', 'changed-new.txt');
    rmSync(at('changed-new.txt'));
  }],
  ...['--skip-worktree', '--assume-unchanged'].flatMap((mark): [string, () => void][] => [
    [`a new staged file that git was told not to look at with ${mark}`, () => {
      write('changed-new.txt', 'staged\n');
      git('add', 'changed-new.txt');
      git('update-index', mark, 'changed-new.txt');
    }],
    [`a staged edit of a file with ${mark}`, () => {
      write('changed.txt', 'staged\n');
      git('add', 'changed.txt');
      git('update-index', mark, 'changed.txt');
    }],
  ]),
  ['an empty file that is really staged', () => {
    write('changed-empty.txt', '');
    git('add', 'changed-empty.txt');
  }],
])('%s comes back, also after git cleaned up', async (_, prepare) => {
  prepare();
  const paths = git('status', '--porcelain', '--no-renames', '--untracked-files=all').split('\n').map((line) => line.slice(3)).filter((path) => path.startsWith('changed'));
  expect(paths.length).toBeGreaterThan(0);
  await thereAndBack(paths);
});

test('what was only staged is in the list of kept files, by its name', async () => {
  write('changed.txt', 'staged\n');
  git('add', 'changed.txt');
  write('changed.txt', 'changed.txt\n');
  const home = join(room, 'home-listed');
  await withMoves(folder, (moves, id) => moves.discard(id, ['changed.txt']), home);
  const found = execFileSync('find', [join(home, 'kept'), '-name', 'changed.txt'], { encoding: 'utf8' }).trim();
  expect(readFileSync(found, 'utf8')).toBe('staged\n');
});

test.skipIf(platform() !== 'darwin')('a file comes back with its tags, and with its rights', async () => {
  const tag = 'com.apple.metadata:_kMDItemUserTags';
  write('changed.txt', 'mine\n');
  chmodSync(at('changed.txt'), 0o666);
  execFileSync('xattr', ['-w', tag, 'Red', at('changed.txt')]);
  await thereAndBack(['changed.txt'], () => expect(execFileSync('xattr', [at('changed.txt')], { encoding: 'utf8' })).not.toContain(tag));
  expect(execFileSync('xattr', ['-p', tag, at('changed.txt')], { encoding: 'utf8' }).trim()).toBe('Red');
});

test('one file with two names is discarded under both, and is one file again when it is back', async () => {
  write('changed.txt', 'mine\n');
  linkSync(at('changed.txt'), at('changed-too.txt'));
  await thereAndBack(['changed.txt', 'changed-too.txt'], () => expect(readFileSync(at('changed.txt'), 'utf8')).toBe('changed.txt\n'));
  expect(lstatSync(at('changed.txt')).ino).toBe(lstatSync(at('changed-too.txt')).ino);
  // One of the two alone leaves the other, and is a name of it again when it is back.
  const home = join(room, 'home-names');
  await withMoves(folder, async (moves, id) => {
    const { undo } = await moves.discard(id, ['changed.txt']);
    expect([readFileSync(at('changed.txt'), 'utf8'), readFileSync(at('changed-too.txt'), 'utf8')]).toEqual(['changed.txt\n', 'mine\n']);
    expect(await moves.bringBack(id, undo)).toEqual([]);
  }, home);
  expect(lstatSync(at('changed.txt')).ino).toBe(lstatSync(at('changed-too.txt')).ino);
  // What the user writes in it now is no late write in a file that was replaced.
  writeFileSync(at('changed.txt'), 'mine 2\n');
  expect(readFileSync(at('changed-too.txt'), 'utf8')).toBe('mine 2\n');
  expect((await findLate(join(home, 'kept'))).flatMap(({ saved }) => saved)).toEqual([]);
  expect(git('rev-parse', 'HEAD')).toBe(commits.from);
});
