import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import type * as fs from 'node:fs';
import { withFaults } from './steps.ts';
import { deleteKept, emptyKept, identityOf, keptIn, KEEP_DAYS } from '../src/engine/kept.ts';
import { Store } from '../src/engine/store.ts';
import { checkTake, doTake, findLate, keptPlacesIn, lateSaves, markTold } from '../src/engine/take.ts';
import { all, commits, folder, git, problemOf, room, take, write } from './take-project.ts';

// What a reviewer still got through after Accept moved files aside: each of these lost or changed
// something of the user.

const flushed = vi.hoisted(() => [] as number[]);
vi.mock('node:fs', async (original) => {
  const real = await original<typeof fs>();
  return { ...real, fsyncSync: (file: number) => (flushed.push(real.fstatSync(file).ino), real.fsyncSync(file)) };
});

const place = () => join(folder, '.git/puffin-kept');

test('what the user commits after a crash counts, also when they went back to the old text', async () => {
  let isPlaced = false;
  await withFaults({ onStep: (name) => {
    isPlaced ||= name === 'after link' && existsSync(join(folder, 'changed.txt')) && readFileSync(join(folder, 'changed.txt'), 'utf8') === 'the work\n';
    return isPlaced ? 'die' : undefined;
  } }, () => doTake(take()).catch(() => {}));
  rmSync(join(folder, '.git/index.lock'));
  write('changed.txt', 'changed.txt\n');
  execFileSync('chmod', ['644', join(folder, 'changed.txt')]);
  git('commit', '-qm', 'the old one again', '--', 'changed.txt');
  await doTake(take());
  expect([readFileSync(join(folder, 'changed.txt'), 'utf8'), git('show', 'HEAD:changed.txt'), git('status', '--porcelain', '--', 'changed.txt')]).toEqual(['changed.txt\n', 'changed.txt', '']);
  // The rest of it is there.
  expect(readFileSync(join(folder, 'becomes-file'), 'utf8')).toBe('now a file\n');
});

test('what was replaced in a linked worktree stays when the user removes that worktree', async () => {
  git('stash', '-qu');
  git('switch', '-qc', 'elsewhere');
  const linked = join(room, 'linked');
  git('worktree', 'add', '-q', linked, 'main');
  const file = openSync(join(linked, 'changed.txt'), 'a');
  await doTake(take());
  writeSync(file, 'late\n');
  closeSync(file);
  const [saved] = await lateSaves(folder, 'main');
  git('worktree', 'remove', '--force', linked);
  expect(readFileSync(saved!.place, 'utf8')).toBe('changed.txt\nlate\n');
});

test('a repository that came in the place of the one that was looked at gets nothing', async () => {
  const at = await checkTake(take());
  renameSync(join(folder, '.git'), join(folder, '.git-before'));
  execFileSync('cp', ['-R', join(folder, '.git-before'), join(folder, '.git')]);
  const before = all();
  expect((await problemOf(doTake(take({ at }))))?.message).toMatch(/another one is there. Nothing was changed\.$/);
  expect(all()).toEqual(before);
});

test('only locks with exactly the names of Puffin are cleaned up', async () => {
  for (const name of ['puffin-lock-notes', 'puffin-lock-12345678.txt']) write(`.git/${name}`, 'mine\n');
  write('.git/puffin-lock-12345678', 'of an engine that died');
  await doTake(take());
  expect(readdirSync(join(folder, '.git')).filter((name) => name.startsWith('puffin-lock')).sort()).toEqual(['puffin-lock-12345678.txt', 'puffin-lock-notes']);
});

const day = (count: number) => ({ id: 'days', count });

test('emptying deletes only what Puffin made, in the place where it made it', async () => {
  // Of a worktree that a link leads to.
  const elsewhere = join(room, 'elsewhere');
  mkdirSync(join(elsewhere, 'a/puffin-kept/foreign'), { recursive: true });
  symlinkSync(elsewhere, join(folder, '.git/worktrees'));
  expect(await keptPlacesIn(folder)).toEqual([place()]);
  await doTake(take());
  const [mine] = await keptIn(place());
  // The same words in another folder.
  mkdirSync(join(place(), 'theirs/was'), { recursive: true });
  writeFileSync(join(place(), 'theirs/about.json'), JSON.stringify({ ...mine!.about, keptAt: 1 }));
  // And a link to it.
  symlinkSync(join(place(), 'theirs'), join(place(), 'link'));
  await emptyKept(place(), day(0));
  await emptyKept(place(), day(KEEP_DAYS - 1));
  await emptyKept(place(), { id: 'another', count: 900 }); // Of another data folder, that sees it for the first time.
  expect(readdirSync(place())).toHaveLength(3);
  expect((JSON.parse(readFileSync(join(place(), 'theirs/about.json'), 'utf8')) as object)).not.toHaveProperty('seen');
  expect(await deleteKept(place(), join(place(), 'theirs'))).toBe(false);
  await emptyKept(place(), day(KEEP_DAYS)); // The first day was not a whole one.
  expect(readdirSync(place())).toHaveLength(3);
  await emptyKept(place(), day(KEEP_DAYS + 1));
  expect(readdirSync(place()).sort()).toEqual(['link', 'theirs']);
  // A link in it is deleted, not what it leads to.
  symlinkSync(join(place(), 'theirs'), join(place(), 'theirs/was/link'));
  writeFileSync(join(place(), 'theirs/about.json'), JSON.stringify({ ...mine!.about, identity: identityOf(join(place(), 'theirs')) }));
  rmSync(join(place(), 'link'));
  await emptyKept(place(), day(0));
  await emptyKept(place(), day(KEEP_DAYS + 1));
  expect([readdirSync(place()), existsSync(join(elsewhere, 'a/puffin-kept/foreign'))]).toEqual([[], true]);
});

test('what a program writes in an old file long after an Accept is told once, and stays two weeks more', async () => {
  const file = openSync(join(folder, 'changed.txt'), 'a');
  await doTake(take({ of: 'the result' }));
  expect(await lateSaves(folder, 'main')).toEqual([]);
  const [thing] = await keptIn(place());
  const about = { ...thing!.about, seen: { days: 0 } };
  writeFileSync(join(thing!.folder, 'about.json'), JSON.stringify(about));
  writeSync(file, 'at last\n');
  closeSync(file);
  const [late] = await findLate(place());
  expect([late!.list.of, late!.list.repositoryId, late!.saved.map(({ path }) => path)]).toEqual(['the result', 'r', ['changed.txt']]);
  await markTold(late!);
  expect(await findLate(place())).toEqual([]);
  await emptyKept(place(), day(KEEP_DAYS));
  expect(readFileSync(late!.saved[0]!.place, 'utf8')).toBe('changed.txt\nat last\n');
});

test('on a disk that cannot give a file two names, nothing moves', async () => {
  const before = all();
  const { result } = await withFaults({ kind: 'link', code: 'ENOTSUP', isAlways: true, isCrash: false }, () => problemOf(doTake(take())));
  expect(result?.message).toMatch(/cannot give a file two names.*Nothing was changed\.$/);
  expect(all()).toEqual(before);
  expect(git('rev-parse', 'HEAD')).toBe(commits.from);
});

test('a job is on the disk before anything moves, also while someone else reads the database', () => {
  const data = join(room, 'data');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const store = new Store(data);
  const reader = new DatabaseSync(join(data, 'puffin.db'));
  reader.exec('begin; select * from job');
  flushed.length = 0;
  store.putJob({ id: 'j', kind: 'remove', top: '/nowhere', identity: '' });
  expect(flushed).toContain(lstatSync(join(data, 'puffin.db-wal')).ino);
  reader.close();
  store.close();
});
