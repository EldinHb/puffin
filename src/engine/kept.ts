import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, readlinkSync, mkdirSync, statSync, type Stats } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { disk, type FileId } from '../platform/index.ts';
import type { KeptCommit } from '../protocol/index.ts';
import { A_DAY, type Days } from './days.ts';
import { git } from './git.ts';
import { logFault } from './log.ts';
import { isInside, realPath } from './paths.ts';

// The engine deletes nothing that could be of the user. What it takes away or replaces moves to a
// folder of Puffin on the same disk, with a list of where it came from, and only that folder is
// emptied, long after. So a fault anywhere else never costs more than looking there.

/** How long everything stays, in days on which Puffin ran. */
export const KEEP_DAYS = 14;

/** Of a folder, for as long as it exists: another one in its place has another number or another time. */
export function identityOf(folder: string): string | null {
  const stat = lstatSync(folder, { throwIfNoEntry: false, bigint: true });
  return stat?.isDirectory() ? disk.identityOf(stat) : null;
}

/** Whether this is the very folder that Puffin made there, with no link on the way from `root` to it. */
export function isProven(root: string, folder: string, identity: string): boolean {
  if (identity === '' || folder === root || !isInside(root, folder)) return false;
  return realPath(folder) === join(realPath(root), relative(root, folder)) && identityOf(folder) === identity;
}

/** In bytes. Reading less than this at once is many times faster than in parts, and holds nobody up. */
const SMALL = 256 * 1024;

/** What is there, itself and not what it leads to. Null when nothing is. */
export function statOf(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch (error) {
    return ifMissing(error);
  }
}

/** What a file is, whatever the clock says: its kind, rights and content. Null when there is none, or a folder. */
export async function digestOf(path: string): Promise<string | null> {
  const stat = statOf(path);
  if (!stat || stat.isDirectory()) return null;
  const hash = createHash('sha256');
  if (stat.isSymbolicLink()) return `link ${hash.update(readlinkSync(path)).digest('hex')}`;
  if (!stat.isFile()) return `other ${disk.idOf(stat)}`;
  if (stat.size < SMALL) hash.update(readFileSync(path));
  else for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return `${(stat.mode & 0o777).toString(8)} ${hash.digest('hex')}`;
}

export function ifMissing(error: unknown): null {
  if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  return null;
}

/** Which file is there, whatever its name. Undefined when none is. */
export function idAt(path: string): FileId | undefined {
  const stat = statOf(path);
  return stat ? disk.idOf(stat) : undefined;
}

/** Waits until it is on the disk itself, so that a power cut cannot take it back. */
export async function flush(path: string) {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Writes a file that is there as a whole or not at all, also after a power cut. */
export async function writeWhole(path: string, text: string) {
  const passing = `${path}.${randomUUID().slice(0, 8)}`;
  await writeFile(passing, text, { flag: 'wx', mode: 0o600 });
  await flush(passing);
  await rename(passing, path);
  await flush(dirname(path));
}

/** Gives a file a second name where nothing is. When something is there, that stays, and this fails with EEXIST. */
export async function linkNew(from: string, to: string): Promise<Stats> {
  const file = await lstat(from);
  if (file.isSymbolicLink()) await symlink(await readlink(from), to);
  else await link(from, to);
  return file;
}

export const KINDS = ['replaced', 'replaced-by-git', 'brought-back', 'removed-chat', 'unused-copy', 'repository', 'removed-file', 'other'] as const;

export interface About {
  /** In words, for someone who looks in the folder. */
  what: string;
  kind: (typeof KINDS)[number];
  /** 0 for something that nobody can miss. That goes at once. */
  keptAt: number;
  /** Which day it was when Puffin first counted for it, by the id of the count. */
  seen?: Record<string, number>;
  /** Where it was. Paths of an Accept are below it. */
  from: string;
  /** False when Puffin is not certain that it made this. Then it is never emptied. */
  isKnown: boolean;
  /** Of the folder that this file is in. Another folder with the same name is never emptied. */
  identity: string | null;
  /** The chat it belonged to. */
  chatTitle: string | null;
  /** What was left out, because a build or the setup command makes it again and nobody changed it. */
  leftOut: string[];
  /** Commits that no branch has. The ref holds them for git, and goes with this. */
  held?: Held;
  /** For what an Accept replaced: later versions that the user was told of. */
  told?: Record<string, string>;
}

interface Held {
  repository: string;
  ref: string;
  commit: string;
  commits: KeptCommit[];
}
const REFS = 'refs/puffin/kept-commits/';
export const newHeldRef = () => REFS + randomUUID();

/** Only a ref that Puffin made for this. When the repository is not there any more, neither is the ref. */
async function letGo({ repository, ref, commit }: Held) {
  if (!ref.startsWith(REFS) || !/^[0-9a-f-]{36}$/.test(ref.slice(REFS.length))) return;
  const now = await git(repository, ['rev-parse', '--verify', '--quiet', ref]).catch(() => null);
  if (now === commit) await git(repository, ['update-ref', '--no-deref', '-d', ref, commit]);
}

/** On a disk where Puffin's data folder is not. */
const ON_OTHER_DISK = `.puffin-kept-${disk.userId}`;
/** Where that disk lets nobody make a folder at its top. */
const IN_GIT = 'puffin-kept';

/**
 * Where to keep what is in this folder now. It has to be on the same disk, or moving there would be
 * copying. Normally that is `home`, in Puffin's data folder, which agents cannot see. On another disk
 * it is a folder at the top of that one, for this user only. Null when neither is possible.
 */
export function keptPlaceOf(home: string, folder: string): string | null {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const dev = statSync(folder, { throwIfNoEntry: false })?.dev;
  if (dev === undefined || statSync(home).dev === dev) return home;
  let top = realPath(folder);
  while (dirname(top) !== top && statSync(dirname(top)).dev === dev) top = dirname(top);
  const place = join(top, ON_OTHER_DISK);
  try {
    mkdirSync(place, { mode: 0o700, recursive: true });
    const stat = lstatSync(place);
    // Someone else can have made it, to read along.
    return stat.isDirectory() && disk.isMine(stat) && disk.isPrivate(stat) ? place : null;
  } catch {
    return null;
  }
}
/** The place of last resort. */
export const keptInGit = (gitFolder: string) => join(gitFolder, IN_GIT);

/** The kept places outside the data folder, which agents may not see either. */
export function otherKeptPlaces(folders: string[]): string[] {
  const disks = disk.disks().map((one) => join(one, ON_OTHER_DISK));
  return [...disks.filter((one) => lstatSync(one, { throwIfNoEntry: false })), ...folders.map((folder) => keptInGit(join(folder, '.git')))];
}
export const namesKeptPlace = (text: string) => /\/\.puffin-kept-\d+\b|\.git\/puffin-kept\b/i.test(text); // A Mac's disk does not tell capitals apart.

/** Moves a folder or file into a new folder inside `place`, which is on the same disk. Returns where it is now. */
export async function moveAside(place: string, from: string, about: Pick<About, 'what' | 'kind'> & Partial<About>, /** With `copyFile` the file stays there too. */ bring: (from: string, to: string) => Promise<void> = rename): Promise<string> {
  const now = new Date();
  const folder = join(place, `${now.toISOString().slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const full: About = { keptAt: now.getTime(), from, isKnown: true, chatTitle: null, leftOut: [], ...about, identity: identityOf(folder) };
  await writeWhole(join(folder, 'about.json'), `${JSON.stringify(full, null, 2)}\n`);
  const to = join(folder, 'was');
  try {
    await bring(from, to);
  } catch (error) {
    await rm(folder, { recursive: true, force: true }); // Only the list is in it, and perhaps a part of a copy.
    throw error;
  }
  await flush(folder);
  return to;
}

export interface KeptThing {
  folder: string;
  about: About;
}

/** The user hears of something in it, so its time begins again. */
export const retell = ({ folder, about }: KeptThing, told: Record<string, string>) => writeWhole(join(folder, 'about.json'), `${JSON.stringify({ ...about, told, keptAt: Date.now(), seen: {} }, null, 2)}\n`);

export async function keptIn(place: string): Promise<KeptThing[]> {
  const names = await readdir(place).catch((error: unknown) => ifMissing(error) ?? []);
  const all = await Promise.all(names.map(async (name) => {
    const about = await readFile(join(place, name, 'about.json'), 'utf8').then((text) => JSON.parse(text) as About).catch(() => null);
    return about ? [{ folder: join(place, name), about }] : [];
  }));
  return all.flat();
}

/** How many more days Puffin has to count before it goes. Null when it is never emptied. */
export function daysLeft({ isKnown, keptAt, seen }: About, { id, count }: Days): number | null {
  if (!isKnown) return null;
  // The day on which it came counts too, but was not a whole one. So it goes one count later.
  return keptAt === 0 ? 0 : Math.max(0, KEEP_DAYS + 1 - (count - (seen?.[id] ?? count)));
}

/** What to say: never more than what was promised. And the earliest moment on which it can go. */
export function stays(about: About, days: Days): { daysLeft: number | null; until: number | null } {
  const left = daysLeft(about, days);
  if (left === null) return { daysLeft: null, until: null };
  return { daysLeft: Math.min(KEEP_DAYS, left), until: Date.now() + Math.max(0, left * A_DAY - (days.passed ?? 0)) };
}

/** One that was being deleted, and that did not work until the end. */
const GOING = 'going-';
const isGoing = (folder: string) => basename(folder).startsWith(GOING);

/** The only place where the engine deletes: what lies there long enough, and is certain to be its own. */
export async function emptyKept(place: string, days: Days) {
  if (lstatSync(place, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  for (const { folder, about } of await keptIn(place)) {
    // One that cannot be deleted does not hold up the others.
    try {
      if (daysLeft(about, days) === 0 || isGoing(folder)) await deleteKept(place, folder);
      else if (about.isKnown && about.seen?.[days.id] === undefined && isProven(place, folder, about.identity ?? '')) await writeWhole(join(folder, 'about.json'), `${JSON.stringify({ ...about, seen: { ...about.seen, [days.id]: days.count } }, null, 2)}\n`);
    } catch (error) {
      logFault('emptying what was kept', error);
    }
  }
}

/** Deletes one of them for good. Returns false, and does nothing, when this is not the very folder that Puffin made there. */
export async function deleteKept(place: string, folder: string): Promise<boolean> {
  const about = (await keptIn(place)).find((one) => one.folder === folder)?.about;
  if (!about || !isProven(place, folder, about.identity ?? '')) return false;
  // Before the list, which is the only thing that knows of it.
  if (about.held) await letGo(about.held);
  // Under a new name nobody else is in it any more. A link in it is deleted, and not what it leads to.
  const going = join(place, `${GOING}${randomUUID().slice(0, 8)}`);
  await rename(folder, going);
  if (!isProven(place, going, about.identity!)) {
    await rename(going, folder);
    return false;
  }
  // The list goes last: after a crash halfway the next time finishes it.
  const old = join(going, 'was');
  await openFolders(old);
  await rm(old, { recursive: true, force: true, maxRetries: 3 });
  await rm(going, { recursive: true, force: true, maxRetries: 3 });
  return true;
}

/** Lets us into every folder, also those that an agent closed. */
async function openFolders(path: string): Promise<void> {
  const stat = statOf(path);
  if (!stat?.isDirectory()) return;
  if ((stat.mode & 0o700) !== 0o700) await chmod(path, 0o700);
  for (const name of await readdir(path)) await openFolders(join(path, name));
}

/** Whether every folder between `top` and this file is a real one. A link could lead out of the project. */
export function isWithin(top: string, path: string): boolean {
  const parts = dirname(path).split(sep).filter((part) => part !== '.' && part !== '');
  for (let count = 1; count <= parts.length; count++) {
    const stat = statOf(join(top, ...parts.slice(0, count)));
    if (!stat) return true; // There is nothing yet.
    if (!stat.isDirectory()) return false;
  }
  return true;
}

