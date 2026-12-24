import { constants, type Stats } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, rmdir, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { asInput, git, GitError, LOCKED, seeAllFiles, withOwnSettings } from './git.ts';
import { logFault } from './log.ts';

// Moves a branch of the user to another commit, with the files in the folder where that branch is
// checked out. This is the only place where Puffin writes in the user's own folder.
//
// What the user is working on never changes: first every file is looked at, and one of them that is
// not as the branch has it stops everything. After that look a program can still save something, so a
// file is never written over: the old one moves away, as it is at that moment, and the new one only
// comes where nothing is. What moved away is looked at again, and goes back when it is not what was seen.
// Whatever breaks this off, each file is the old one, the new one, or moved away and written down, so
// doing it again finishes it, and doing it the other way round undoes it. Git's own lock keeps other git
// commands out until then, also after a crash.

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

/** A version of a file that the user saved while Puffin was replacing it, and where it is now. */
export interface Saved {
  path: string;
  place: string;
}

/** Throws when it is not possible now. Changes nothing. */
export const checkTake = (take: Take) => inWords(async () => {
  const folder = await folderWith(take.repository, take.branch);
  await checkBranch(take);
  if (!folder) return;
  if (await exists(join(await gitDirOf(folder), 'index.lock'))) throw BUSY();
  await lookAt(folder, await changesOf(take));
});

/** After a crash: whether anything of it was done, and whether that is all of it. */
export async function stateOfTake(take: Take): Promise<'before' | 'begun' | 'done'> {
  const folder = await folderWith(take.repository, take.branch).catch(() => null);
  const isBroken = folder !== null && (await exists(listIn(roomIn(await gitDirOf(folder)))));
  const at = await checkBranch(take).catch(() => 'before');
  return isBroken ? 'begun' : at === 'before' ? 'before' : 'done';
}

/**
 * For one that cannot be finished or undone: brings the branch back. What was written stays, as changes
 * that are not committed. Returns whether there is any of that.
 */
export async function leaveAsChanges(take: Take, saved: Saved[] = []): Promise<boolean> {
  const folder = await folderWith(take.repository, take.branch);
  if (!folder) return moveBranch(undoing(take)).then(() => false);
  let isLeft = false;
  await locked(folder, saved, async () => {
    const at = await checkBranch(take).catch(() => null); // Null when the user went on without it.
    if (at === 'there') await moveBranch(undoing(take));
    isLeft = [...(await stateOf(folder, await changesOf(take), new Set())).values()].some(({ isNew, isOld }) => isNew && !isOld);
  });
  return isLeft;
}

/**
 * Does it all, or throws and leaves everything as it was. Finishes what an earlier try left half done.
 * What the user saved in between, and could not go back in its place, is added to `saved`.
 */
export const doTake = (take: Take, saved: Saved[] = []) => inWords(async () => {
  const folder = await folderWith(take.repository, take.branch);
  if (!folder) return moveBranch(take);
  await locked(folder, saved, async (own, room, wasBroken) => {
    // Someone could have switched branches just before the lock.
    if ((await folderWith(take.repository, take.branch)) !== folder) throw BUSY();
    const at = await checkBranch(take);
    if (at !== 'before' && !wasBroken) return; // It was finished, so the files are the user's.
    const all = await changesOf(take);
    // When the user committed on top of what is half done, it can only be finished: all but what they are changing.
    const theirs = new Set<string>();
    const seen = at === 'further' ? await stateOf(folder, all, theirs) : await lookAt(folder, all);
    const changes = all.filter(({ path }) => !theirs.has(path));
    const waiting = changes.filter(({ path }) => seen.get(path)!.isOld);
    // First what goes, because a folder can take the place of a file, and the other way round.
    const steps = [...waiting.filter(({ to }) => !to), ...waiting.filter(({ to }) => to)].map((change, number) => ({ ...change, number, seen: seen.get(change.path)!.stat }));
    const index = join(room, 'index');
    await makeFiles(folder, take.to, changes, waiting, join(room, 'new'), index);
    await writeFile(join(room, 'list-new'), JSON.stringify(steps.map(({ path, number, seen }): Listed => ({ path, number, mark: seen && !seen.isDirectory() ? markOf(seen) : null }))));
    // From here until the end this says that something is half done.
    await rename(join(room, 'list-new'), listIn(room));
    await moveBranch(take);
    const done: (() => Promise<void>)[] = [];
    try {
      for (const one of steps) await replaceFile(folder, room, one, saved, done);
      for (const old of await movedAway(folder, room)) if (old.isChanged) throw inTheirWay([old.path], new Set([old.path]));
      await finishIndex(folder, index, join(own, 'index'));
    } catch (error) {
      try {
        for (const undo of done.reverse()) await undo();
        for (const { path, from } of waiting) if (!from) await dropEmptyFolders(folder, dirname(path));
        await moveBranch(undoing(take));
      } catch (second) {
        const why = inOurWords(error);
        throw new TornError(why instanceof ProblemError ? why : refuse(`Puffin could not write in ${folder}.`, 'See whether the disk is full, then accept again.'), { cause: second });
      }
      throw error;
    }
    for (const { path, to } of changes) if (!to) await dropEmptyFolders(folder, dirname(path));
    await setAside(folder, own, room, saved).catch((error: unknown) => logFault('setting the old files aside', error));
  });
});

/** What went away in an Accept stays here for a moment: a program that was still saving writes in it. */
const asideIn = (own: string) => join(own, 'puffin-accept-done');
const roomIn = (own: string) => join(own, 'puffin-accept');
const listIn = (room: string) => join(room, 'list');

/** From here on it is done, whatever happens. */
async function setAside(folder: string, own: string, room: string, saved: Saved[]) {
  await saveLate(own, saved);
  for (const { place, path, isChanged } of await movedAway(folder, room)) {
    if (!place.startsWith(room)) await (isChanged ? keepFor(own, place, path, saved) : unlink(place));
  }
  await rename(room, asideIn(own));
}

/** Saves what was written in files after an Accept replaced them. Call it a moment after one, and after a crash. */
export async function lateSaves(repository: string, branch: string): Promise<Saved[]> {
  const saved: Saved[] = [];
  const folder = await folderWith(repository, branch).catch(() => null);
  if (folder) await saveLate(await gitDirOf(folder), saved);
  return saved;
}

async function saveLate(own: string, saved: Saved[]) {
  const aside = asideIn(own);
  if (!(await exists(aside))) return;
  for (const { place, path, isChanged } of await movedAway(aside, aside)) if (isChanged) await keepFor(own, place, path, saved);
  await rm(aside, { recursive: true, force: true });
}

/** Where the user finds a version that has no place in the folder any more. */
async function keepFor(own: string, from: string, path: string, saved: Saved[]) {
  const place = join(own, 'puffin-saved', new Date().toISOString().replaceAll(':', '-'), path);
  await mkdir(dirname(place), { recursive: true });
  await putNew(from, place);
  saved.push({ path, place });
}

/** Holds git's lock while it works. First it puts back what a crash left moved away. */
async function locked(folder: string, saved: Saved[], work: (own: string, room: string, wasBroken: boolean) => Promise<void>) {
  const own = await gitDirOf(folder);
  const room = roomIn(own);
  const wasBroken = await lockIndex(own, room);
  let isWhole = false;
  let isSettled = false;
  try {
    await settle(folder, own, room, saved);
    for (const one of ['old', 'new', 'index', 'list-new']) await rm(join(room, one), { recursive: true, force: true });
    await mkdir(join(room, 'old'), { mode: 0o700 });
    isSettled = true;
    await work(own, room, wasBroken);
    isWhole = true;
  } catch (error) {
    // What was half done before still is, also when this try is undone.
    isWhole = !wasBroken && !(error instanceof TornError);
    // Nothing of the user may stay behind in our room.
    if (isSettled) isWhole = (await settle(folder, own, room, saved).then(() => true, (second: unknown) => (logFault('putting files back', second), false))) && isWhole;
    throw error;
  } finally {
    // While the lock is there, the next one needs our mark to see whose it is.
    const lock = join(own, 'index.lock');
    const isOpen = await unlink(lock).then(() => true, () => unlink(lock).then(() => true, () => false));
    if (isOpen && isWhole) await rm(room, { recursive: true, force: true }).catch(() => {});
  }
}

/** Gives every file that moved away its place again, when nothing else is there. */
async function settle(folder: string, own: string, room: string, saved: Saved[]) {
  for (const { path, place, isChanged } of await movedAway(folder, room)) {
    const isBack = !(await exists(join(folder, path))) && (await mkdir(dirname(join(folder, path)), { recursive: true }).then(() => putNew(place, join(folder, path))).then(() => true, () => false));
    if (isBack) continue;
    if (isChanged) await keepFor(own, place, path, saved);
    else await unlink(place);
  }
}

interface Mark {
  size: number;
  mtimeMs: number;
  ino: number;
}
const markOf = ({ size, mtimeMs, ino }: Mark): Mark => ({ size, mtimeMs, ino });
const isSame = (one: Mark, other: Mark) => one.size === other.size && one.mtimeMs === other.mtimeMs && one.ino === other.ino;

/** What an Accept may move, written down before it does. */
interface Listed {
  path: string;
  number: number;
  /** Null when there was no file. */
  mark: Mark | null;
}

/** Git's folder can be on another disk than the project. Then a file moves away inside the project, as a new one does that is taken back. */
const awayOf = (folder: string, room: string, number: number) => [join(room, 'old', String(number)), join(folder, `.puffin-accept-${number}`), join(folder, `.puffin-accept-new-${number}`)] as const;

/** The files that moved away, and whether someone wrote in them since they were looked at. */
async function movedAway(folder: string, room: string) {
  const list = JSON.parse((await readFile(listIn(room), 'utf8').catch(() => '')) || '[]') as Listed[];
  const found = [];
  for (const { path, number, mark } of list) {
    // The newest first, because only one can have the place.
    for (const place of awayOf(folder, room, number).toReversed()) {
      const now = await lstat(place).catch(() => null);
      if (now) found.push({ path, place, isChanged: !mark || !isSame(now, mark) });
    }
  }
  return found;
}

const inWords = <T>(work: () => Promise<T>): Promise<T> => work().catch((error: unknown) => {
  throw inOurWords(error);
});

/** What the system or git says, as something that the user can do about it. */
function inOurWords(error: unknown): Error {
  const isFull = (error as NodeJS.ErrnoException).code === 'ENOSPC' || (error instanceof GitError && error.reason === 'The disk is full.');
  if (isFull) return refuse('The disk is full. Nothing was changed.', 'Make some room, then accept again.');
  if (error instanceof GitError) return refuse(`${error.reason} Nothing was changed.`, 'Solve that, then accept again.');
  return error as Error;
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
  await git(take.repository, ['update-ref', '-m', 'puffin: accept', `refs/heads/${take.branch}`, take.to, take.from]).catch((error: unknown) => {
    throw error instanceof GitError && error.reason === LOCKED ? BUSY() : error;
  });
}

/**
 * Git's own lock: other git commands wait or stop while it is there. It is made from a file of ours, so
 * that after a crash it can be told from the lock of another command. Returns whether an earlier try
 * was broken off.
 */
async function lockIndex(own: string, room: string): Promise<boolean> {
  const lock = join(own, 'index.lock');
  const mark = join(room, 'lock');
  const inode = (path: string) => stat(path).then(({ ino }) => ino, () => null);
  const [there, wasBroken] = [await inode(lock), await exists(listIn(room))];
  if (there !== null) {
    if (![await inode(mark), await inode(join(asideIn(own), 'lock'))].includes(there)) throw BUSY();
    await unlink(lock);
  }
  try {
    await mkdir(room, { recursive: true, mode: 0o700 });
    await rm(mark, { force: true });
    await (await open(mark, 'wx')).close();
    await link(mark, lock);
  } catch (error) {
    if (!wasBroken) await rm(room, { recursive: true, force: true }).catch(() => {});
    throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? BUSY() : error;
  }
  return wasBroken;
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

interface Step extends Change {
  number: number;
  seen: Stats | null;
}

/** Adds to `done` what undoes it. */
async function replaceFile(folder: string, room: string, { path, to, number, seen }: Step, saved: Saved[], done: (() => Promise<void>)[]) {
  const place = join(folder, path);
  const own = dirname(room);
  const [away, near, gone] = awayOf(folder, room, number);
  const theirs = () => inTheirWay([path], new Set(seen ? [path] : []));
  /** What is there goes away in one step, exactly as it is at that moment. */
  const takeAway = async () => {
    const at = await rename(place, away).then(() => away, async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EXDEV') throw error;
      await rename(place, near);
      return near;
    });
    return { at, now: await lstat(at) };
  };
  const giveBack = async (from: string, mark: Mark) => {
    await mkdir(dirname(place), { recursive: true });
    if ((await lstat(place).catch(() => null))?.isDirectory()) await removeEmpty(place);
    await putNew(from, place).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
      // The user saved another one there. What went away is in git, unless it was written in too.
      if (isSame(await lstat(from), mark)) await unlink(from);
      else await keepFor(own, from, path, saved);
    });
  };
  try {
    if (seen && !seen.isDirectory()) {
      const { at, now } = await takeAway();
      done.push(() => giveBack(at, seen));
      if (!isSame(now, seen)) throw theirs();
    }
    if (!to) return;
    await mkdir(dirname(place), { recursive: true });
    if (seen?.isDirectory()) await removeEmpty(place);
    await putNew(join(room, 'new', path), place);
    const made = await lstat(place);
    done.push(async () => {
      if (!(await exists(place))) return; // The user deleted it since.
      await rename(place, gone);
      if (isSame(await lstat(gone), made)) return unlink(gone);
      await putNew(gone, place);
      throw theirs();
    });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EEXIST' || code === 'ENOTEMPTY' || (code === 'ENOENT' && seen)) throw theirs();
    if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') throw refuse(`Puffin cannot replace ${path} in ${folder}, because the file or its folder is locked or read-only. Nothing was changed.`, 'Unlock it, then accept again.');
    throw error;
  }
}

/** Moves a file to a place where nothing is. When something is there, that stays, and this fails with EEXIST. */
async function putNew(from: string, to: string) {
  const file = await lstat(from);
  if (file.isSymbolicLink()) await symlink(await readlink(from), to);
  else {
    await link(from, to).catch(async (error: NodeJS.ErrnoException) => {
      if (!['EXDEV', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK'].includes(error.code ?? '')) throw error;
      // Another disk, or one that knows no second names.
      await copyFile(from, to, constants.COPYFILE_EXCL);
      await chmod(to, file.mode & 0o7777);
      await utimes(to, file.atime, file.mtime);
    });
  }
  await unlink(from).catch(() => {}); // Then it has two names for a moment, until our room goes.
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
