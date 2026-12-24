import { lstatSync, type Stats } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, open, readdir, readlink, rename, rm, rmdir, stat, symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { asInput, git, seeAllFiles, withOwnSettings } from './git.ts';

// Moves a branch of the user to another commit, with the files in the folder where that branch is
// checked out. This is the only place where Puffin writes in the user's own folder.
//
// What the user is working on never changes: first every file is looked at, and one of them that is
// not as the branch has it stops everything. Then each file is replaced in one step, after a last look.
// Whatever breaks this off, each file is either the old one or the new one, so doing it again finishes
// it, and doing it the other way round undoes it. Git's own lock keeps other git commands out until
// then, also after a crash.

export interface Take {
  repositoryId: string;
  /** The top of the user's repository. */
  repository: string;
  branch: string;
  /** What the branch is at, and what it becomes. */
  from: string;
  to: string;
  /** It brings back what an earlier one did. */
  isUndo?: boolean;
}

export const undoing = (take: Take): Take => ({ ...take, from: take.to, to: take.from, isUndo: !take.isUndo });

interface Entry {
  mode: string;
  oid: string;
}

interface Change {
  path: string;
  /** Null when there is no such file. */
  from: Entry | null;
  to: Entry | null;
}

/** It broke off, and could not be undone either. */
export class TornError extends Error {
  constructor(readonly problem: ProblemError, options?: ErrorOptions) {
    super('A change in the folder of the user is half done.', options);
  }
}

/** The user has something else in these places. */
export class InTheWay extends ProblemError {
  constructor(readonly paths: string[], message: string, fix: string) {
    super('cannot-accept', message, fix);
  }
}

const refuse = (message: string, fix: string) => new ProblemError('cannot-accept', message, fix);
const BUSY = () => refuse('Another git command is busy in your folder. Nothing was changed.', 'Try again when it is done.');

/** Throws when it is not possible now. Changes nothing. */
export async function checkTake(take: Take) {
  const folder = await folderWith(take.repository, take.branch);
  await checkBranch(take);
  if (!folder) return;
  if (await exists(join(await gitDirOf(folder), 'index.lock'))) throw BUSY();
  await lookAt(folder, await changesOf(take));
}

/** After a crash: whether anything of it was done. */
export async function hasBegun(take: Take): Promise<boolean> {
  if ((await checkBranch(take).catch(() => 'before')) !== 'before') return true;
  const folder = await folderWith(take.repository, take.branch).catch(() => null);
  if (!folder) return false;
  const states = await stateOf(folder, await changesOf(take), new Set());
  return [...states.values()].some(({ isNew }) => isNew);
}

/** Brings the branch back, when the files cannot be finished. What was written stays, as changes that are not committed. */
export const leaveAsChanges = (take: Take) => moveBranch(undoing(take));

/** Does it all, or throws and leaves everything as it was. Finishes what an earlier try left half done. */
export async function doTake(take: Take) {
  const folder = await folderWith(take.repository, take.branch);
  if (!folder) return moveBranch(take);
  const own = await gitDirOf(folder);
  const room = join(own, 'puffin-accept');
  await lockIndex(own, room);
  try {
    // Someone could have switched branches just before the lock.
    if ((await folderWith(take.repository, take.branch)) !== folder) throw BUSY();
    if ((await checkBranch(take)) === 'further') return; // The user went on from there, so the files are theirs.
    const changes = await changesOf(take);
    const seen = await lookAt(folder, changes);
    const waiting = changes.filter(({ path }) => seen.get(path)!.isOld);
    const [files, index] = [join(room, 'new'), join(room, 'index')];
    await makeFiles(folder, take.to, changes, waiting, files, index);
    await moveBranch(take);
    const done: (() => Promise<void>)[] = [];
    try {
      // First what goes, because a folder can take the place of a file, and the other way round.
      for (const [number, one] of [...waiting.filter(({ to }) => !to), ...waiting.filter(({ to }) => to)].entries()) {
        done.push(await replaceFile(folder, one, files, join(room, 'old', String(number)), seen.get(one.path)!.stat));
      }
      await finishIndex(folder, index, join(own, 'index'));
    } catch (error) {
      try {
        for (const undo of done.reverse()) await undo();
        for (const { path, from } of waiting) if (!from) await dropEmptyFolders(folder, dirname(path));
        await moveBranch(undoing(take));
      } catch (second) {
        throw new TornError(error instanceof ProblemError ? error : refuse(`Puffin could not write in ${folder}.`, 'See whether the disk is full, then accept again.'), { cause: second });
      }
      throw error;
    }
    for (const { path, to } of changes) if (!to) await dropEmptyFolders(folder, dirname(path));
  } finally {
    // While the lock is there, the next one needs our mark to see whose it is.
    const lock = join(own, 'index.lock');
    const isOpen = await unlink(lock).then(() => true, () => unlink(lock).then(() => true, () => false));
    if (isOpen) await rm(room, { recursive: true, force: true }).catch(() => {});
  }
}

const exists = (path: string) => lstat(path).then(() => true, () => false);
const gitDirOf = (folder: string) => git(folder, ['rev-parse', '--absolute-git-dir']);

/** The folder where this branch is checked out, or null when it is nowhere. */
async function folderWith(repository: string, branch: string): Promise<string | null> {
  for (const one of (await git(repository, ['worktree', 'list', '--porcelain', '-z'])).split('\0\0')) {
    const lines = one.split('\0');
    const folder = lines.find((line) => line.startsWith('worktree '))?.slice('worktree '.length);
    if (!folder || lines.includes('bare') || !(await exists(folder))) continue;
    const own = await gitDirOf(folder).catch(() => null);
    if (!own) continue; // It lost its connection with the repository.
    // During a rebase or a bisect the branch is not checked out, and git still comes back to it.
    for (const name of ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']) {
      const at = await textIn(join(own, name));
      if (at === branch || at === `refs/heads/${branch}`) throw refuse(`You are in the middle of a ${name.startsWith('BISECT') ? 'bisect' : 'rebase'} of ${branch} in ${folder}. Nothing was changed.`, 'Finish or abort it, then accept again.');
    }
    if (!lines.includes(`branch refs/heads/${branch}`)) continue;
    for (const [name, what] of [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const) {
      if (await exists(join(own, name))) throw refuse(`You are in the middle of a ${what} in ${folder}. Nothing was changed.`, 'Finish or abort it, then accept again.');
    }
    return folder;
  }
  return null;
}

async function textIn(path: string): Promise<string | null> {
  const file = await open(path).catch(() => null);
  if (!file) return null;
  try {
    return (await file.readFile('utf8')).trim();
  } finally {
    await file.close();
  }
}

const commitOf = (repository: string, branch: string) => git(repository, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]).catch(() => null);

/** Whether the branch still has to move, is there already, or has newer commits on top of that. */
async function checkBranch({ repository, branch, from, to, isUndo }: Take): Promise<'before' | 'there' | 'further'> {
  const now = await commitOf(repository, branch);
  if (now === from) return 'before';
  if (now === to) return 'there';
  if (now && !isUndo && (await git(repository, ['merge-base', '--is-ancestor', to, now]).then(() => true, () => false))) return 'further';
  throw refuse(now ? `${branch} just got another commit. Nothing was changed.` : `The branch ${branch} is not there any more. Nothing was changed.`, 'Try again.');
}

async function moveBranch(take: Take) {
  if ((await checkBranch(take)) !== 'before') return;
  await git(take.repository, ['update-ref', '-m', 'puffin: accept', `refs/heads/${take.branch}`, take.to, take.from]).catch(() => {
    throw BUSY();
  });
}

/**
 * Git's own lock: other git commands wait or stop while it is there. It is made from a file of ours, so
 * that after a crash it can be told from the lock of another command.
 */
async function lockIndex(own: string, room: string) {
  const lock = join(own, 'index.lock');
  const mark = join(room, 'lock');
  const [ours, there] = await Promise.all([stat(mark).catch(() => null), stat(lock).catch(() => null)]);
  if (there) {
    if (ours?.ino !== there.ino) throw BUSY();
    await unlink(lock);
  }
  await rm(room, { recursive: true, force: true });
  await mkdir(join(room, 'old'), { recursive: true, mode: 0o700 });
  await (await open(mark, 'wx')).close();
  await link(mark, lock).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'EEXIST' ? BUSY() : error;
  });
}

async function changesOf({ repository, from, to }: Take): Promise<Change[]> {
  const parts = (await git(repository, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', from, to])).split('\0').filter(Boolean);
  const entry = (mode: string, oid: string) => (/^0+$/.test(mode) ? null : { mode, oid });
  return parts.flatMap((about, index) => {
    if (index % 2) return [];
    const [oldMode, mode, oldOid, oid] = about.slice(1).split(' ') as [string, string, string, string];
    return [{ path: parts[index + 1]!, from: entry(oldMode, oldOid), to: entry(mode, oid) }];
  });
}

interface State {
  /** The file as the branch has it now, or as it becomes. One of the two, or both when only the index differs. */
  isOld: boolean;
  isNew: boolean;
  stat: Stats | null;
}

/** Throws with the names when the user has something else in one of these places. */
async function lookAt(folder: string, changes: Change[]): Promise<Map<string, State>> {
  const inTheWay = new Set<string>();
  const states = await stateOf(folder, changes, inTheWay);
  if (!inTheWay.size) return states;
  const known = new Set((await git(folder, ['ls-files', '-z'])).split('\0'));
  throw inTheirWay([...inTheWay], known);
}

/** How each file is now, read as git would add it. Adds what is something else to `inTheWay`. */
async function stateOf(folder: string, changes: Change[], inTheWay: Set<string>): Promise<Map<string, State>> {
  const paths = new Set(changes.map(({ path }) => path));
  const going = new Set(changes.flatMap(({ path, to }) => (to ? [] : [path])));
  const stats = new Map<string, Stats | null>();
  for (const { path, to } of changes) {
    const { file, blockedBy } = await placeOf(folder, path, going);
    if (blockedBy) inTheWay.add(blockedBy);
    stats.set(path, file);
    if (file?.isDirectory() && to) for (const one of await filesIn(folder, path)) if (!going.has(one)) inTheWay.add(one);
  }
  const entries = (output: string) => {
    const found = new Map<string, Entry & { isLeftOut: boolean }>();
    for (const line of output.split('\0').filter(Boolean)) {
      const [mark, mode, oid, stage] = line.slice(0, line.indexOf('\t')).split(' ') as [string, string, string, string];
      if (stage !== '0') throw refuse(`You are in the middle of a merge in ${folder}. Nothing was changed.`, 'Finish or abort it, then accept again.');
      const path = line.slice(line.indexOf('\t') + 1);
      if (paths.has(path)) found.set(path, { mode, oid, isLeftOut: mark === 'S' });
    }
    return found;
  };
  const { staged, now } = await withOwnSettings(folder, { filters: true, isReadOnly: true }, async (run) => {
    const list = async () => entries(await run(['ls-files', '-t', '--stage', '-z']));
    const staged = await list();
    await seeAllFiles(folder, run);
    const readable = changes.filter(({ path }) => stats.get(path) && !stats.get(path)!.isDirectory()).map(({ path }) => path);
    const gone = changes.filter(({ path }) => !readable.includes(path) && !staged.get(path)?.isLeftOut).map(({ path }) => path);
    if (gone.length) await run(['update-index', '--force-remove', '-z', '--stdin'], asInput(gone));
    if (readable.length) await run(['update-index', '--add', '--replace', '-z', '--stdin'], asInput(readable));
    return { staged, now: await list() };
  });
  const same = (one: Entry | null | undefined, other: Entry | null) => (one ? one.oid === other?.oid && one.mode === other.mode : !other);
  const states = new Map<string, State>();
  for (const { path, from, to } of changes) {
    const file = now.get(path);
    const index = staged.get(path);
    if ((!same(file, from) && !same(file, to)) || (!same(index, from) && !same(index, to))) inTheWay.add(path);
    // A file that a sparse checkout leaves out is not written either.
    const isLeftOut = index?.isLeftOut === true && !stats.get(path);
    states.set(path, { isOld: !same(file, to) && !isLeftOut, isNew: same(file, to), stat: stats.get(path)! });
  }
  return states;
}

function inTheirWay(paths: string[], known: Set<string>) {
  const some = `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;
  const isNew = paths.every((path) => !known.has(path));
  return isNew
    ? new InTheWay(paths, `You have ${some} in your own folder, which git does not have there, and this work wants to write in the same place. Nothing was changed.`, `Move or commit ${paths.length === 1 ? 'that file' : 'those files'}, then accept again.`)
    : new InTheWay(paths, `You are changing ${some} yourself. Nothing was changed.`, `Commit or undo your change in ${paths.length === 1 ? 'that file' : 'those files'}, then accept again.`);
}

/** What is at a path now, and what is in the way above it: a file, or a link that could lead out of the folder. */
async function placeOf(folder: string, path: string, going: Set<string>): Promise<{ file: Stats | null; blockedBy: string | null }> {
  const parts = path.split('/');
  for (let count = 1; count < parts.length; count++) {
    const above = parts.slice(0, count).join('/');
    const there = await lstat(join(folder, above)).catch(() => null);
    if (!there) return { file: null, blockedBy: null };
    if (!there.isDirectory()) return { file: null, blockedBy: going.has(above) || going.has(path) ? null : above };
  }
  const file = await lstat(join(folder, path)).catch(() => null);
  if (!file || going.has(path)) return { file, blockedBy: null };
  // Where capitals do not count, this can be another file, under the name that it is losing.
  const names = await readdir(join(folder, dirname(path)));
  const other = names.includes(parts.at(-1)!) ? undefined : names.find((name) => name.toLowerCase() === parts.at(-1)!.toLowerCase());
  return { file: other && going.has([...parts.slice(0, -1), other].join('/')) ? null : file, blockedBy: null };
}

async function filesIn(folder: string, path: string): Promise<string[]> {
  const inside = await readdir(join(folder, path), { withFileTypes: true });
  return (await Promise.all(inside.map((one) => (one.isDirectory() ? filesIn(folder, `${path}/${one.name}`) : Promise.resolve([`${path}/${one.name}`]))))).flat();
}

/** Writes the new files beside the project, and the index that goes with them. */
async function makeFiles(folder: string, commit: string, changes: Change[], waiting: Change[], files: string, index: string) {
  await withOwnSettings(folder, { filters: true }, async (run, own) => {
    const whole: [string, string][] = [['core.splitIndex', 'false']];
    const left = (await run(['ls-files', '-t', '-z'])).split('\0').filter((line) => line.startsWith('S ')).map((line) => line.slice(2));
    const lines = changes.map(({ path, to }) => `${to?.mode ?? '0'} ${to?.oid ?? '0'.repeat(commit.length)}\t${path}\0`);
    await run(['update-index', '-z', '--index-info'], [...lines.filter((line) => line.startsWith('0 ')), ...lines.filter((line) => !line.startsWith('0 '))].join(''), { settings: whole });
    await mkdir(files, { mode: 0o700 });
    const written = waiting.flatMap(({ path, to }) => (to ? [path] : []));
    // The new attributes say how the new files are written.
    if (written.length) await run(['checkout-index', '--force', '-z', '--stdin', `--prefix=${files}/`], asInput(written), { env: { GIT_ATTR_SOURCE: commit } });
    const kept = left.filter((path) => changes.some((one) => one.path === path && one.to));
    if (kept.length) await run(['update-index', '--skip-worktree', '-z', '--stdin'], asInput(kept), { settings: whole });
    await copyFile(own, index);
  });
}

/** Returns what undoes it. */
async function replaceFile(folder: string, { path, to }: Change, files: string, old: string, seen: Stats | null): Promise<() => Promise<void>> {
  const place = join(folder, path);
  if (seen && !seen.isDirectory()) await keep(place, old);
  const putBack = async () => {
    if (!seen || seen.isDirectory()) return unlink(place).catch(() => {});
    await mkdir(dirname(place), { recursive: true });
    if (lstatSync(place, { throwIfNoEntry: false })?.isDirectory()) await removeEmpty(place);
    await move(old, place);
  };
  if (to) {
    await mkdir(dirname(place), { recursive: true });
    if (seen?.isDirectory()) await removeEmpty(place);
    await move(join(files, path), place);
  } else if (seen) {
    await unlink(place);
  }
  // The old one is still the same file, so this also sees what was written in it until just now.
  const now = seen?.isFile() ? lstatSync(old) : null;
  if (now && seen && (now.size !== seen.size || now.mtimeMs !== seen.mtimeMs)) {
    await putBack();
    throw new InTheWay([path], `You are changing ${path} yourself. Nothing was changed.`, 'Commit or undo your change in that file, then accept again.');
  }
  return putBack;
}

/** A second name for the same file. Not every disk knows that, and then it is a copy. */
async function keep(from: string, to: string) {
  if (lstatSync(from).isSymbolicLink()) return symlink(await readlink(from), to);
  await link(from, to).catch(async () => {
    const { mode, atime, mtime } = await stat(from);
    await copyFile(from, to);
    await chmod(to, mode);
    const file = await open(to, 'r+');
    await file.utimes(atime, mtime).finally(() => file.close());
  });
}

/** In one step, so that nobody sees half a file. Git's folder can be on another disk than the project. */
async function move(from: string, to: string) {
  try {
    await rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    const near = join(dirname(to), `.puffin-${process.pid}`);
    if (lstatSync(from).isSymbolicLink()) await symlink(await readlink(from), near);
    else await copyFile(from, near);
    await rename(near, to);
    await unlink(from);
  }
}

/** A folder with nothing but empty folders in it. */
async function removeEmpty(folder: string) {
  for (const one of await readdir(folder)) await removeEmpty(join(folder, one));
  await rmdir(folder);
}

async function dropEmptyFolders(folder: string, path: string) {
  for (let up = path; up !== '.'; up = dirname(up)) {
    const isGone = await rmdir(join(folder, up)).then(() => true, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
    if (!isGone) return;
  }
}

/** Puts the new index in place, with what git remembers about each file, so that it need not read them again. */
async function finishIndex(folder: string, made: string, index: string) {
  await withOwnSettings(folder, { filters: true }, (run) =>
    run(['update-index', '-q', '--refresh'], undefined, { env: { GIT_INDEX_FILE: made }, settings: [['core.splitIndex', 'false']] }).catch(() => {}), // It fails when the user has other changes.
  );
  const mode = await stat(index).then((one) => one.mode & 0o777, () => 0o644);
  await chmod(made, mode);
  await rename(made, index);
}
