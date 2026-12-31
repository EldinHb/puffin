import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, openSync, unlinkSync, type Stats } from 'node:fs';
import { access, chmod, copyFile, lstat, mkdir, open, readdir, readFile, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setImmediate as nextMoment } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { disk, processes } from '../platform/index.ts';
import { ProblemError } from '../protocol/index.ts';
import { cloneExactly, namedElsewhere } from './clone.ts';
import { commitAt, isAncestor } from './commits.ts';
import { asInput, git, GitError, gitFoldersOf, inOneCase, LOCKED, nullIfNone, seeAllFiles, withOwnSettings, type InCopy } from './git.ts';
import { digestOf, flush, identityOf, idAt, ifMissing, isWithin, keptIn, keptInGit, linkNew, moveAside, retell, statOf, writeWhole, type KeptThing } from './kept.ts';
import { identify, startOf, type AgentProcess } from './leftovers.ts';
import { logFault } from './log.ts';
import { realPath } from './paths.ts';

// Moves a branch of the user to another commit, with the files in the folder where that branch is
// checked out. This is the only place where Puffin writes in the user's own folder.
//
// Git judges the files and writes the new ones, but into a folder of Puffin. It cannot put them in
// place itself: it looks at everything first and then deletes and writes, so that what an editor saves
// in between is gone, and when it is cut off there is no way on or back. So that last part is done
// here, in two steps for each file that each happen as a whole or not at all: the old one moves away as
// it is at that moment, and the new one gets its name only where nothing is. What moved away is then
// compared by its content, and stays with Puffin for two weeks, whatever happens.
//
// A list on the disk says what is going on, so that the next engine can finish or undo it. Git's own
// lock keeps other git commands out until then. The new index lies beside that list, and the last step
// is that it becomes the index of the user. So the list is of something half done for exactly as long
// as that index is there. After that moment nothing is undone any more, whatever else fails.

/** By path in the folder, of files, and of the folders above them with a slash at the end: the same name can be both, one after the other. */
type Rights = Record<string, number>;

export interface Take {
  repositoryId: string;
  /** The top of the user's repository. */
  repository: string;
  branch: string;
  /** What the branch is at, and what it becomes. */
  from: string;
  to: string;
  /** Goes to this branch, which is at `to`, and moves none. An empty name, here or as `branch`, is no branch. */
  switchTo?: string;
  /** Only these files, whatever the user made of them, and no branch. Then `from` and `to` are the commit that is open. */
  files?: Files;
  /** It brings back what an earlier one did. */
  isUndo?: boolean;
  /** Makes this branch at `to`, instead of moving one. Then `from` is the commit below it. No file of the user changes. */
  isNewBranch?: boolean;
  /** The result that this belongs to, `BY_GIT`, or a number for files to bring back. */
  of?: string;
  /** What the log of git says that moved the branch. */
  note?: string;
  /** Where to keep what this replaces. Without it: in git's own folder. */
  kept?: string;
  /** Where the branch was checked out when this was planned, and which folders these are. */
  at?: Place;
  /** The rights of what it takes away, by path, for undoing it. */
  rights?: Rights;
}

/** What the user asked in the Git view, and no Accept. */
export const BY_GIT = 'git';
export const isByGit = ({ of, entries }: Pick<List, 'of' | 'entries'>) => of === BY_GIT || !!entries;
/** How long after it was replaced a program may still write in a file that it had open, in milliseconds. */
export const LATE = 2000;

export interface Files {
  /** By what the index has for them, before and after. */
  changes: Change[];
  /** What is there now, by `digestOf`. */
  now: Record<string, string | null>;
  /** Where Puffin has what comes back, and what that is. Without it they become as in the commit. */
  source?: { place: string; digests: Record<string, string | null> };
}

export interface Place {
  /** Null when it was checked out nowhere. */
  folder: string | null;
  identities: string[];
  /** Which these are: also the folders that git has for them. */
  places?: string[];
}

export const undoing = (take: Take): Take => ({ ...take, from: take.to, to: take.from, isUndo: !take.isUndo, ...(take.switchTo !== undefined && { branch: take.switchTo, switchTo: take.branch }) });

export interface Entry {
  mode: string;
  oid: string;
  /** The index only has the name, as `git add -N` does. */
  isOnlyNamed?: boolean;
  /** The letter of `git ls-files -v`, for a mark that the user set: not to look at this file. */
  mark?: string;
}
/** The mode of a repository inside this one. Git has no content for it. */
export const A_REPOSITORY = '160000';

export interface Change {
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

/** The repository is not where it was, such as on a disk that is not connected. Nothing can be said about it now. */
export class AwayError extends ProblemError {
  constructor(folder: string) {
    super('folder-missing', `The repository is not at ${folder} now, or another one is there. Nothing was changed.`, 'Put it back, then accept again.');
  }
}

/** The branch is open in a folder that Puffin cannot look into, so nobody knows what is there. */
class ClosedError extends ProblemError {
  constructor(folder: string, branch: string, how: string, fix: string, then: string) {
    super('cannot-accept', `Puffin cannot look into ${folder}, where ${branch} is ${how}. Nothing was changed.`, `${fix}, then ${then}.`);
  }
}

const refuse = (message: string, fix: string) => new ProblemError('cannot-accept', message, fix);
const BUSY = () => refuse('Another git command is busy in your folder. Nothing was changed.', 'Try again when it is done.');
/** For who can go on without it. That git could not look is no refusal, and stays an error. */
const nullIfRefused = (error: unknown) => {
  if (error instanceof ProblemError && !(error instanceof ClosedError)) return null;
  throw error;
};

/** A version of a file that the user saved while Puffin was replacing it, and where it is now. */
export interface Saved {
  path: string;
  place: string;
}

/** Throws when it is not possible now. Changes nothing. Returns where it will happen. */
export const checkTake = (take: Take): Promise<Place> => inWords(async () => {
  const folder = await folderFor(take);
  await checkBranch(take);
  if (folder) {
    const own = await gitDirOf(folder);
    const lock = join(own, 'index.lock');
    if (isHeld(await holderOf(lock))) throw BUSY();
    const changes = await changesOf(take);
    await lookAt(folder, changes, null, take.files);
    await checkIndex(folder, changes);
  }
  const places = [...new Set([take.repository, await commonOf(take.repository), ...(folder ? [folder, await gitDirOf(folder)] : [])])];
  return { folder, places, identities: places.map((one) => identityOf(one) ?? '') };
});

/** Throws an AwayError unless the folders are the ones for which this was planned. */
function checkPlace({ repository, at }: Take) {
  const all = at?.places ?? [repository, ...(at?.folder ? [at.folder] : [])];
  all.forEach((folder, index) => {
    const now = identityOf(folder);
    if (now === null || (at && now !== at.identities[index])) throw new AwayError(repository);
  });
}

/** After a crash: whether anything of it was done, and whether that is all of it. Throws an AwayError when that cannot be seen now. */
export async function stateOfTake(take: Take): Promise<'before' | 'begun' | 'done'> {
  checkPlace(take);
  if (await halfDoneIn(take)) return 'begun';
  const at = await checkBranch(take).catch((error: unknown) => {
    if (!(error instanceof ProblemError)) throw error;
    return 'before';
  });
  return at === 'before' ? 'before' : 'done';
}

/** Whether a commit of the user that came right after it leaves the work out again: git made that from the index as it was before. */
export async function isLeftOut(take: Take): Promise<boolean> {
  const now = await commitOf(take.repository, take.branch);
  if (!now || now === take.to || now === take.from) return false;
  const since = new Set((await changesOf({ ...take, to: now })).map(({ path }) => path));
  return (await changesOf(take)).some(({ path }) => !since.has(path));
}

/** The folder in which this is half done, also when the user has another branch there now. */
async function halfDoneIn(take: Take): Promise<string | null> {
  const now = await folderFor(take).catch(nullIfRefused);
  for (const folder of new Set([take.at?.folder, now])) {
    const list = folder && (await halfDoneList((await gitPlacesFor(folder)).room));
    if (list && isOf(list, take)) return folder;
  }
  return null;
}

/**
 * For one that cannot be finished or undone: brings the branch back. What was written stays, as changes
 * that are not committed. Returns whether there is any of that.
 */
export async function leaveAsChanges(take: Take, saved: Saved[] = []): Promise<boolean> {
  checkPlace(take);
  const folder = (await halfDoneIn(take)) ?? (await folderFor(take));
  if (!folder) return moveBranch(undoing(take)).then(() => false);
  let isLeft = false;
  await locked(take, folder, saved, async (_, still) => {
    const at = await checkBranch(take).catch(nullIfRefused); // Null when the user went on without it.
    if (at === 'there') await moveBranch(undoing(take));
    isLeft = [...(await stateOf(folder, await changesOf(take), new Set(), still, take.files)).values()].some(({ isNew, isOld }) => isNew && !isOld);
  });
  return isLeft;
}

/**
 * Does it all, or throws and leaves everything as it was. Finishes what an earlier try left half done.
 * What the user saved in between, and could not go back in its place, is added to `saved`. Before anything
 * changes it calls `keep`, with in `take` what another try or undoing it needs.
 */
export const doTake = (take: Take, saved: Saved[] = [], keep = () => {}) => inWords(async () => {
  checkPlace(take);
  if (take.isNewBranch) return moveBranch(take);
  const there = await folderFor(take);
  const half = await halfDoneIn(take);
  // The user can have made another branch there since. When that is at the commit we go to, its files belong with that commit too.
  const isOnOther = half !== null && half !== there;
  if (isOnOther && (there !== null || (await commitIn(half)) !== take.to)) {
    throw new TornError(refuse(`${half} is on another branch now, and this work was half done there.`, `Go back to ${take.branch} there, then accept again.`));
  }
  const folder = half ?? there;
  if (!folder) return moveBranch(take);
  // The long part, while others can still use git. It counts when nothing changed since. When it fails, the same fails under the lock, where the rest of a crash is tidied too.
  const prepared = half || (await checkBranch(take)) !== 'before' ? null : await prepareBeside(take, folder).catch(() => null);
  try {
    await locked(take, folder, saved, (places, still, lock) => replaceAll(take, folder, saved, { places, wasBroken: still !== null, still, lock, isOnOther, prepared, keep }));
  } finally {
    if (prepared) await dropPrepared(prepared.place);
  }
});

/** Of an Accept that broke off: where the old files still are, and where new ones can be. */
interface Halfway {
  old: Set<string>;
  made: Set<string>;
  rights: Rights;
}

interface Moment {
  places: GitPlaces;
  /** An earlier try left it half done. */
  wasBroken: boolean;
  still: Halfway | null;
  lock: Lock;
  isOnOther: boolean;
  prepared: Plan | null;
  keep: () => void;
}

async function replaceAll(take: Take, folder: string, saved: Saved[], { places: { own, room }, wasBroken, still, lock, isOnOther, prepared, keep }: Moment) {
    checkPlace(take); // Now that nobody else can change it.
    // Someone could have switched branches just before the lock.
    if (!isOnOther && (await folderFor(take)) !== folder) throw BUSY();
    const at = await checkBranch(take);
    if (at !== 'before' && !wasBroken) return; // It was finished, so the files are the user's.
    let plan = prepared;
    if (plan && at === 'before' && isStillSo(plan)) {
      await rmdir(join(room, 'new'));
      for (const name of ['new', 'index']) await rename(join(plan.place, name), join(room, name));
    } else plan = await prepare(take, folder, room, at === 'further', still);
    const { changes, steps, left } = plan;
    const index = indexIn(room);
    if (steps.length) await tryLinks(folder, room);
    const { from, to, branch, switchTo, repository, repositoryId, of } = take;
    const canComeBack = take.files !== undefined && !take.files.source;
    if (canComeBack) await keepStaged(folder, changes, stagedIn(room));
    const had = { ...still?.rights, ...rightsNow(folder, room, take, changes) };
    // A folder that goes and comes back at once is as it was a moment ago.
    const rights = { ...take.rights, ...had };
    take.rights = had;
    keep();
    // From here until the end this says that something is half done.
    await writeWhole(listIn(room), JSON.stringify({ repository, repositoryId, of, from, to, branch, switchTo, entries: take.files?.changes, canComeBack, steps, rights: had } satisfies List));
    try {
      await moveBranch(take);
      // A new branch needs no lock of git. One that was made before our commit came must not get its files.
      if (at !== 'further' && (await commitIn(folder)) !== to) throw refuse(`You switched to another branch in ${folder} at the same moment. Nothing was changed.`, 'Accept again.');
      const goes = (one: Step) => one.new === null;
      for (const one of steps.filter(goes)) await replaceFile(folder, room, one, rights);
      // Then a folder can come back under a name that only differs in capitals.
      await dropEmpty(folder, steps.filter(goes));
      for (const one of steps.filter((one) => !goes(one))) await replaceFile(folder, room, one, rights);
      // A program can have written in a file after it moved away.
      const late = await changedIn(join(room, 'old'), steps);
      if (late.length) throw inTheirWay(late, new Set(late));
      // Before the end, because after a crash there nobody would look at them again. Undoing makes them again.
      await dropRepositories(folder, changes);
      await dropEmpty(folder, changes.filter((one) => !hasFileAfter(one, take.files)));
      await makeRepositories(folder, changes);
      checkPlaced(folder, changes.map((one) => ({ path: one.path, comes: hasFileAfter(one, take.files) })), left);
      await finishIndex(folder, index, join(own, 'index'), () => {
        if (!lock.isOurs() || signOf(join(own, 'index')) !== plan.index) throw refuse('Something else used git here at the same moment, or deleted its lock. Nothing was changed.', 'Accept again.');
      });
    } catch (error) {
      try {
        const back = changes.map(({ path, from, to }) => ({ path, from: to, to: from }));
        await dropRepositories(folder, back);
        await putBack(folder, room, steps, had);
        await dropEmpty(folder, back.filter(({ from, to }) => from && !fileOf(from) && !to));
        await makeRepositories(folder, back);
        await moveBranch(undoing(take));
      } catch (second) {
        // Say where their files are, as long as they are not back.
        for (const { path } of hadOld(steps)) if ((await exists(join(room, 'old', path))) && !(await exists(join(folder, path)))) saved.push({ path, place: join(room, 'old', path) });
        const why = inOurWords(error);
        throw new TornError(why instanceof ProblemError ? why : refuse(`Puffin could not write in ${folder}.`, 'See whether the disk is full, then accept again.'), { cause: second });
      }
      throw error;
    }
}

/** What an Accept will do, and what that is based on. */
interface Plan {
  /** Has the new files in "new", and the new "index". */
  place: string;
  changes: Change[];
  steps: Step[];
  /** What a sparse checkout leaves out. */
  left: Set<string>;
  folder: string;
  own: string;
  /** Of each file, and of the index of git, before it was read. */
  signs: Map<string, string>;
  index: string;
}

/** Changes with every change of a file, also one that keeps its size and time. */
function signOf(path: string): string {
  try {
    const { ino, size, mode, mtimeNs, ctimeNs } = lstatSync(path, { bigint: true });
    return [ino, size, mode, mtimeNs, ctimeNs].join(' ');
  } catch (error) {
    ifMissing(error);
    return '';
  }
}
const isStillSo = ({ folder, own, signs, index }: Plan) => signOf(join(own, 'index')) === index && [...signs].every(([path, sign]) => signOf(join(folder, path)) === sign);

const AT_ONCE = 16;
async function forAll<T>(all: T[], work: (one: T) => Promise<void>) {
  const rest = all.values();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const one of rest) await work(one);
  }));
}

/** Looks at every file, and lets git write the new ones in `place`. Changes nothing of the user. */
async function prepare(take: Take, folder: string, place: string, isFurther = false, still: Halfway | null = null): Promise<Plan> {
  const all = await changesOf(take);
  const own = await gitDirOf(folder);
  const index = signOf(join(own, 'index'));
  const signs = new Map(all.map(({ path }) => [path, signOf(join(folder, path))]));
  // When the user committed on top of what is half done, it can only be finished: all but what they are changing, or changed in that commit.
  const theirs = new Set(isFurther ? await changedSince(take) : []);
  const seen = isFurther ? await stateOf(folder, all, theirs, still, take.files) : await lookAt(folder, all, still, take.files);
  const changes = all.filter(({ path }) => !theirs.has(path));
  const waiting = changes.filter(({ path }) => seen.get(path)!.isOld);
  const { written, left } = await makeFiles(folder, take.to, changes, waiting, join(place, 'new'), indexIn(place), take.files?.source);
  const digests = new Map<string, Pick<Step, 'old' | 'new'>>();
  await forAll(waiting, async ({ path, from, to }) => {
    const file = seen.get(path)!.stat;
    if (written.has(path) && to && !take.files?.source) await giveRights(join(place, 'new', path), take.files ? null : from, to, file ?? statOf(join(place, 'old', path)), take.rights?.[path]);
    digests.set(path, { old: file && !file.isDirectory() && isWithin(folder, path) ? await digestOf(join(folder, path)) : null, new: written.has(path) ? await digestOf(join(place, 'new', path)) : null });
  });
  return { place, changes, steps: waiting.map(({ path }) => ({ path, ...digests.get(path)! })), left, folder, own, signs, index };
}

/** A new version has the rights that the file had. Only whether it can be executed changes, when `from` and `to` differ in that, or without `from` when the file has it otherwise. */
async function giveRights(made: string, from: Entry | null, to: Entry, old: Stats | null, removed: number | undefined) {
  const had = old?.isFile() ? old.mode & 0o777 : removed;
  if (had === undefined || !to.mode.startsWith('100')) return;
  const before = from?.mode ?? (had & 0o100 ? '100755' : '100644');
  const runs = (had & 0o444) >> 2;
  await chmod(made, before === to.mode ? had : to.mode === '100755' ? had | runs : had & ~0o111);
}

/** The rights of all that has to go for this: what stays no file, and the folders above it, because those go too when they are empty. */
function rightsNow(folder: string, room: string, { files }: Take, changes: Change[]): Rights {
  const rights: Rights = {};
  const goes = changes.filter((one) => !hasFileAfter(one, files) || !one.to?.mode.startsWith('100')).map(({ path }) => path);
  for (const path of goes) {
    // It can have gone in an earlier try.
    const file = isWithin(folder, path) ? (statOf(join(folder, path)) ?? statOf(join(room, 'old', path))) : null;
    if (file?.isFile()) rights[path] = file.mode & 0o777;
  }
  for (const up of new Set(goes.flatMap(above))) {
    const place = isWithin(folder, up) ? statOf(join(folder, up)) : null;
    if (place?.isDirectory()) rights[`${up}/`] = place.mode & 0o777;
  }
  return rights;
}

/** The folders above it, the highest first. */
function above(path: string): string[] {
  const up = dirname(path);
  return up === '.' ? [] : [...above(up), up];
}

/** The folders for this file. One that was there before gets the rights that it had. */
async function makeAbove(folder: string, path: string, rights: Rights) {
  for (const up of above(path)) {
    const place = join(folder, up);
    const mode = rights[`${up}/`];
    // Without these nothing can come in it.
    const isKnown = mode !== undefined && (mode & 0o700) === 0o700;
    const isMade = await mkdir(place, isKnown ? { mode } : {}).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') return false;
      throw error;
    });
    if (isMade && isKnown) await chmod(place, mode); // Not less than it had, whatever the umask is.
  }
}

const PREPARED = /^puffin-prepared-[0-9a-f]{8}$/;
/** Of this process. */
const preparing = new Set<string>();

/** In git's folder, because it has to be on the same disk. */
async function prepareBeside(take: Take, folder: string): Promise<Plan> {
  const place = join(await commonOf(folder), `puffin-prepared-${randomUUID().slice(0, 8)}`);
  preparing.add(place);
  try {
    await mkdir(place, { mode: 0o700 });
    await writeFile(join(place, 'by'), JSON.stringify(ourselves()), { flag: 'wx' });
    await mkdir(join(place, 'new'));
    return await prepare(take, folder, place);
  } catch (error) {
    await dropPrepared(place);
    throw error;
  }
}

/** Only git wrote in it, for us. */
async function dropPrepared(place: string) {
  const remove = () => rm(place, { recursive: true, force: true });
  await remove().catch(remove).catch((error: unknown) => logFault('removing what was prepared', error)); // The next one does it.
  preparing.delete(place);
}

/** Those of engines that died. */
async function dropOldPrepared(common: string) {
  for (const name of await readdir(common)) {
    const place = join(common, name);
    if (!PREPARED.test(name) || preparing.has(place)) continue;
    const by = await holderOf(join(place, 'by'));
    if (by === 'git' || (by && by.pid !== process.pid && identify(by.pid)?.started === by.started)) continue;
    await dropPrepared(place);
  }
}

/** The last look before it counts: what must be there is there, and what must be gone is gone. Then git, the index and the folder agree. */
function checkPlaced(folder: string, changes: { path: string; comes: boolean }[], left: Set<string>) {
  const come = changes.filter(({ path, comes }) => comes && !left.has(path));
  const files = new Map(come.map(({ path }) => [path, statOf(join(folder, path))]));
  const theirs = new Set([...files.values()].flatMap((stat) => (stat ? [idOf(stat)] : [])));
  const wrong = [
    ...come.filter(({ path }) => files.get(path)?.isDirectory() !== false),
    ...changes.filter(({ path, comes }) => {
      const stat = comes ? null : statOf(join(folder, path));
      return stat && !stat.isDirectory() && !theirs.has(idOf(stat)); // It can be the new one, under a name that only differs in capitals.
    }),
  ].map(({ path }) => path);
  if (wrong.length) throw inTheirWay(wrong, new Set(wrong));
}
const idOf = (stat: Stats) => `${stat.dev} ${disk.idOf(stat)}`;

/** Where files of the user stay when there is no better place on that disk. Not in a part of git's folder that belongs to one worktree, because that goes with it. */
export const keptPlacesIn = async (repository: string) => [keptInGit(await commonOf(repository))];

interface GitPlaces {
  /** What git has for this folder alone, when it is a linked worktree. */
  own: string;
  common: string;
  /** Where Puffin works on an Accept in it. */
  room: string;
}

async function gitPlacesFor(folder: string): Promise<GitPlaces> {
  const { own, common } = await gitFoldersOf(folder);
  return { own, common, room: join(common, own === common ? ROOM : `${ROOM}-of-${basename(own)}`) };
}
const ROOM = 'puffin-accept';
/** What was staged of files that were discarded. Git may throw that away. */
const stagedIn = (room: string) => join(room, 'staged');
const listIn = (room: string) => join(room, 'list');
/** The index that git made. As long as it is here, the list says what is half done. */
const indexIn = (room: string) => join(room, 'index');

/** One file, by what it is before and after. Null when there is none. */
interface Step {
  path: string;
  old: string | null;
  new: string | null;
}

interface List {
  /** The top of it. */
  repository?: string;
  repositoryId?: string;
  of?: string;
  from: string;
  to: string;
  branch: string;
  switchTo?: string;
  /** Of a take of files, to bring back what was staged too. */
  entries?: Change[];
  /** The user can ask for it again, so it stays, also when no file moved away. */
  canComeBack?: boolean;
  steps: Step[];
  /** Of what it takes away. */
  rights?: Rights;
}

const isOf = (list: List, take: Take) =>
  (list.entries || take.files ? list.of === take.of : true) &&
  [take, undoing(take)].some((one) => list.branch === one.branch && list.switchTo === one.switchTo && list.from === one.from && list.to === one.to);
const readListIn = async (room: string): Promise<List | null> => ((await isThere(listIn(room))) ? (JSON.parse(await readFile(listIn(room), 'utf8')) as List) : null);

/** Null also when it was finished or undone, and only could not be put away. */
const halfDoneList = async (room: string) => ((await isThere(indexIn(room))) ? readListIn(room) : null);

/** Only these can have moved away. Another name can be the same file, where capitals do not count. */
const hadOld = (steps: Step[]) => steps.filter(({ old }) => old !== null);

/** Which of the old files are not what they were when they were looked at. */
async function changedIn(place: string, steps: Step[]): Promise<string[]> {
  const found = await Promise.all(hadOld(steps).map(async ({ path, old }) => {
    const now = await digestOf(join(place, path));
    return now !== null && now !== old ? [path] : [];
  }));
  return found.flat();
}

const whatFor = ({ of, entries, switchTo }: Pick<List, 'of' | 'entries' | 'switchTo'>) =>
  `Files that ${entries ? 'the user discarded in Puffin' : switchTo !== undefined ? 'another branch replaced' : of === BY_GIT ? 'a pull in Puffin replaced' : 'an Accept of Puffin replaced'}: in old, and in undone what it took back.`;

/** Puts a room with a list in the kept folder, and names what the user may miss: a version that Puffin had not looked at, and that is not in its place now. */
async function archive({ kept }: Pick<Take, 'kept'>, folder: string, common: string, room: string, saved: Saved[]) {
  const list = await readListIn(room);
  const late = list ? await changedIn(join(room, 'old'), list.steps) : [];
  const told = await digestsIn(join(room, 'old'), late);
  const at = await moveAside(kept ?? keptInGit(common), room, { what: whatFor(list ?? {}), kind: list && isByGit(list) ? 'replaced-by-git' : 'replaced', from: folder, told });
  for (const path of late) saved.push({ path, place: join(at, 'old', path) });
}

const digestsIn = async (place: string, paths: string[]) => Object.fromEntries(await Promise.all(paths.map(async (path) => [path, (await digestOf(join(place, path))) ?? ''] as const)));

/** What was still written in files after an Accept replaced them, and that nobody told the user yet. */
export interface Late {
  thing: KeptThing;
  list: List;
  saved: Saved[];
  told: Record<string, string>;
}

/** Looks in a kept place. Something that is told is told once for each version. */
export async function findLate(place: string): Promise<Late[]> {
  const found: Late[] = [];
  for (const thing of await keptIn(place)) {
    const list = await readListIn(join(thing.folder, 'was')).catch(() => null);
    if (!list) continue;
    const old = join(thing.folder, 'was/old');
    const known = thing.about.told ?? {};
    const late = await changedIn(old, list.steps);
    const elsewhere = await namedElsewhere(old, late); // Then it is still in a file of the user, which they are changing there.
    const told = await digestsIn(old, late.filter((path) => !elsewhere.has(path)));
    const saved = Object.entries(told).flatMap(([path, digest]) => (known[path] === digest ? [] : [{ path, place: join(old, path) }]));
    if (saved.length) found.push({ thing, list, saved, told });
  }
  return found;
}
/** Call it when the user can see it. It stays two weeks more from now on. */
export const markTold = ({ thing, told }: Late) => retell(thing, told);

/** The same for one branch, and marks it. Call it a moment after an Accept, and after a crash. */
export async function lateSaves(repository: string, branch: string, place: string | null = null, tell: (saved: Saved[]) => void = () => {}): Promise<Saved[]> {
  const common = await commonOf(repository);
  const saved = await putLeftAway(common, repository, place);
  const found = (await Promise.all([...(place ? [place] : []), keptInGit(common)].map(findLate))).flat().filter(({ list }) => list.branch === branch && !isByGit(list) && (list.repository ?? repository) === repository);
  saved.push(...found.flatMap((one) => one.saved));
  tell(saved);
  for (const one of found) await markTold(one);
  return saved;
}

/** Puts away what an Accept could not, such as with a full disk. Throws when that is still so. */
async function putLeftAway(common: string, repository: string, kept: string | null): Promise<Saved[]> {
  const saved: Saved[] = [];
  for (const name of await readdir(common)) {
    const room = join(common, name);
    if ((name !== ROOM && !name.startsWith(`${ROOM}-of-`)) || (await exists(indexIn(room))) || !(await exists(listIn(room)))) continue;
    const own = name === ROOM ? common : join(common, 'worktrees', name.slice(`${ROOM}-of-`.length));
    const lock = (await exists(own)) ? await lockIndex(own) : null;
    try {
      await archive({ kept: kept ?? undefined }, repository, common, room, saved);
    } finally {
      await lock?.open();
    }
  }
  return saved;
}

/**
 * After a crash, or when the user's git was busy: takes away what Accepts left in git's folder of a repository. Not
 * what is half done, and nothing while git holds it: then the next start tries it again. Returns what the user saved
 * in the old files, by the result that it belongs to. `isListed` is for when a late look puts away those with a list.
 */
export async function clearLeft(repository: string, kept: string | null, isListed: boolean): Promise<{ list: List | null; saved: Saved[] }[]> {
  const common = await commonOf(repository);
  const names = (await readdir(common)).filter((name) => PREPARED.test(name) || name === ROOM || name.startsWith(`${ROOM}-of-`));
  const found: { list: List | null; saved: Saved[] }[] = [];
  for (const name of names.filter((one) => !PREPARED.test(one))) {
    const room = join(common, name);
    const own = name === ROOM ? common : join(common, 'worktrees', name.slice(`${ROOM}-of-`.length));
    const isThere = await exists(own);
    if (isThere && isHeld(await holderOf(join(own, 'index.lock')))) continue;
    const lock = isThere ? await lockIndex(own) : null;
    try {
      if ((await exists(indexIn(room))) || !(await exists(room))) continue;
      const list = await readListIn(room);
      if (list && isListed) continue;
      const saved: Saved[] = [];
      if (!list?.canComeBack && (await filesIn(room, '.')).every(isOfGit)) await rm(room, { recursive: true, force: true });
      else await archive({ kept: kept ?? undefined }, repository, common, room, saved);
      if (saved.length) found.push({ list, saved });
    } finally {
      await lock?.open();
    }
  }
  if (names.some((name) => PREPARED.test(name)) && !isHeld(await holderOf(join(common, 'index.lock')))) {
    const lock = await lockIndex(common);
    await dropOldPrepared(common).finally(() => lock.open());
  }
  return found;
}

/** After a crash before anything of it was done: opens the lock that is left, and takes away what git had made for it. */
export async function tidyAfter(take: Take) {
  const now = await folderFor(take).catch(nullIfRefused);
  for (const folder of new Set([take.at?.folder, now])) {
    if (!folder || !(await exists(folder))) continue;
    const { own, room } = await gitPlacesFor(folder);
    const isLeft = (await exists(room)) || (await readdir(own)).some((name) => name === 'index.lock' || LOCK_NAME.test(name) || PREPARED.test(name));
    if (!isLeft || (await halfDoneList(room))) continue; // Nothing to do, or of another one.
    await locked(take, folder, [], () => Promise.resolve());
  }
}

/** Undoes what is half done in this folder, whatever it is of. */
export async function dropHalf(take: Take) {
  checkPlace(take);
  await locked({ ...take, of: 'nothing', files: { changes: [], now: {} } }, take.at?.folder ?? take.repository, [], () => Promise.resolve());
}

/** What a take of files moved away, by the number that it was given. Null when it is not there any more. */
export async function findKept(place: string, of: string): Promise<{ list: List; old: string; staged: string } | null> {
  for (const { folder } of await keptIn(place)) {
    const list = await readListIn(join(folder, 'was')).catch(() => null);
    if (list?.of === of && list.canComeBack) return { list, old: join(folder, 'was/old'), staged: stagedIn(join(folder, 'was')) };
  }
  return null;
}

/** Holds git's lock while it works. First it puts back what a crash left moved away. */
async function locked(take: Take, folder: string, saved: Saved[], work: (places: GitPlaces, still: Halfway | null, lock: Lock) => Promise<void>) {
  const places = await gitPlacesFor(folder);
  const { own, common, room } = places;
  const dev = (await stat(folder)).dev;
  if ((await Promise.all([own, common].map((one) => stat(one)))).some((one) => one.dev !== dev)) throw refuse(`Git keeps its folder for ${folder} on another disk, and Puffin cannot replace files safely then. Nothing was changed.`, 'Merge the branch of this chat yourself: ask the agent to push it.');
  const lock = await lockIndex(own);
  let [isWhole, isDone] = [false, false];
  try {
    await dropOldPrepared(common);
    const half = await halfDoneList(room);
    const isOurs = half !== null && isOf(half, take);
    if (half) await returnOld(folder, room, half.steps, half.rights);
    const still = isOurs ? { old: new Set(hadOld(half.steps).flatMap(({ path }) => (statOf(join(room, 'old', path)) ? [] : [path]))), made: new Set(half.steps.flatMap(({ path, new: made }) => (made === null ? [] : [path]))), rights: half.rights ?? {} } : null;
    if (half && !isOurs) {
      // Of an engine with other data, that was cut off. It can begin again.
      await putBack(folder, room, half.steps, half.rights);
      if (!half.entries) await moveBranch(undoing({ ...half, repositoryId: '', repository: folder })).catch((error: unknown) => {
        // It did not move yet, or went on. Otherwise the files are back and the branch is not, and the next one does this again.
        if (!(error instanceof ProblemError) || error.message === BUSY().message) throw error;
      });
      await writeWhole(listIn(room), JSON.stringify({ ...half, canComeBack: false } satisfies List)); // It is back already.
      await markOver(room);
    }
    if (!isOurs && (await exists(listIn(room)))) await archive(take, folder, common, room, saved);
    isWhole = !isOurs;
    await clearRoom(take, folder, common, room, saved);
    isWhole = false;
    try {
      await work(places, still, lock);
      isWhole = isDone = true;
    } catch (error) {
      // What was half done before still is, also when this try is undone.
      isWhole = !isOurs && !(error instanceof TornError);
      throw error;
    }
  } finally {
    if (isWhole) await finishRoom(take, folder, places, saved, isDone).catch((error: unknown) => logFault('putting the old files away', error));
    await lock.open();
  }
}

/** Finished or undone: the next one must not do anything with it but put it away. */
async function markOver(room: string) {
  await unlink(indexIn(room)).catch(async (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    await unlink(listIn(room)); // Without a list there is nothing to undo either.
  });
  await flush(room).catch(ifMissing);
}

const PARTS = ['old', 'new', 'undone'];

/** Makes an empty room. The list stays until there is a new one, or a second crash would hide the first. */
async function clearRoom(take: Take, folder: string, common: string, room: string, saved: Saved[]) {
  if ((await exists(join(room, 'old'))) && (await Promise.all(PARTS.map((name) => filesIn(room, name).catch(ifMissing)))).some((files) => files?.length)) {
    const gone = join(room, `gone-${randomUUID().slice(0, 8)}`);
    await mkdir(gone);
    const list = await readListIn(room);
    if (list) await writeWhole(listIn(gone), JSON.stringify({ ...list, canComeBack: false } satisfies List)); // The one that is finished later has all of it.
    for (const name of PARTS) await rename(join(room, name), join(gone, name)).catch(ifMissing);
    await archive(take, folder, common, gone, saved);
  }
  await rm(stagedIn(room), { recursive: true, force: true }); // Of a try that broke off. Git still has it.
  await mkdir(room, { recursive: true, mode: 0o700 });
  for (const name of PARTS) await mkdir(join(room, name), { recursive: true });
}

/** What git made for us, or we ourselves: nothing of the user. */
const isOfGit = (path: string) => /^\.\/(list$|try(-too)?$|(new|staged)\/)/.test(path);

/** From here on it is done, or undone. */
async function finishRoom(take: Take, folder: string, { own, common, room }: GitPlaces, saved: Saved[], isDone: boolean) {
  await markOver(room);
  if ((isDone && (await readListIn(room))?.canComeBack) || !(await filesIn(room, '.')).every(isOfGit)) await archive(take, folder, common, room, saved);
  else await rm(room, { recursive: true, force: true }); // Nothing took the place of what git made for us.
  await flush(own);
}

const inWords = <T>(work: () => Promise<T>): Promise<T> => work().catch((error: unknown) => {
  throw inOurWords(error);
});

/** Throws when this disk cannot give a file two names, while nothing has moved yet. */
async function tryLinks(folder: string, room: string) {
  const one = join(room, 'try');
  for (const left of [one, `${one}-too`]) await unlink(left).catch(ifMissing); // From before a crash.
  await writeFile(one, '', { flag: 'wx' });
  try {
    await linkNew(one, `${one}-too`);
    await unlink(`${one}-too`);
  } catch (error) {
    throw inWordsFor(folder, 'its files', error);
  } finally {
    await unlink(one);
  }
}

/** Why a file could not get its place. Null for something else. */
function inWordsFor(folder: string, path: string, error: unknown): Error {
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS') return refuse(`Puffin cannot replace ${path} in ${folder}, because the file or its folder is locked or read-only. Nothing was changed.`, 'Unlock it, then accept again.');
  if (code === 'EXDEV') return refuse(`${path} is on another disk than the rest of ${folder}, and Puffin cannot replace it safely. Nothing was changed.`, 'Merge the branch of this chat yourself: ask the agent to push it.');
  if (code === 'ENOTSUP' || code === 'EOPNOTSUPP') return refuse(`The disk of ${folder} cannot give a file two names, and Puffin needs that to replace files safely. Nothing was changed.`, 'Merge the branch of this chat yourself: ask the agent to push it.');
  return error as Error;
}

/** What the system or git says, as something that the user can do about it. */
function inOurWords(error: unknown): Error {
  if ((error as NodeJS.ErrnoException).code === 'ENOSPC') return refuse('The disk is full. Nothing was changed.', 'Make some room, then accept again.');
  if (error instanceof GitError) return refuse(`${error.reason} Nothing was changed.`, 'Solve that, then accept again.');
  return error as Error;
}

const exists = (path: string) => lstat(path).then(() => true, () => false);
/** The same, but it fails when the system does not say. */
const isThere = async (path: string) => (await lstat(path).catch(ifMissing)) !== null;
const gitDirOf = (folder: string) => git(folder, ['rev-parse', '--absolute-git-dir']);
const commonOf = async (folder: string) => realPath(resolve(folder, await git(folder, ['rev-parse', '--git-common-dir'])));

/** What git did not finish in this folder. Git may come back to another branch or commit than the one that is open. */
export async function unfinishedIn(folder: string): Promise<'merge' | 'rebase' | 'git am' | 'cherry-pick' | 'revert' | 'bisect' | null> {
  const own = await gitDirOf(folder);
  for (const [name, what] of [['rebase-merge', 'rebase'], ['rebase-apply/applying', 'git am'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['BISECT_START', 'bisect']] as const) {
    if (await isThere(join(own, name))) return what;
  }
  return null;
}

/** The folder whose files follow. Null when the branch is checked out nowhere. */
async function folderFor({ repository, branch, switchTo, files }: Take): Promise<string | null> {
  if (switchTo === undefined && !files) return folderWith(repository, branch);
  const what = await unfinishedIn(repository);
  if (what) throw refuse(`You are in the middle of a ${what} in ${repository}. Nothing was changed.`, 'Finish or abort it, then accept again.');
  return repository;
}

/** Names the branch that git comes back to, which is not checked out meanwhile. */
const COMES_BACK = [['rebase-merge/head-name', 'rebase'], ['rebase-apply/head-name', 'rebase'], ['BISECT_START', 'bisect']] as const;
async function comesBackTo(own: string, branch: string): Promise<'rebase' | 'bisect' | null> {
  for (const [name, what] of COMES_BACK) {
    const at = await textIn(join(own, name));
    if (at === branch || at === `refs/heads/${branch}`) return what;
  }
  return (await alsoMoves(own)).has(`refs/heads/${branch}`) ? 'rebase' : null;
}

/** With `--update-refs` a rebase moves the branches below it too, each only from the commit that it had when the rebase began. */
async function alsoMoves(own: string): Promise<Map<string, string>> {
  const lines = (await textIn(join(own, 'rebase-merge/update-refs')))?.split('\n') ?? [];
  // Of each: its name, where it was and where it goes.
  return new Map(lines.flatMap((name, at): [string, string][] => (at % 3 === 0 && lines[at + 1] ? [[name, lines[at + 1]!]] : [])));
}

/** Throws when a folder has this branch open, or when git comes back to it there. `then` is what the user can do after that. */
export async function checkOpenNowhere(repository: string, branch: string, then: string) {
  const folder = await folderWith(repository, branch, then);
  if (folder) throw new ProblemError('invalid', `${branch} is open in ${folder}. Nothing was changed.`, `Switch to another branch there, then ${then}.`);
}

/**
 * Every branch that a folder has open, or that git comes back to there, with that folder. One look for all branches, for a list and for many at once:
 * `checkOpenNowhere` says more about one.
 */
export async function openBranches(repository: string): Promise<Map<string, { folder: string; what: 'open' | 'rebase' | 'bisect' }>> {
  const [common, mine] = await Promise.all([commonOf(repository), gitDirOf(repository)]);
  const found = new Map<string, { folder: string; what: 'open' | 'rebase' | 'bisect' }>();
  const add = (branch: string, folder: string, what: 'open' | 'rebase' | 'bisect') => {
    if (!found.has(branch)) found.set(branch, { folder, what });
  };
  // Of a submodule, the list does not name the folder itself.
  // The full name: a short one can be `heads/x` when there is a tag x too.
  const open = await git(repository, ['symbolic-ref', '--quiet', 'HEAD']).catch(nullIfNone);
  if (open) add(open.replace(/^refs\/heads\//, ''), repository, 'open');
  for (const { folder, branch } of await worktreesOf(repository, common)) if (branch !== null) add(branch, folder, 'open');
  const owns = [{ own: common, folder: realPath(mine) === common ? repository : dirname(common) }, ...(await ownFoldersOf(common))];
  for (const { own, folder } of owns) {
    for (const [name, what] of COMES_BACK) {
      const at = await textIn(join(own, name));
      if (at !== null) add(at.replace(/^refs\/heads\//, ''), folder, what);
    }
    for (const ref of (await alsoMoves(own)).keys()) add(ref.replace(/^refs\/heads\//, ''), folder, 'rebase');
  }
  return found;
}

/**
 * Moves a branch that is open nowhere forward, and no file. Somebody can open it, or begin a rebase of it, in the moment between the look and the
 * move. Their files are of the commit before, so git would show what came in as taken back: then the branch goes back too.
 */
export async function moveForward(repository: string, branch: string, { from, to, note, then }: { from: string; to: string; note: string; then: string }) {
  await checkOpenNowhere(repository, branch, then);
  const move = (at: string, was: string) => git(repository, ['update-ref', '--no-deref', '-m', note, `refs/heads/${branch}`, at, was]);
  await move(to, from); // Git itself refuses when the branch moved meanwhile.
  try {
    await checkOpenNowhere(repository, branch, then);
  } catch (error) {
    if (await isOnlyAt(repository, branch, to)) return; // They opened it after the move.
    await move(from, to).catch(() => {
      throw new ProblemError('cannot-accept', `${branch} got its newer commits while you opened it in a folder, and it moved again before Puffin could take that back. So git can show those commits there as if you took them back.`, `Look at \`git log ${branch}\` and at the changes in that folder before you commit there.`);
    });
    throw error;
  }
}

/** Whether all that has this branch open began at this commit. False when nobody can tell. A bisect only goes back to the name, so the commit makes no difference. */
async function isOnlyAt(repository: string, branch: string, commit: string): Promise<boolean> {
  const ref = `refs/heads/${branch}`;
  try {
    const [common, mine] = await Promise.all([commonOf(repository), gitDirOf(repository)]);
    for (const { own, folder } of [{ own: common, folder: realPath(mine) === common ? repository : dirname(common) }, ...(await ownFoldersOf(common))]) {
      const below = (await alsoMoves(own)).get(ref);
      if (below && below !== commit) return false;
      for (const kind of ['rebase-merge', 'rebase-apply']) if ((await textIn(join(own, kind, 'head-name'))) === ref && (await textIn(join(own, kind, 'orig-head'))) !== commit) return false;
      const isOpen = (await textIn(join(own, 'HEAD'))) === `ref: ${ref}`;
      if (isOpen && (await git(folder, ['diff-index', '--cached', '--quiet', commit, '--']).catch(nullIfNone)) === null) return false;
    }
    return true;
  } catch (error) {
    logFault('looking who opened a branch', error);
    return false;
  }
}

/** The branches to which git comes back in these folders of git, which are not checked out meanwhile. Agents can write there. */
export async function comeBackIn(own: string): Promise<string[]> {
  const all = [own, ...((await readdir(join(own, 'worktrees')).catch(ifMissing)) ?? []).map((name) => join(own, 'worktrees', name))];
  return (await Promise.all(all.map(async (one) => [...(await Promise.all(COMES_BACK.map(([name]) => textIn(join(one, name))))).filter((name) => name !== null).map((name) => (name.startsWith('refs/') ? name : `refs/heads/${name}`)), ...(await alsoMoves(one)).keys()]))).flat();
}

interface Listed {
  folder: string;
  branch: string | null;
  isLocked: boolean;
}

/** The real path, as far as Puffin can look. */
function realAsFar(path: string): string {
  try {
    return realPath(path);
  } catch {
    return join(realAsFar(dirname(path)), basename(path));
  }
}

/** Where git itself keeps what it knows of each linked worktree, in the repository, with the folder of that. */
async function ownFoldersOf(common: string): Promise<{ own: string; folder: string }[]> {
  const room = join(common, 'worktrees');
  return (await Promise.all(((await readdir(room).catch(ifMissing)) ?? []).map(async (name) => {
    const own = join(room, name);
    const file = await textIn(join(own, 'gitdir'));
    return file ? [{ own, folder: realAsFar(dirname(resolve(own, file))) }] : [];
  }))).flat();
}

/** All worktrees of a repository, with what git knows of them without going there. */
async function worktreesOf(repository: string, common: string): Promise<Listed[]> {
  const all: Listed[] = [];
  for (const line of (await git(repository, ['worktree', 'list', '--porcelain', '-z'])).split('\0')) {
    if (line.startsWith('worktree ')) all.push({ folder: line.slice('worktree '.length), branch: null, isLocked: false });
    else if (line.startsWith('branch refs/heads/')) all.at(-1)!.branch = line.slice('branch refs/heads/'.length);
    else if (/^locked( |$)/.test(line)) all.at(-1)!.isLocked = true;
  }
  const named = all.filter(({ folder }) => folder);
  if (named.length === all.length) return all;
  // Git leaves out where one is that has a relative path, when it cannot look there.
  const known = new Set(named.map(({ folder }) => realAsFar(folder)));
  const others = (await ownFoldersOf(common)).filter(({ folder }) => !known.has(folder));
  return [...named, ...(await Promise.all(others.map(async ({ own, folder }) => ({
    folder,
    branch: (await git(common, ['symbolic-ref', '--quiet', 'HEAD'], { env: { GIT_DIR: own } }).catch(nullIfNone))?.replace('refs/heads/', '') ?? null,
    isLocked: await isThere(join(own, 'locked')),
  }))))];
}

/** What this branch is there, for a folder that nobody can look into. Null when git says that it has another one. */
async function howThere(common: string, { folder, branch: open }: Listed, branch: string): Promise<string | null> {
  if (open === branch) return 'open';
  const real = realAsFar(folder);
  const own = (await ownFoldersOf(common)).find((one) => one.folder === real)?.own;
  const what = own && (await comesBackTo(own, branch));
  return what ? `in the middle of a ${what}` : null;
}

/** Whether a folder is closed for Puffin. Otherwise it was only the moment, such as a git that did not start. */
async function isClosed(folder: string, error: unknown): Promise<boolean> {
  if (error instanceof GitError) return !error.hasNoAnswer || (await access(folder, constants.X_OK).then(() => false, () => true));
  return !['EMFILE', 'ENFILE', 'EAGAIN'].includes((error as NodeJS.ErrnoException).code ?? '');
}

/**
 * How the user takes a worktree that is not there out of git's list. Not for one that is only closed: with it would
 * go what was staged there, and commits on no branch.
 */
function wayOut({ folder, isLocked }: Listed): string {
  const path = /^[\w./-]+$/.test(folder) ? folder : `'${folder.replaceAll("'", `'\\''`)}'`;
  return `run \`${isLocked ? `git worktree unlock ${path} && ` : ''}git worktree remove ${path}\` in your project`;
}

/** Of a folder that is not there: how it can come back, and then it would be behind. Null when it was just deleted. */
async function wayBack({ folder, isLocked }: Listed): Promise<string | null> {
  const top = disk.diskOf(folder);
  if (top && !(await isThere(top))) return 'Connect its disk';
  return isLocked ? 'Put that folder back' : null;
}

/** The folder where this branch is checked out, or null when it is nowhere. */
async function folderWith(repository: string, branch: string, then = 'accept again'): Promise<string | null> {
  const ofIts = await gitFoldersOf(repository); // Also answers for the folder itself, the first of those below.
  const { common } = ofIts;
  const all = await worktreesOf(repository, common);
  // Of a submodule, the list does not name the folder itself.
  for (const folder of new Set([repository, ...all.map((one) => one.folder)])) {
    const listed = folder === repository ? undefined : all.find((one) => one.folder === folder);
    const how = () => listed && howThere(common, listed, branch);
    let own: string;
    try {
      if (!(await isThere(folder))) {
        const fix = listed && (await wayBack(listed));
        const what = fix && (await how());
        if (what) throw new ClosedError(folder, branch, what, `${fix}, or ${wayOut(listed)}`, then);
        continue;
      }
      const places = folder === repository ? ofIts : await gitFoldersOf(folder).catch(nullIfNone);
      // It lost its connection with the repository, another one took its place, or it has no files.
      if (!places || places.common !== common || places.top !== realPath(folder)) {
        await isThere(join(folder, '.git')); // Git also says that there is no repository when it may not look for one.
        continue;
      }
      own = places.own;
    } catch (error) {
      if (!listed || error instanceof ClosedError) throw error;
      const what = await how();
      if (!what) continue; // It has another branch, and nobody has to go in there.
      throw (await isClosed(folder, error)) ? new ClosedError(folder, branch, what, 'Give Puffin access to it', then) : error;
    }
    // During a rebase or a bisect the branch is not checked out, and git still comes back to it.
    const what = await comesBackTo(own, branch);
    if (what) throw refuse(`You are in the middle of a ${what} of ${branch} in ${folder}. Nothing was changed.`, `Finish or abort it, then ${then}.`);
    if ((await git(folder, ['symbolic-ref', '--quiet', 'HEAD']).catch(nullIfNone)) !== `refs/heads/${branch}`) continue;
    for (const [name, what] of [['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']] as const) {
      if (await isThere(join(own, name))) throw refuse(`You are in the middle of a ${what} in ${folder}. Nothing was changed.`, `Finish or abort it, then ${then}.`);
    }
    return folder;
  }
  return null;
}

const LARGEST_TEXT = 1024 * 1024;
async function textIn(path: string): Promise<string | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(ifMissing);
  if (!file) return null;
  try {
    // In a copy, an agent can put anything there, also what never ends.
    const about = await file.stat();
    if (!about.isFile() || about.size > LARGEST_TEXT) throw new Error(`${path} is not a small file.`);
    return (await file.readFile('utf8')).trim();
  } finally {
    await file.close();
  }
}

const commitIn = (folder: string) => commitAt(folder, 'HEAD');
const commitOf = (repository: string, branch: string) => commitAt(repository, `refs/heads/${branch}`);

/** Whether the branch still has to move, is there already, or has newer commits on top of that. */
async function checkBranch({ repository, branch, from, to, isUndo, isNewBranch, switchTo, files }: Take): Promise<'before' | 'there' | 'further'> {
  if (files || switchTo !== undefined) {
    const [open, commit] = await Promise.all([git(repository, ['symbolic-ref', '--quiet', 'HEAD']).catch(nullIfNone), commitIn(repository)]);
    const isOn = (name: string, at: string) => (open ?? '') === (name && `refs/heads/${name}`) && commit === at;
    if (files ? commit === from : isOn(branch, from)) return 'before';
    if (switchTo !== undefined && isOn(switchTo, to)) return 'there';
    throw refuse('Another branch or commit is open in your folder now. Nothing was changed.', 'Try again.');
  }
  const now = await commitOf(repository, branch);
  if (isNewBranch && now) await checkIsOurs(repository, branch, isUndo ? from : to, now);
  if (now === (isNewBranch && !isUndo ? null : from)) return 'before';
  if (now === (isNewBranch && isUndo ? null : to)) return 'there';
  if (now && !isUndo && (await isAncestor(repository, to, now))) return 'further';
  throw refuse(now ? `${branch} just got another commit. Nothing was changed.` : `The branch ${branch} is not there any more. Nothing was changed.`, 'Try again.');
}

/** What git writes down beside each move of a branch. By it we know a branch that we made from one of the user, who can make the same at the same commit. */
const MARK = 'puffin: accept';

/** Throws when a new branch is not the one that we made. At another commit than ours it can be ours with commits of the user on top. */
async function checkIsOurs(repository: string, branch: string, made: string, now: string) {
  const moves = (await git(repository, ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`, '--'])).split('\n');
  if (now === made ? moves[0] !== MARK : !moves.includes(MARK)) throw refuse(`There is a branch ${branch} already. Nothing was changed.`, 'Choose another name.');
}

async function moveBranch(take: Take) {
  if (take.files || (await checkBranch(take)) !== 'before') return;
  if (take.switchTo !== undefined) {
    const { branch, switchTo, repository, from, to } = take;
    const note = ['-m', `checkout: moving from ${branch || from} to ${switchTo || to}`];
    if (switchTo && (await commitOf(repository, switchTo)) !== to) throw refuse(`${switchTo} just got another commit. Nothing was changed.`, 'Try again.');
    await git(repository, switchTo ? ['symbolic-ref', ...note, 'HEAD', `refs/heads/${switchTo}`] : ['update-ref', ...note, '--no-deref', 'HEAD', to]);
    return;
  }
  const ref = `refs/heads/${take.branch}`;
  const isGoing = take.isNewBranch && take.isUndo;
  if (isGoing && (await folderWith(take.repository, take.branch))) throw refuse(`You are on ${take.branch} already, so it stays.`, 'Accept the rest again.');
  // Without a commit to come from, git makes a branch only when there is none.
  await git(take.repository, isGoing ? ['update-ref', '-d', ref, take.from] : ['update-ref', ...(take.isNewBranch ? ['--create-reflog'] : []), '-m', take.note ?? MARK, ref, take.to, take.isNewBranch ? '' : take.from]).catch((error: unknown) => {
    throw error instanceof GitError && error.reason === LOCKED ? BUSY() : error;
  });
}

/** Exactly our own names: the user can have a file that begins the same. */
const LOCK_NAME = /^puffin-lock-[0-9a-f]{8}(-old)?$/;
/**
 * Who made a lock. Each one has an id, so that an engine also knows its own from the one it had before. In the file
 * `started` is as versions before UTC read it: one of those can work beside this one, and has to see that it is alive.
 */
type Holder = AgentProcess & { id?: string; startedUtc?: string };
/** The ids of the locks of this process. */
const held = new Set<string>();
let self: AgentProcess | null = null;
function ourselves(): Holder | null {
  self ??= identify(process.pid);
  return self && { ...self, started: processes.localStartOf(self.pid), startedUtc: self.started };
}

export interface Lock {
  /** False when someone deleted it, as git tells people to do. Then others may have used git meanwhile. */
  isOurs: () => boolean;
  open: () => Promise<void>;
}

/**
 * Only one engine at a time takes over the lock of a dead one, or two could each think that they have it.
 * The system lets go of this when an engine dies.
 */
async function takeOver(lock: string, work: () => Promise<void>) {
  const place = join(realPath(tmpdir()), `puffin-lock-${createHash('sha256').update(lock).digest('hex').slice(0, 16)}`);
  const letGo = holdGuard(place, 200);
  if (!letGo) throw BUSY();
  try {
    await work();
  } finally {
    letGo();
  }
}

const GUARD = /^puffin-lock-[0-9a-f]{16}(-journal)?$/;
const JOURNAL = '-journal'; // SQLite's own, beside one that is held.
/** Held by this process. */
const ourGuards = new Set<string>();

/** Returns what deletes it and lets go. Null when another one has it. */
function holdGuard(place: string, wait: number): (() => void) | null {
  if (ourGuards.has(place)) return null;
  for (let tries = 0; tries < 5; tries++) {
    try {
      // Never open one that is there but with SQLite: closing it again would drop the lock that this process has on it.
      closeSync(openSync(place, 'wx', 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const before = idAt(place);
    const guard = new DatabaseSync(place);
    try {
      guard.exec(`pragma busy_timeout = ${wait}; begin exclusive`);
    } catch {
      guard.close();
      return null;
    }
    // The one that had it before deletes it. Then this is not the one that others find there.
    if (before === undefined || idAt(place) !== before) {
      guard.close();
      continue;
    }
    ourGuards.add(place);
    return () => {
      ourGuards.delete(place);
      try {
        unlinkSync(place); // Before it lets go, so that nobody holds one that is gone.
      } catch (error) {
        ifMissing(error);
      } finally {
        guard.close();
      }
    };
  }
  return null;
}

/** Deletes those that nobody holds, of engines that died or that did not do so yet. */
export async function tidyGuards(folder = realPath(tmpdir())) {
  for (const name of await readdir(folder)) {
    const place = join(folder, name);
    const stat = GUARD.test(name) ? statOf(place) : null;
    if (stat?.isFile() && disk.isMine(stat)) {
      // A journal goes with its guard, unless an engine died in between.
      if (name.endsWith(JOURNAL)) {
        if (!statOf(place.slice(0, -JOURNAL.length))) await unlink(place).catch(ifMissing);
      } else if (stat.size === 0) holdGuard(place, 0)?.(); // Puffin never writes anything in it.
    }
    if (stat) await nextMoment(); // There can be thousands, and others wait.
  }
}

/**
 * Git's own lock: other git commands wait or stop while it is there. It names the engine that has it,
 * so that after a crash the next one can tell it from the lock of another command or a living engine.
 */
export async function lockIndex(own: string): Promise<Lock> {
  const lock = join(own, 'index.lock');
  const mark = randomUUID();
  const mine = join(own, `puffin-lock-${mark.slice(0, 8)}`);
  const there = await holderOf(lock);
  if (isHeld(there)) throw BUSY();
  held.add(mark); // Before it is there: another one in this engine must not take it for that of a dead one.
  let isDone = false;
  try {
    await writeFile(mine, JSON.stringify({ ...ourselves(), id: mark }), { flag: 'wx', mode: 0o600 });
    if (!there) await linkNew(mine, lock);
    else await takeOver(lock, async () => {
      if (JSON.stringify(await holderOf(lock)) !== JSON.stringify(there)) throw BUSY(); // Another one was first.
      await unlink(lock);
      await linkNew(mine, lock);
    });
    isDone = true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw code === 'EEXIST' || code === 'ENOENT' ? BUSY() : inWordsFor(dirname(own), 'the index of git', error);
  } finally {
    if (!isDone) held.delete(mark);
    await unlink(mine).catch(() => {});
  }
  const id = idAt(lock);
  const isOurs = () => idAt(lock) === id;
  // Left behind by engines that died. One that is trying now finds the lock.
  for (const name of await readdir(own).catch(() => [])) if (LOCK_NAME.test(name)) await unlink(join(own, name)).catch(() => {});
  const open = async () => {
    held.delete(mark);
    if (isOurs()) await unlink(lock).catch(() => unlink(lock)).catch((error: unknown) => logFault('opening the lock of git', error)); // The next try does it.
  };
  return { isOurs, open };
}

/** Not by an engine that died, because the next one takes over its lock. */
const isHeld = (holder: Holder | 'git' | null) => holder === 'git' || (holder !== null && isAlive(holder));

/** Null when there is no lock, and "git" when it is not one of ours. */
async function holderOf(lock: string): Promise<Holder | 'git' | null> {
  const text = await textIn(lock).catch(() => null);
  if (text === null) return (await exists(lock)) ? 'git' : null;
  try {
    const found = JSON.parse(text) as Holder | null;
    return typeof found?.pid === 'number' && typeof found.started === 'string' ? { ...found, started: found.startedUtc ?? startOf(found.started) } : 'git';
  } catch {
    return 'git';
  }
}

function isAlive(one: Holder): boolean {
  if (one.pid === process.pid) return one.id !== undefined && held.has(one.id);
  return identify(one.pid)?.started === one.started;
}

async function changesOf({ repository, from, to, files }: Take): Promise<Change[]> {
  if (files) return files.changes;
  const parts = (await git(repository, ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', from, to])).split('\0').filter(Boolean);
  const entry = (mode: string, oid: string) => (/^0+$/.test(mode) ? null : { mode, oid });
  return parts.flatMap((about, index) => {
    if (index % 2) return [];
    const [oldMode, mode, oldOid, oid] = about.slice(1).split(' ') as [string, string, string, string];
    return [{ path: parts[index + 1]!, from: entry(oldMode, oldOid), to: entry(mode, oid) }];
  });
}

export const same = (one: Entry | null | undefined, other: Entry | null) => (one ? one.oid === other?.oid && one.mode === other.mode : !other);

/** What git has for these paths, or for all, in the index or in a commit. */
export async function entriesIn(top: string, args: string[], paths?: string[]): Promise<Map<string, Entry>> {
  const wanted = paths && new Set(paths);
  const found = new Map<string, Entry>();
  for (const line of (await git(top, args)).split('\0').filter(Boolean)) {
    const [about, path] = [line.slice(0, line.indexOf('\t')).split(' '), line.slice(line.indexOf('\t') + 1)];
    if (!wanted || wanted.has(path)) found.set(path, { mode: about[0]!, oid: about.length === 3 && about[1] === 'blob' ? about[2]! : about[1] === 'commit' ? about[2]! : about[1]! });
  }
  return found;
}

interface State {
  /** The file as the branch has it now, or as it becomes. One of the two, or both when only the index differs. */
  isOld: boolean;
  isNew: boolean;
  stat: Stats | null;
}

/** What the user committed on top of the new commit. */
async function changedSince({ repository, branch, to }: Take): Promise<string[]> {
  return (await git(repository, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--no-ext-diff', to, `refs/heads/${branch}`])).split('\0').filter(Boolean);
}

/** Throws with the names when the user has something else in one of these places. */
async function lookAt(folder: string, changes: Change[], still: Halfway | null, files?: Files): Promise<Map<string, State>> {
  const inTheWay = new Set<string>();
  const states = await stateOf(folder, changes, inTheWay, still, files);
  if (!inTheWay.size) return states;
  const known = new Set((await git(folder, ['ls-files', '-z'])).split('\0'));
  throw inTheirWay([...inTheWay], known);
}

/** What git writes for it. Of a repository inside this one it only makes the folder, and leaves what is in it alone. */
const fileOf = (entry: Entry | null) => (entry?.mode === A_REPOSITORY ? null : entry);
const hasFileAfter = ({ path, to }: Change, files?: Files) => (files?.source ? files.source.digests[path] !== null : fileOf(to) !== null);

/** How each file is now, read as git would add it. Adds what is something else to `inTheWay`. `still` is for when it is half done. */
async function stateOf(folder: string, changes: Change[], inTheWay: Set<string>, still: Halfway | null, files?: Files): Promise<Map<string, State>> {
  const paths = new Set(changes.map(({ path }) => path));
  const owners = ownersOf(folder, changes, still, files);
  const stats = new Map<string, Stats | null>();
  for (const one of changes) {
    const { path } = one;
    const { file, blockedBy } = placeOf(folder, path, owners);
    if (blockedBy) inTheWay.add(blockedBy);
    stats.set(path, file);
    if (file?.isDirectory() && hasFileAfter(one, files)) for (const inside of await filesIn(folder, path)) if (!owners.goes(inside, statOf(join(folder, inside)))) inTheWay.add(inside);
  }
  const entries = (output: string) => {
    const found = new Map<string, Entry & { isLeftOut: boolean }>();
    for (const line of output.split('\0').filter(Boolean)) {
      const [mark, mode, oid, stage] = line.slice(0, line.indexOf('\t')).split(' ') as [string, string, string, string];
      const path = line.slice(line.indexOf('\t') + 1);
      if (stage !== '0') throw refuse(`Two versions of ${path} still clash in ${folder}. Nothing was changed.`, 'Solve that and stage it, or go back to before it. Then accept again.');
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
  const states = new Map<string, State>();
  for (const { path, from, to } of changes) {
    const file = now.get(path);
    const index = staged.get(path);
    const isInTheWay = !same(index, from) && !same(index, to);
    if ((from ?? to)?.mode === A_REPOSITORY && !fileOf(from) && !fileOf(to)) {
      const stat = stats.get(path) ?? null;
      if (isInTheWay || (stat && !stat.isDirectory())) inTheWay.add(path);
      states.set(path, { isOld: false, isNew: true, stat });
      continue;
    }
    if (files) {
      // By the file itself: what git reads can be the same for two files.
      const stat = stats.get(path);
      const isThere = isWithin(folder, path);
      const digest = isThere && stat && !stat.isDirectory() ? await digestOf(join(folder, path)) : null;
      // The file of another path, that only differs in capitals. Then this one is not there.
      const isOther = isThere && !stat && statOf(join(folder, path)) !== null;
      const isDone = files.source ? digest === files.source.digests[path] : same(file, fileOf(to));
      if ((!isDone && !isOther && digest !== files.now[path]) || isInTheWay) inTheWay.add(path);
      states.set(path, { isOld: !isDone && !(index?.isLeftOut && !stat), isNew: isDone, stat: stat! });
      continue;
    }
    if ((!same(file, fileOf(from)) && !same(file, fileOf(to))) || isInTheWay) inTheWay.add(path);
    // A file that a sparse checkout leaves out is not written either.
    const isLeftOut = index?.isLeftOut === true && !stats.get(path);
    states.set(path, { isOld: !same(file, fileOf(to)) && !isLeftOut, isNew: same(file, fileOf(to)), stat: stats.get(path)! });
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

/** To which path of the changes a file belongs. On most Macs a file is there under every name that only differs in capitals or accents. */
interface Owners {
  /** Whether it is the file of another path. Then this one is not there. */
  isOther: (path: string, file: Stats) => boolean;
  /** Whether what is at this path goes, by this name or another. */
  goes: (path: string, file: Stats | null) => boolean;
}

function ownersOf(folder: string, changes: Change[], still: Halfway | null, files?: Files): Owners {
  const goes = new Set(changes.flatMap((one) => (hasFileAfter(one, files) ? [] : [one.path])));
  // Two names that differ in more than that are hard links: then both are there.
  const isOneName = (one: string, other: string) => inOneCase(one) === inOneCase(other);
  const turnOf = ({ path, from }: Change) => (still ? (still.old.has(path) ? 0 : still.made.has(path) ? 1 : 2) : from ? 0 : 1);
  const owners = new Map<string, Set<string>>();
  for (const turn of [0, 1, 2]) {
    const found = changes.filter((one) => turnOf(one) === turn).flatMap(({ path }) => {
      const stat = statOf(join(folder, path));
      return stat && !stat.isDirectory() && ![...(owners.get(idOf(stat)) ?? [])].some((one) => isOneName(one, path)) ? [{ path, id: idOf(stat) }] : [];
    });
    // More than one with hard links.
    for (const { path, id } of found) owners.set(id, (owners.get(id) ?? new Set()).add(path));
  }
  const ownersAt = (file: Stats | null) => (file ? owners.get(idOf(file)) : undefined);
  return {
    isOther: (path, file) => ownersAt(file)?.has(path) === false,
    goes: (path, file) => goes.has(path) || [...(ownersAt(file) ?? [])].some((one) => goes.has(one) && isOneName(one, path)),
  };
}

/** What is at a path now, and what is in the way above it: a file, or a link that could lead out of the folder. */
function placeOf(folder: string, path: string, owners: Owners): { file: Stats | null; blockedBy: string | null } {
  const parts = path.split('/');
  for (let count = 1; count < parts.length; count++) {
    const above = parts.slice(0, count).join('/');
    const there = statOf(join(folder, above));
    if (!there) return { file: null, blockedBy: null };
    if (!there.isDirectory()) return { file: null, blockedBy: owners.goes(above, there) || owners.goes(path, null) ? null : above };
  }
  const file = statOf(join(folder, path));
  return { file: file && owners.isOther(path, file) ? null : file, blockedBy: null };
}

export async function filesIn(folder: string, path: string): Promise<string[]> {
  const inside = await readdir(join(folder, path), { withFileTypes: true });
  return (await Promise.all(inside.map((one) => (one.isDirectory() ? filesIn(folder, `${path}/${one.name}`) : Promise.resolve([`${path}/${one.name}`]))))).flat();
}

/** Whether the index can take these changes, without losing something else that is staged. */
const checkIndex = (folder: string, changes: Change[]) =>
  withOwnSettings(folder, { filters: true, isReadOnly: true }, (run) => changeIndex(run, changes));

/** Git can drop a staged file when a folder comes in its place, and the other way round. */
async function changeIndex(run: InCopy, changes: Change[]) {
  const ours = new Set(changes.map(({ path }) => path));
  const others = async () => (await run(['ls-files', '--stage', '-z'])).split('\0').filter((line) => line && !ours.has(line.slice(line.indexOf('\t') + 1)));
  const before = await others();
  const none = '0'.repeat(changes.flatMap(({ from, to }) => (to ?? from)?.oid ?? [])[0]?.length ?? 40);
  const lines = changes.map(({ path, to }) => `${to?.mode ?? '0'} ${to?.oid ?? none}\t${path}\0`);
  await run(['update-index', '-z', '--index-info'], [...lines.filter((line) => line.startsWith('0 ')), ...lines.filter((line) => !line.startsWith('0 '))].join(''), { settings: WHOLE });
  const after = new Set(await others());
  const lost = before.filter((line) => !after.has(line)).map((line) => line.slice(line.indexOf('\t') + 1));
  if (lost.length) throw inTheirWay(lost, new Set(lost));
}
const WHOLE: [string, string][] = [['core.splitIndex', 'false']];

/** Lets git write the new files beside the project, and the index that goes with them. Returns which files it wrote. */
async function makeFiles(folder: string, commit: string, changes: Change[], waiting: Change[], files: string, index: string, source?: Files['source']): Promise<{ written: Set<string>; left: Set<string> }> {
  return withOwnSettings(folder, { filters: true }, async (run, own) => {
    const ours = new Set(changes.map(({ path }) => path));
    const marked = (await run(['ls-files', '-v', '-z'])).split('\0').flatMap((line) => (ours.has(line.slice(2)) ? [{ mark: line[0]!, path: line.slice(2) }] : []));
    const skipped = marked.flatMap(({ mark, path }) => (mark.toUpperCase() === 'S' ? [path] : []));
    // One with that mark can be there all the same: then it is a file like the others.
    const left = new Set(skipped.filter((path) => !statOf(join(folder, path))));
    // What comes back in the index gets the mark that it had.
    const known = new Set(marked.map(({ path }) => path));
    for (const { path, to } of changes) if (to?.mark && !known.has(path)) {
      marked.push({ mark: to.mark, path });
      if (to.mark.toUpperCase() === 'S') skipped.push(path);
    }
    await changeIndex(run, changes);
    const isSparse = (await run(['config', '--type=bool', '--get', 'core.sparseCheckout']).catch(nullIfNone)) === 'true';
    const added = isSparse ? changes.filter(({ from, to }) => !from && to).map(({ path }) => path) : [];
    if (added.length) {
      const inside = new Set((await run(['sparse-checkout', 'check-rules', '-z'], asInput(added))).split('\0'));
      for (const path of added) if (!inside.has(path) && !(await exists(join(folder, path)))) left.add(path);
    }
    const written = waiting.flatMap(({ path, to }) => ((source ? source.digests[path] !== null : fileOf(to)) && !left.has(path) ? [path] : []));
    if (source) await cloneExactly(source.place, files, written, { isSame: true });
    // The new attributes say how the new files are written.
    else if (written.length) await run(['checkout-index', '--force', '-z', '--stdin', `--prefix=${files}/`], asInput(written), { env: { GIT_ATTR_SOURCE: commit } });
    const named = changes.filter(({ to }) => to?.isOnlyNamed);
    if (named.length) await onlyName(run, join(dirname(own), 'named'), named);
    // The marks of the user stay.
    const isThere = new Set(changes.flatMap(({ path, to }) => (to ? [path] : [])));
    for (const [flag, paths] of [['--skip-worktree', [...new Set([...skipped, ...left])]], ['--assume-unchanged', marked.flatMap(({ mark, path }) => (mark !== mark.toUpperCase() ? [path] : []))]] as const) {
      const kept = paths.filter((path) => isThere.has(path));
      if (kept.length) await run(['update-index', flag, '-z', '--stdin'], asInput(kept), { settings: WHOLE });
    }
    await copyFile(own, index);
    return { written: new Set(written), left };
  });
}

/** Only `git add -N` can do this, and it wants to see a file. So it gets one in a folder of ours. */
async function onlyName(run: InCopy, place: string, changes: Change[]) {
  for (const { path, to } of changes) {
    await mkdir(dirname(join(place, path)), { recursive: true });
    if (to!.mode === '120000') await symlink('nothing', join(place, path));
    else await writeFile(join(place, path), '', { mode: to!.mode === '100755' ? 0o777 : 0o666 });
  }
  const paths = asInput(changes.map(({ path }) => path));
  await run(['update-index', '--force-remove', '-z', '--stdin'], paths, { settings: WHOLE });
  await run(['add', '--intent-to-add', '--force', '--sparse', '--pathspec-from-file=-', '--pathspec-file-nul'], paths, { env: { GIT_WORK_TREE: place, GIT_LITERAL_PATHSPECS: '1' }, settings: WHOLE });
}

/** Writes what is staged of these, byte for byte as git has it, when the commit does not have it. */
export async function keepStaged(folder: string, changes: Change[], place: string) {
  const paths = changes.filter(({ from, to }) => from && !from.isOnlyNamed && from.mode !== A_REPOSITORY && !same(from, to)).map(({ path }) => path);
  if (!paths.length) return;
  await withOwnSettings(folder, { filters: false, isReadOnly: true }, async (run, own) => {
    await writeFile(join(dirname(own), 'info/attributes'), '* -text !eol -ident -filter !working-tree-encoding\n'); // These count before those of the project.
    await run(['checkout-index', '--ignore-skip-worktree-bits', '-z', '--stdin', `--prefix=${place}/`], asInput(paths));
  });
}

/** One file: the old one goes away, the new one comes where nothing is. */
async function replaceFile(folder: string, room: string, { path, old, new: made }: Step, rights: Rights) {
  if (old === null && made === null) return; // A sparse checkout leaves it out.
  const place = join(folder, path);
  const theirs = () => inTheirWay([path], new Set(old === null ? [] : [path]));
  try {
    if (old !== null) {
      // Until the new one is there the path has no file. So nothing else happens in between: what was taken is read after it.
      if (!(await moveAway(folder, path, join(room, 'old')))) throw theirs();
    } else {
      if (!isWithin(folder, path)) throw theirs();
      await makeAbove(folder, path, rights);
      if ((await lstat(place).catch(() => null))?.isDirectory()) await removeEmpty(place);
    }
    if (made !== null) await linkNew(join(room, 'new', path), place);
    if (old !== null && (await digestOf(join(room, 'old', path))) !== old) throw theirs();
    if (made === null) return;
    if (isWithin(folder, path)) return void (await unlink(join(room, 'new', path)));
    // A folder above it just became a link. Only this second name goes again, wherever it is.
    if ((await digestOf(place)) === made) await unlink(place);
    throw theirs();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EEXIST' || code === 'ENOTEMPTY' || code === 'ENOTDIR' || (code === 'ENOENT' && old !== null)) throw theirs();
    throw inWordsFor(folder, path, error);
  }
}

/** Moves what is there now away, exactly as it is, and returns what it is. */
const takeAway = async (folder: string, path: string, to: string) => ((await moveAway(folder, path, to)) ? digestOf(join(to, path)) : null);

/** Returns false when it is not there, because something above it became a link. */
async function moveAway(folder: string, path: string, to: string): Promise<boolean> {
  if (!isWithin(folder, path)) return false;
  const away = join(to, path);
  await mkdir(dirname(away), { recursive: true });
  // What is there from an earlier try is not written over.
  if (await exists(away)) throw new Error('Something is in this place already.');
  await rename(join(folder, path), away);
  if (isWithin(folder, path)) return true;
  // A folder above it just became a link, so this may be a file from elsewhere. It goes back through that same link.
  if (await linkNew(away, join(folder, path)).then(() => true, () => false)) await unlink(away);
  return false;
}

/** Undoes as much as was done. What the user saved in the place of a new file stays there. */
async function putBack(folder: string, room: string, steps: Step[], rights?: Rights) {
  // An old file that did not move yet can also be there under the name of a new one.
  const still = new Set(hadOld(steps).flatMap(({ path }) => {
    const stat = statOf(join(room, 'old', path)) ? null : statOf(join(folder, path));
    return stat ? [idOf(stat)] : [];
  }));
  for (const { path, new: made } of steps.toReversed()) {
    const now = made === null ? null : statOf(join(folder, path));
    if (!now || still.has(idOf(now)) || !isWithin(folder, path) || (await digestOf(join(folder, path))) !== made) continue;
    const undone = join(room, 'undone');
    if ((await takeAway(folder, path, undone)) === made) continue;
    // Someone saved it in the same moment.
    await giveBack(folder, path, undone, rights);
  }
  await dropEmpty(folder, steps.filter(({ old }) => old === null));
  await returnOld(folder, room, steps, rights);
}

/** Every old file gets its place again, when nothing else is there. */
async function returnOld(folder: string, room: string, steps: Step[], rights?: Rights) {
  for (const { path } of hadOld(steps)) if (await exists(join(room, 'old', path))) await giveBack(folder, path, join(room, 'old'), rights);
}

async function giveBack(folder: string, path: string, from: string, rights: Rights = {}) {
  const place = join(folder, path);
  if (!isWithin(folder, path)) return; // It stays with us.
  if ((await lstat(place).catch(() => null))?.isDirectory()) await removeEmpty(place).catch(() => {});
  try {
    await makeAbove(folder, path, rights);
    const isLinked = await linkNew(join(from, path), place).then(() => true, async (error: unknown) => {
      if (IN_THE_WAY.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await copyNew(join(from, path), place); // Then a copy. Ours stays where it is.
      return false;
    });
    if (!isWithin(folder, path)) return void (await unlink(place)); // It led elsewhere, so it stays with us.
    if (!isLinked) return;
  } catch (error) {
    if (!IN_THE_WAY.has((error as NodeJS.ErrnoException).code ?? '')) throw error;
    const [mine, theirs] = await Promise.all([join(from, path), place].map((one) => lstat(one).catch(() => null)));
    if (!mine || !theirs || disk.idOf(mine) !== disk.idOf(theirs)) return; // The user has another one there. This one stays with us.
  }
  await unlink(join(from, path)); // It has its first name again.
}

const IN_THE_WAY = new Set(['EEXIST', 'ENOTDIR', 'ENOTEMPTY']);

/** Never over something else. Leaves nothing when it does not get all of it there. */
async function copyNew(from: string, to: string) {
  const file = await lstat(from);
  if (file.isSymbolicLink()) return void (await linkNew(from, to));
  await copyFile(from, to, constants.COPYFILE_EXCL).catch(async (error: unknown) => {
    // A part of ours can be there. It is ours as long as the content is the beginning of it.
    if (!IN_THE_WAY.has((error as NodeJS.ErrnoException).code ?? '') && (await isBeginningOf(to, from))) await unlink(to);
    throw error;
  });
  await chmod(to, file.mode & 0o777); // Some systems take the umask off.
  await flush(to);
}

async function isBeginningOf(part: string, whole: string): Promise<boolean> {
  const [one, all] = await Promise.all([part, whole].map((path) => readFile(path).catch(() => null)));
  return !!one && !!all && all.subarray(0, one.length).equals(one);
}

/** The empty folder of a repository that is not in the new commit. One with something in it stays, as with git. */
async function dropRepositories(folder: string, changes: Change[]) {
  for (const { path, from, to } of changes) if (from && !fileOf(from) && !to && isWithin(folder, path)) await rmdir(join(folder, path)).catch(() => {});
}
async function makeRepositories(folder: string, changes: Change[]) {
  for (const { path, to } of changes) if (to && !fileOf(to) && isWithin(folder, path)) await mkdir(join(folder, path), { recursive: true });
}

/** A folder with nothing but empty folders in it. */
async function removeEmpty(folder: string) {
  for (const one of await readdir(folder)) await removeEmpty(join(folder, one));
  await rmdir(folder);
}

async function dropEmpty(folder: string, gone: { path: string }[]) {
  for (const place of new Set(gone.map(({ path }) => dirname(path)))) await dropEmptyFolders(folder, place).catch((error: unknown) => logFault('removing empty folders', error));
}

async function dropEmptyFolders(folder: string, path: string) {
  for (let up = path; up !== '.'; up = dirname(up)) {
    if (!isWithin(folder, up)) return;
    const place = join(folder, up);
    // Once more when it fails, or the folder keeps its old name when only its capitals or accents change. This never deletes one with something in it.
    const isGone = await rmdir(place).catch(() => rmdir(place)).then(() => true, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
    if (!isGone) return;
  }
}

/** Puts the new index in place, with what git remembers about each file, so that it need not read them again. */
async function finishIndex(folder: string, made: string, index: string, check: () => void) {
  await withOwnSettings(folder, { filters: true }, (run) =>
    run(['update-index', '-q', '--refresh'], undefined, { env: { GIT_INDEX_FILE: made }, settings: WHOLE }).catch(() => {}), // It fails when the user has other changes.
  );
  const mode = await stat(index).then((one) => one.mode & 0o777, () => 0o644);
  await chmod(made, mode);
  await flush(made);
  check();
  await rename(made, index);
  await flush(dirname(index)).catch((error: unknown) => logFault('flushing the index', error)); // It is there, so it cannot be undone any more.
}
