import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, lstatSync, type Stats } from 'node:fs';
import { link, lstat, mkdir, open, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { isInside, realPath } from './paths.ts';

// The engine deletes nothing that could be of the user. What it takes away or replaces moves to a
// folder of Puffin on the same disk, with a list of where it came from, and only that folder is
// emptied, long after. So a fault anywhere else never costs more than looking there.

/** How long everything stays. */
export const KEEP_TIME = 14 * 24 * 60 * 60 * 1000;

/** Of a folder, for as long as it exists: another one in its place has another number or another time. */
export function identityOf(folder: string): string | null {
  const stat = lstatSync(folder, { throwIfNoEntry: false, bigint: true });
  return stat?.isDirectory() ? `${stat.ino}-${stat.birthtimeNs}` : null;
}

/** Whether this is the very folder that Puffin made there, with no link on the way from `root` to it. */
export function isProven(root: string, folder: string, identity: string): boolean {
  if (identity === '' || folder === root || !isInside(root, folder)) return false;
  return realPath(folder) === join(realPath(root), relative(root, folder)) && identityOf(folder) === identity;
}

/** What a file is, whatever the clock says: its kind, rights and content. Null when there is none, or a folder. */
export async function digestOf(path: string): Promise<string | null> {
  const stat = await lstat(path).catch(ifMissing);
  if (!stat || stat.isDirectory()) return null;
  const hash = createHash('sha256');
  if (stat.isSymbolicLink()) return `link ${hash.update(await readlink(path)).digest('hex')}`;
  if (!stat.isFile()) return `other ${stat.ino}`;
  for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return `${(stat.mode & 0o777).toString(8)} ${hash.digest('hex')}`;
}

export function ifMissing(error: unknown): null {
  if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  return null;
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

interface About {
  what: string;
  keptAt: number;
  /** Where it was. Paths of an Accept are below it. */
  from: string;
  /** False when Puffin is not certain that it made this. Then it is never emptied. */
  isKnown: boolean;
}

/** Moves a folder or file into a new folder inside `place`, which is on the same disk. Returns where it is now. */
export async function moveAside(place: string, from: string, about: Pick<About, 'what'> & Partial<About>): Promise<string> {
  const now = new Date();
  const folder = join(place, `${now.toISOString().slice(0, 19).replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const full: About = { keptAt: now.getTime(), from, isKnown: true, ...about };
  await writeWhole(join(folder, 'about.json'), `${JSON.stringify(full, null, 2)}\n`);
  const to = join(folder, 'was');
  try {
    await rename(from, to);
  } catch (error) {
    await rm(folder, { recursive: true, force: true }); // Only the list is in it.
    throw error;
  }
  return to;
}

export async function keptIn(place: string): Promise<{ folder: string; about: About }[]> {
  const names = await readdir(place).catch((error: unknown) => ifMissing(error) ?? []);
  const all = await Promise.all(names.map(async (name) => {
    const about = await readFile(join(place, name, 'about.json'), 'utf8').then((text) => JSON.parse(text) as About).catch(() => null);
    return about ? [{ folder: join(place, name), about }] : [];
  }));
  return all.flat();
}

/** The only place where the engine deletes: what lies there long enough, and is certain to be its own. */
export async function emptyKept(place: string, before = Date.now() - KEEP_TIME) {
  if (lstatSync(place, { throwIfNoEntry: false })?.isDirectory() !== true) return;
  for (const { folder, about } of await keptIn(place)) {
    if (!about.isKnown || !(about.keptAt < before) || realPath(folder) !== join(realPath(place), relative(place, folder))) continue;
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Whether every folder between `top` and this file is a real one. A link could lead out of the project. */
export async function isWithin(top: string, path: string): Promise<boolean> {
  const parts = dirname(path).split(sep).filter((part) => part !== '.' && part !== '');
  for (let count = 1; count <= parts.length; count++) {
    const stat = await lstat(join(top, ...parts.slice(0, count))).catch(ifMissing);
    if (!stat) return true; // There is nothing yet.
    if (!stat.isDirectory()) return false;
  }
  return true;
}

