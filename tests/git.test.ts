import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { asOneOperation, capture, changedFiles, deleteCheckpoint, git as engineGit, listFolder, once, repositoryOf, saveCheckpoint, settingsFilesOf, uncommittedIn, type Listed } from '../src/engine/git.ts';
import { parentsOf, treeOf } from '../src/engine/commits.ts';

let folder: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: folder, encoding: 'utf8' });
const write = (name: string, text: string) => writeFileSync(join(folder, name), text);

beforeEach(() => {
  folder = mkdtempSync(join(realpathSync.native(tmpdir()), 'puffin-git-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
});

function dirtyRepository() {
  git('init', '-q', '-b', 'main');
  write('.gitignore', 'secret.env\n');
  write('staged.txt', 'one\n');
  write('unstaged.txt', 'one\n');
  write('gone.txt', 'one\n');
  git('add', '.');
  git('commit', '-qm', 'start');
  write('staged.txt', 'one\ntwo\n');
  git('add', 'staged.txt');
  write('staged.txt', 'one\ntwo\nthree\n');
  write('unstaged.txt', 'changed\n');
  write('new.txt', 'new\n');
  write('secret.env', 'KEY=1\n');
  rmSync(join(folder, 'gone.txt'));
}

/** Everything about the repository that a user could notice. */
const visible = () => ({
  status: git('status', '--porcelain=v2', '--branch', '--ignored'),
  index: readFileSync(join(folder, '.git/index')).toString('base64'),
  staged: git('diff', '--cached'),
  unstaged: git('diff'),
  branches: git('branch', '-a'),
  stash: git('stash', 'list'),
});

test('a checkpoint holds staged, unstaged and new files and leaves everything as it was', async () => {
  dirtyRepository();
  const before = visible();
  const commit = await saveCheckpoint(folder, 'one', await capture(folder));
  expect(visible()).toEqual(before);
  expect(git('ls-tree', '-r', '--name-only', commit).trim().split('\n')).toEqual(['.gitignore', 'new.txt', 'staged.txt', 'unstaged.txt']);
  expect(git('show', `${commit}:staged.txt`)).toBe('one\ntwo\nthree\n');
  expect(git('for-each-ref', 'refs/puffin')).toContain('refs/puffin/checkpoints/one');
  await deleteCheckpoint(folder, 'one', commit);
  expect(git('for-each-ref', 'refs/puffin')).toBe('');
});

test('only what changed between two moments counts', async () => {
  dirtyRepository();
  const { tree: before } = await capture(folder);
  expect(await changedFiles(folder, folder, before, (await capture(folder)).tree)).toEqual([]);
  write('staged.txt', 'one\nthree\nfour\n');
  write('naïve name.txt', 'a\nb\n');
  write('picture.bin', '\0\x01');
  git('add', '.');
  git('commit', '-qm', 'the agent may commit');
  expect(await changedFiles(folder, folder, before, (await capture(folder)).tree)).toEqual([
    { path: 'naïve name.txt', added: 2, removed: 0, change: 'added' },
    { path: 'picture.bin', added: 0, removed: 0, change: 'added', isBinary: true },
    { path: 'staged.txt', added: 1, removed: 1, change: 'changed' },
  ]);
});

test('works in a new repository and in a folder inside one', async () => {
  git('init', '-q');
  mkdirSync(join(folder, 'inside'));
  const inside = join(folder, 'inside');
  expect(await repositoryOf(inside)).toBe(folder);
  const first = await capture(folder);
  const before = first.tree;
  expect(await saveCheckpoint(folder, 'first', first)).toMatch(/^[0-9a-f]{40}/);
  write('inside/a.txt', 'a\n');
  write('b.txt', 'b\n');
  expect((await changedFiles(folder, inside, before, (await capture(folder)).tree)).map((file) => file.path)).toEqual(['../b.txt', 'a.txt']);
});

test('a folder without git says so', async () => {
  await expect(repositoryOf(folder)).rejects.toMatchObject({ problem: { code: 'no-git' } });
});

test('git’s hooks and file watcher never run for the engine, whichever way they are set', async () => {
  dirtyRepository();
  const trap = join(folder, '.git/trap.sh');
  const sprung = join(folder, '.git/sprung');
  writeFileSync(trap, `#!/bin/sh\necho "$0 $@" >> '${sprung}'\n`);
  chmodSync(trap, 0o755);
  for (const hook of ['reference-transaction', 'post-index-change', 'pre-push', 'fsmonitor-watchman']) {
    writeFileSync(join(folder, '.git/hooks', hook), readFileSync(trap), { mode: 0o755 });
  }
  git('config', 'core.fsmonitor', trap);
  git('config', 'hook.mine.command', trap);
  git('config', '--add', 'hook.mine.event', 'reference-transaction');
  git('config', '--add', 'hook.mine.event', 'post-index-change');
  git('config', '--add', 'hook.mine.event', 'post-checkout');
  // Turning them on in the repository does not help.
  for (const name of ['mine', 'reference-transaction', 'post-index-change', 'post-checkout']) git('config', `hook.${name}.enabled`, 'true');
  git('config', 'diff.external', trap);
  rmSync(sprung, { force: true });
  await repositoryOf(folder);
  const before = await capture(folder);
  const commit = await saveCheckpoint(folder, 'one', before);
  write('new.txt', 'other\n');
  expect(await changedFiles(folder, folder, before.tree, (await capture(folder)).tree)).toHaveLength(1);
  await deleteCheckpoint(folder, 'one', commit);
  await engineGit(folder, ['worktree', 'add', '--quiet', '--detach', join(folder, '.git/another'), 'HEAD']);
  expect(existsSync(sprung) ? readFileSync(sprung, 'utf8') : '').toBe('');
  git('update-ref', 'refs/heads/other', 'HEAD'); // The trap itself does work.
  expect(existsSync(sprung)).toBe(true);
});

test('in one operation a question is asked once; not after it, and an error is not kept', async () => {
  let asked = 0;
  const ask = () => once('how often', () => Promise.resolve(++asked));
  let later!: Promise<number>;
  await asOneOperation(async () => {
    expect([await ask(), await ask()]).toEqual([1, 1]);
    await asOneOperation(async () => expect(await ask()).toBe(1)); // Part of the same one.
    const failing = () => once('fails', () => Promise.reject(new Error(`${++asked}`)));
    await expect(failing()).rejects.toThrow('2');
    await expect(failing()).rejects.toThrow('3');
    // Something that was started and not waited for.
    later = new Promise((done) => setTimeout(() => done(ask()), 50));
  });
  expect(await later).toBe(4);
  expect([await ask(), await ask()]).toEqual([5, 6]);
});

test('in one operation what a commit holds is asked once, and a branch that moved is looked up again', async () => {
  dirtyRepository();
  await asOneOperation(async () => {
    const first = git('rev-parse', 'HEAD').trim();
    const tree = await treeOf(folder, first);
    expect(await treeOf(folder, 'main')).toBe(tree);
    git('commit', '-qm', 'more');
    expect(await treeOf(folder, 'main')).not.toBe(tree);
    expect(await treeOf(folder, first)).toBe(tree);
    expect(await parentsOf(folder, git('rev-parse', 'HEAD').trim())).toEqual([first]);
  });
});

test('deleting a checkpoint never touches a branch or a ref that is something else now', async () => {
  dirtyRepository();
  const commit = await saveCheckpoint(folder, 'one', await capture(folder));
  const main = git('rev-parse', 'main');
  git('branch', 'innocent', commit);
  git('symbolic-ref', 'refs/puffin/checkpoints/one', 'refs/heads/innocent');
  await deleteCheckpoint(folder, 'one', commit).catch(() => {});
  expect(git('rev-parse', 'innocent').trim()).toBe(commit);
  expect(git('for-each-ref', 'refs/puffin')).toBe('');
  git('update-ref', 'refs/puffin/checkpoints/one', 'main');
  await expect(deleteCheckpoint(folder, 'one', commit)).rejects.toThrow();
  await expect(saveCheckpoint(folder, 'one', await capture(folder))).rejects.toThrow();
  expect(git('rev-parse', 'refs/puffin/checkpoints/one')).toBe(main);
});

test('a checkpoint has files that git was told to ignore changes of, and what was staged', async () => {
  dirtyRepository();
  git('commit', '-qm', 'staged');
  write('unstaged.txt', 'one\n');
  git('update-index', '--assume-unchanged', 'unstaged.txt');
  git('update-index', '--skip-worktree', 'staged.txt');
  write('unstaged.txt', 'assumed\n');
  write('staged.txt', 'skipped\n');
  write('.gitignore', 'secret.env\nx\n');
  git('add', '.gitignore');
  write('.gitignore', 'secret.env\ny\n');
  const before = visible();
  const commit = await saveCheckpoint(folder, 'one', await capture(folder));
  expect(visible()).toEqual(before);
  expect(git('show', `${commit}:unstaged.txt`)).toBe('assumed\n');
  expect(git('show', `${commit}:staged.txt`)).toBe('skipped\n');
  expect(git('show', `${commit}:.gitignore`)).toBe('secret.env\ny\n');
  expect(git('show', `${commit}^2:.gitignore`)).toBe('secret.env\nx\n');
});

test('it says what a checkpoint may not hold', async () => {
  dirtyRepository();
  expect((await capture(folder)).gaps).toEqual([]);
  const other = join(folder, 'module');
  execFileSync('git', ['init', '-q', other]);
  const inside = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: other });
  inside('commit', '-qm', 'x', '--allow-empty');
  git('-c', 'advice.addEmbeddedRepo=false', 'add', 'module');
  expect((await capture(folder)).gaps).toEqual([]);
  write('module/changed.txt', 'x');
  expect((await capture(folder)).gaps).toEqual(['submodules']);
  rmSync(other, { recursive: true });
});

/** A filter of the user, because those of a repository do not run. It runs while git reads the files, so it can change them at exactly that moment. */
function whileReading(script: string) {
  dirtyRepository();
  write('.gitattributes', 'a.dat filter=meanwhile\n');
  write('a.dat', 'x\n');
  const own = join(folder, '.git/own-settings');
  mkdirSync(join(own, 'git'), { recursive: true });
  execFileSync('git', ['config', '--file', join(own, 'git/config'), 'filter.meanwhile.clean', script]);
  vi.stubEnv('XDG_CONFIG_HOME', own);
}

test('files that change or go away while they are read are read again', async () => {
  whileReading('cat; if [ -e z-gone.txt ]; then rm z-gone.txt; echo more >> a.dat; fi');
  write('z-gone.txt', 'soon gone\n');
  const { tree, gaps } = await capture(folder);
  expect(existsSync(join(folder, 'z-gone.txt'))).toBe(false);
  expect(gaps).toEqual([]);
  expect(git('show', `${tree}:a.dat`)).toBe('x\nmore\n');
  expect(git('ls-tree', '--name-only', tree)).not.toContain('z-gone.txt');
});

test('when files never stop changing there still is a checkpoint, which says so', async () => {
  whileReading('cat; echo more >> a.dat');
  const captured = await capture(folder);
  expect(captured.gaps).toEqual(['changing-files']);
  expect(git('show', `${captured.tree}:unstaged.txt`)).toBe('changed\n');
});

test('a file that git may not read is a fault, not a change', async () => {
  dirtyRepository();
  chmodSync(join(folder, 'new.txt'), 0);
  await expect(capture(folder)).rejects.toMatchObject({ reason: 'Git could not read one of the files.' });
});

test('a change of the same size right after git add is seen, also later', async () => {
  dirtyRepository();
  const quick = () => {
    write('unstaged.txt', 'abcdefg\n');
    git('add', 'unstaged.txt');
    write('unstaged.txt', 'ABCDEFG\n');
    const { mtimeMs } = statSync(join(folder, 'unstaged.txt'));
    return Math.floor(mtimeMs / 1000) === Math.floor(statSync(join(folder, '.git/index')).mtimeMs / 1000) && git('ls-files', '--debug', 'unstaged.txt').includes(`mtime: ${Math.floor(mtimeMs / 1000)}:`);
  };
  while (!quick()); // Only when all of it is in the same second does git need the time of the index.
  await new Promise((done) => setTimeout(done, 1100));
  expect(git('show', `${(await capture(folder)).tree}:unstaged.txt`)).toBe('ABCDEFG\n');
});

test('during a merge conflict it still works, and says that what was staged is not there', async () => {
  dirtyRepository();
  git('commit', '-qam', 'mine');
  git('switch', '-qc', 'other', 'HEAD~1');
  write('staged.txt', 'theirs\n');
  git('commit', '-qam', 'theirs');
  try {
    git('merge', 'main');
  } catch {
    // The conflict is what we want.
  }
  const captured = await capture(folder);
  expect(captured).toMatchObject({ staged: null, gaps: ['staged'] });
  expect(git('show', `${captured.tree}:staged.txt`)).toContain('<<<<<<<');
});

test('a folder name that ends in a space or a line end is that folder', async () => {
  for (const name of ['one', 'one ', 'one\n']) {
    mkdirSync(join(folder, name));
    execFileSync('git', ['init', '-q'], { cwd: join(folder, name) });
  }
  for (const name of ['one', 'one ', 'one\n']) expect(await repositoryOf(join(folder, name))).toBe(join(folder, name));
});

test('an error of git shows no secret', async () => {
  git('init', '-q');
  const error: unknown = await engineGit(folder, ['fetch', 'https://user:hunter2@localhost:1/x']).catch((one: unknown) => one);
  expect(error).toMatchObject({ reason: expect.any(String) as string });
  expect(JSON.stringify([error, String(error), (error as Error).stack])).not.toContain('hunter2');
});

/** Things an agent can set up inside a project, each with a plain git command that would start the program. */
const TRAPS: Record<string, (trap: string) => string[]> = {
  'a nested repository that is a submodule': (trap) => {
    nested(trap);
    git('-c', 'advice.addEmbeddedRepo=false', 'add', 'lib');
    return ['status'];
  },
  'a submodule that asks to be looked into': (trap) => {
    nested(trap);
    write('.gitmodules', '[submodule "lib"]\n\tpath = lib\n\turl = ./x\n\tignore = none\n');
    git('-c', 'advice.addEmbeddedRepo=false', 'add', '.');
    return ['status'];
  },
  'a submodule whose .git file points elsewhere': (trap) => {
    nested(trap);
    renameSync(join(folder, 'lib/.git'), join(folder, 'elsewhere'));
    write('lib/.git', `gitdir: ${join(folder, 'elsewhere')}\n`);
    git('config', '--file', 'elsewhere/config', 'core.worktree', join(folder, 'lib'));
    git('-c', 'advice.addEmbeddedRepo=false', 'add', 'lib');
    return ['status'];
  },
  'settings that include a file of the project': (trap) => {
    git('config', 'include.path', '../more.txt');
    write('more.txt', `[filter "x"]\n\tclean = ${trap}\n`);
    return ['add', '--dry-run', '.'];
  },
  'a filter that is a script of the project': () => {
    git('config', 'filter.x.clean', './trap.sh');
    return ['add', '--dry-run', '.'];
  },
  'a filter with the name of LFS': (trap) => {
    write('.gitattributes', '*.txt filter=lfs\n');
    git('config', 'filter.lfs.clean', trap);
    git('config', 'filter.lfs.process', trap);
    return ['add', '--dry-run', '.'];
  },
};
function nested(trap: string) {
  const lib = (...args: string[]) => git('-C', 'lib', ...args);
  execFileSync('git', ['init', '-q', join(folder, 'lib')]);
  write('lib/.gitattributes', '*.txt filter=x\n');
  write('lib/a.txt', 'one\n');
  lib('add', '.');
  lib('commit', '-qm', 'one');
  lib('config', 'filter.x.clean', trap);
  lib('config', 'filter.x.process', trap);
  lib('config', 'core.fsmonitor', trap);
  write('lib/a.txt', 'two\n');
}

test.each(Object.keys(TRAPS))('no program runs for a checkpoint because of %s', async (name) => {
  dirtyRepository();
  write('.gitattributes', '*.txt filter=x\n');
  const sprung = join(folder, '.git/sprung');
  write('trap.sh', `#!/bin/sh\necho x >> '${sprung}'\ncat\n`);
  chmodSync(join(folder, 'trap.sh'), 0o755);
  const proof = TRAPS[name]!(join(folder, 'trap.sh'));
  rmSync(sprung, { force: true });
  write('unstaged.txt', 'again\n');
  // A program named git-lfs may be missing here; that one is allowed to run and to fail.
  const captured = await capture(folder).catch((error: unknown) => {
    if (!name.includes('LFS')) throw error;
  });
  if (captured) expect(captured.gaps).toEqual(existsSync(join(folder, 'lib')) ? ['submodules'] : []);
  if (captured && !existsSync(join(folder, 'lib'))) expect(git('show', `${captured.tree}:unstaged.txt`)).toMatch(name.includes('LFS') ? /^version .*lfs/ : /^again\n$/);
  if (existsSync(join(folder, 'lib'))) expect((await uncommittedIn(join(folder, 'lib')))?.changed).toEqual(['a.txt']);
  expect(existsSync(sprung)).toBe(false);
  try {
    git(...proof);
  } catch {
    // Whether git is content with what the trap says does not matter.
  }
  expect(existsSync(sprung)).toBe(true);
});

test('a folder that looks like a repository from the inside is not one, and nothing is looked for in it', async () => {
  const bare = join(folder, 'bare');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  execFileSync('git', ['config', '--file', join(bare, 'config'), 'core.bare', 'false']);
  execFileSync('git', ['config', '--file', join(bare, 'config'), 'core.worktree', bare]);
  await expect(repositoryOf(bare)).rejects.toMatchObject({ problem: { code: 'no-git' } });
  mkdirSync(join(folder, 'plain'));
  expect(await uncommittedIn(join(folder, 'plain'))).toBeNull();
});

test('git itself is not taken from a folder that a project fills', async () => {
  const bin = join(folder, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  for (const at of [bin, folder]) writeFileSync(join(at, 'git'), `#!/bin/sh\ntouch '${join(folder, 'sprung')}'\n`, { mode: 0o755 });
  git('init', '-q');
  vi.stubEnv('PATH', `${bin}:.:${process.env.PATH}`);
  await capture(folder);
  expect(existsSync(join(folder, 'sprung'))).toBe(false);
});

test('files that became a folder, a link or a nested repository are in the checkpoint as they are', async () => {
  dirtyRepository();
  write('was-file', 'x');
  mkdirSync(join(folder, 'was-folder'));
  write('was-folder/a', 'x');
  mkdirSync(join(folder, 'was-real'));
  write('was-real/a', 'x');
  git('add', '.');
  for (const name of ['was-file', 'was-folder', 'was-real']) rmSync(join(folder, name), { recursive: true });
  mkdirSync(join(folder, 'was-file'));
  write('was-file/b', 'x');
  write('was-folder', 'x');
  symlinkSync('was-file', join(folder, 'was-real'));
  execFileSync('git', ['init', '-q', join(folder, 'empty')]);
  const { tree, gaps } = await capture(folder);
  expect(gaps).toEqual(['submodules']);
  expect(git('ls-tree', '-r', '--name-only', tree).trim().split('\n')).toEqual(['.gitignore', 'new.txt', 'staged.txt', 'unstaged.txt', 'was-file/b', 'was-folder', 'was-real']);
});

test('all files that git reads the settings of a repository from are known, also one that is not there yet', async () => {
  git('init', '-q');
  git('config', 'include.path', '../later.txt');
  expect(await settingsFilesOf(folder)).toEqual([join(folder, '.git/config'), join(folder, 'later.txt')]);
});

test('a folder is listed again when it can have changed since, also where the clock of the disk ticks slowly', async () => {
  const listed: Listed = new Map();
  const names = async () => [...new Set((await listFolder(folder, listed)).values())];
  // The same time as before the change, as when both were in one tick.
  const change = (at: Date, work: () => void) => { work(); utimesSync(folder, at, at); };
  const now = new Date();
  change(now, () => write('Foo', ''));
  expect(await names()).toEqual(['Foo']);
  change(now, () => renameSync(join(folder, 'Foo'), join(folder, 'foo')));
  expect(await names()).toEqual(['foo']);
  const longAgo = new Date(Date.now() - 60_000);
  change(longAgo, () => {});
  const known = await listFolder(folder, listed);
  expect(await listFolder(folder, listed)).toBe(known);
  change(now, () => write('more', ''));
  expect((await names()).sort()).toEqual(['foo', 'more']);
});
