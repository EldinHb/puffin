import { chmodSync, existsSync, lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { withMoves } from './moves.ts';
import { folder, git, write } from './take-project.ts';

// Rights of files, as in rights.test.ts, for what the user does in the Git view.

const of = (...paths: string[]) => paths.map((path) => (lstatSync(join(folder, path)).mode & 0o777).toString(8));
const own = process.umask();
afterEach(() => void process.umask(own));

describe.each([0o022, 0o002])('with umask %s', (umask) => {
  const file = (0o666 & ~umask).toString(8);

  test('another branch and back keeps the rights of a file, and new files get those of the user', async () => {
    process.umask(umask);
    const branch = git('symbolic-ref', '--short', 'HEAD');
    git('stash', 'push', '-qu');
    git('switch', '-qc', 'other');
    write('changed.txt', 'of the other\n');
    write('fresh/one.txt', 'new\n');
    git('add', 'changed.txt', 'fresh');
    git('commit', '-qm', 'other');
    git('switch', '-q', branch);
    chmodSync(join(folder, 'changed.txt'), 0o640);
    await withMoves(folder, async (moves, id) => {
      await moves.switchTo(id, 'other');
      expect([git('symbolic-ref', '--short', 'HEAD'), ...of('changed.txt', 'fresh/one.txt')]).toEqual(['other', '640', file]);
      await moves.switchTo(id, branch);
      expect([git('symbolic-ref', '--short', 'HEAD'), ...of('changed.txt')]).toEqual([branch, '640']);
    });
  });

  test('a discard keeps the rights of a file but for what was changed in them, and bringing it back gives all of them back', async () => {
    process.umask(umask);
    write('changed.txt', 'mine\n');
    chmodSync(join(folder, 'changed.txt'), 0o640);
    chmodSync(join(folder, 'becomes-folder'), 0o750); // Can be executed since, and nothing else changed.
    rmSync(join(folder, 'becomes-link.txt'));
    write('mine-new.txt', 'mine\n');
    chmodSync(join(folder, 'mine-new.txt'), 0o600);
    write('shut/deep/new.txt', 'mine\n');
    for (const place of ['shut', 'shut/deep']) chmodSync(join(folder, place), 0o700);
    await withMoves(folder, async (moves, id) => {
      const { undo } = await moves.discard(id, ['changed.txt', 'becomes-folder', 'becomes-link.txt', 'mine-new.txt', 'shut/deep/new.txt']);
      expect(existsSync(join(folder, 'shut'))).toBe(false);
      expect(of('changed.txt', 'becomes-folder', 'becomes-link.txt')).toEqual(['640', '640', file]);
      await moves.bringBack(id, undo);
      expect(of('changed.txt', 'becomes-folder', 'mine-new.txt', 'shut', 'shut/deep')).toEqual(['640', '750', '600', '700', '700']);
    });
  });
});
