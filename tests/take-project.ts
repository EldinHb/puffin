import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { withOwnSettings } from '../src/engine/git.ts';
import type { InTheWay, Take } from '../src/engine/take.ts';

// A project for each test of Accept, with a user who is in the middle of something.

export let room: string;
export let folder: string;
export const gitIn = (cwd: string) => (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
export const git = (...args: string[]) => gitIn(folder)(...args);
export function write(path: string, text: string, place = folder) {
  mkdirSync(dirname(join(place, path)), { recursive: true });
  writeFileSync(join(place, path), text);
}

/** Every file in a folder, with its kind, its content and its rights. */
export function filesOf(place: string, path = ''): Record<string, string> {
  return Object.assign(
    {},
    ...readdirSync(join(place, path)).map((name) => {
      const one = path ? `${path}/${name}` : name;
      if (one === '.git') return {};
      const stat = lstatSync(join(place, one));
      if (stat.isSymbolicLink()) return { [one]: `link ${readlinkSync(join(place, one))}` };
      if (stat.isDirectory()) return { [`${one}/`]: '', ...filesOf(place, one) };
      return { [one]: `${(stat.mode & 0o777).toString(8)} ${readFileSync(join(place, one)).toString('latin1')}` };
    }),
  ) as Record<string, string>;
}

/** Everything a user could notice. */
export const all = (place = folder) => ({
  files: filesOf(place),
  status: gitIn(place)('status', '--porcelain=v2', '--branch', '--ignored'),
  left: readdirSync(join(place, '.git')).filter((name) => /lock|puffin/.test(name) && name !== 'puffin-kept'), // That one stays for two weeks.
});

/** How far an Accept got here. Breaking off before and after something that writes nothing is the same. */
export function halfway(place: string, before: string) {
  const own = join(place, '.git');
  const isOldIndex = readFileSync(join(own, 'index')).equals(readFileSync(join(before, '.git/index')));
  return JSON.stringify([filesOf(place), Object.keys(filesOf(own)).filter((name) => /puffin|lock/.test(name)).map((name) => name.replace(/(prepared|lock)-[0-9a-f]{8}/, '$1')), readFileSync(join(own, 'refs/heads/main'), 'utf8'), isOldIndex]);
}

/** A repository with work that changes all kinds of files, and a user who is in the middle of something else. */
function makeProject() {
  mkdirSync(folder);
  git('init', '-qb', 'main');
  write('.gitignore', '.env\nbuild/\n');
  for (const name of ['changed.txt', 'deep/in/deleted.txt', 'becomes-folder', 'becomes-file/one.txt', 'becomes-link.txt', 'mine-unstaged.txt', 'mine-staged.txt', 'mine-deleted.txt', 'mine-both.txt']) write(name, `${name}\n`);
  git('add', '.');
  git('commit', '-qm', 'start');
  const from = git('rev-parse', 'HEAD');
  // The work of the agent, made in another place.
  git('worktree', 'add', '-q', '-b', 'work', join(room, 'copy'));
  const copy = join(room, 'copy');
  write('changed.txt', 'the work\n', copy);
  write('new/ünïcode and\n.txt', 'odd name\n', copy);
  for (const name of ['deep/in/deleted.txt', 'becomes-folder', 'becomes-link.txt', 'becomes-file']) rmSync(join(copy, name), { recursive: true });
  write('becomes-folder/inside.txt', 'now a folder\n', copy);
  write('becomes-file', 'now a file\n', copy);
  symlinkSync('changed.txt', join(copy, 'becomes-link.txt'));
  chmodSync(join(copy, 'changed.txt'), 0o755);
  gitIn(copy)('add', '.');
  gitIn(copy)('commit', '-qm', 'work');
  const to = git('rev-parse', 'work');
  git('worktree', 'remove', copy);
  git('branch', '-qD', 'work');
  // What the user is doing.
  write('mine-unstaged.txt', 'mine\n');
  write('mine-staged.txt', 'mine\n');
  write('mine-both.txt', 'mine 1\n');
  git('add', 'mine-staged.txt', 'mine-both.txt');
  write('mine-both.txt', 'mine 2\n');
  rmSync(join(folder, 'mine-deleted.txt'));
  write('mine-new.txt', 'mine\n');
  write('.env', 'KEY=1\n');
  write('build/out.js', 'built\n');
  return { from, to };
}

export let commits: { from: string; to: string };
export const take = (more: Partial<Take> = {}): Take => ({ repositoryId: 'r', repository: folder, branch: 'main', ...commits, ...more });
export let template: string;
/** Two names of one file stay that, which the lock depends on. Without another program, because this happens hundreds of times. */
export function copy(from: string, to: string, linked = new Map<number, string>()) {
  const about = lstatSync(from);
  if (about.isDirectory()) {
    mkdirSync(to);
    for (const name of readdirSync(from)) copy(join(from, name), join(to, name), linked);
  } else if (about.isSymbolicLink()) return symlinkSync(readlinkSync(from), to);
  else if (linked.has(about.ino)) return linkSync(linked.get(about.ino)!, to);
  else {
    copyFileSync(from, to);
    if (about.nlink > 1) linked.set(about.ino, to);
  }
  chmodSync(to, about.mode);
  utimesSync(to, about.atime, about.mtime);
}

/** For the next `git` and `write`. */
export const setFolder = (path: string) => (folder = path);

beforeAll(async () => {
  room = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-take-'));
  folder = join(room, 'template');
  commits = makeProject();
  template = folder;
  await withOwnSettings(template, { filters: false }, () => Promise.resolve()); // It asks git something once, and the steps are counted.
});
afterAll(() => rmSync(room, { recursive: true, force: true }));
beforeEach(() => {
  folder = join(room, 'project');
  copy(template, folder);
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

export const problemOf = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error as InTheWay);

export const MINE = ['mine-unstaged.txt', 'mine-staged.txt', 'mine-both.txt', 'mine-new.txt', '.env', 'build/out.js'];
