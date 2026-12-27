import { chmod, copyFile, link, lstat, mkdir, readdir, unlink, utimes } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { copies, disk, type Batch } from '../platform/index.ts';
import { ifMissing } from './kept.ts';

// Copies that share their room on the disk with the original, until one of the two changes.

/** How many shells go side by side, and how many files one `cp` gets. */
const SHELLS = 6;
const AT_ONCE = 200;

/** Returns which files were gone before they could be copied. Any other fault is thrown. All of it goes below `top`. */
export async function cloneFiles(top: string, batches: Batch[], signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const parts = batches.flatMap(({ from, to }) => Array.from({ length: Math.ceil(from.length / AT_ONCE) }, (_, index) => ({ from: from.slice(index * AT_ONCE, (index + 1) * AT_ONCE), to })));
  const shells = Array.from({ length: Math.min(SHELLS, parts.length) }, (_, index) => parts.filter((__, number) => number % SHELLS === index));
  const missing = await Promise.all(shells.map(async (mine) => {
    if (await copies.clone(mine, signal)) return [];
    signal?.throwIfAborted();
    return (await Promise.all(mine.flatMap(({ from, to }) => from.map((one) => isMissing(one, join(to, basename(one))))))).flat();
  }));
  // A file that the user locked must not be locked here.
  if (batches.length) await copies.unlock(top, signal);
  return missing.flat();
}

/** Something went wrong with a few: those are copied one by one, which says why. */
async function isMissing(from: string, to: string): Promise<string[]> {
  const [here, there] = await Promise.all([from, to].map((path) => lstat(path).catch(ifMissing)));
  if (!here) {
    await unlink(to).catch(ifMissing); // It can be a part of it.
    return [from];
  }
  if (there && (there.size === here.size || here.isSymbolicLink())) return [];
  await unlink(to).catch(ifMissing);
  return copyFile(from, to).then(() => [], (error: unknown) => (ifMissing(error), [from]));
}

/** The names of each file, and whether it has more of them elsewhere. */
async function namesOf(folder: string, paths: string[]) {
  const names = new Map<string, { paths: string[]; hasMore: boolean }>();
  for (const path of paths) {
    const stat = await lstat(join(folder, path));
    const file = `${stat.dev} ${disk.idOf(stat)}`;
    const known = [...(names.get(file)?.paths ?? []), path];
    names.set(file, { paths: known, hasMore: stat.nlink > known.length });
  }
  return names;
}

/** Which of these files are also somewhere under a name that is not one of these. */
export const namedElsewhere = async (folder: string, paths: string[]) => new Set([...(await namesOf(folder, paths)).values()].flatMap((one) => (one.hasMore ? one.paths : [])));

/**
 * These files as they are, with their rights and with what macOS keeps with them, such as tags. Two names
 * of one file stay that. With `isSame` one that has another name elsewhere becomes one more name of it.
 */
export async function cloneExactly(from: string, to: string, paths: string[], { isSame = false } = {}) {
  for (const folder of new Set(paths.map((path) => dirname(path)))) await mkdir(join(to, folder), { recursive: true });
  const folders = new Map<string, string[]>();
  const names = [...(await namesOf(from, paths)).values()];
  const linked = new Set<string>();
  for (const { paths: [first], hasMore } of names) {
    const file = join(from, first!);
    // Where the disk cannot do that, it is a file of its own.
    if (isSame && hasMore && !(await lstat(file)).isSymbolicLink() && (await link(file, join(to, first!)).then(() => true, () => false))) linked.add(first!);
    else folders.set(dirname(first!), [...(folders.get(dirname(first!)) ?? []), file]);
  }
  const missing = await cloneFiles(to, [...folders].map(([folder, files]) => ({ from: files, to: join(to, folder) })));
  if (missing.length) throw new Error(`${missing[0]} is gone.`);
  for (const { paths: [first, ...others] } of names) {
    const [was, made] = await Promise.all([lstat(join(from, first!)), lstat(join(to, first!))]);
    if (!was.isSymbolicLink() && !linked.has(first!)) {
      if (made.mode !== was.mode) await chmod(join(to, first!), was.mode & 0o7777);
      await utimes(join(to, first!), new Date(), new Date()); // It is new here, and a build has to see that.
    }
    for (const other of others) await link(join(to, first!), join(to, other));
  }
}

/** Everything in a folder, also what git does not know. `wants` can leave out names. */
export async function cloneFolder(from: string, to: string, { wants = () => true, signal }: { wants?: (name: string, isTop: boolean) => boolean; signal?: AbortSignal } = {}): Promise<string[]> {
  const batches: Batch[] = [];
  const walk = async (path: string, isTop: boolean): Promise<void> => {
    signal?.throwIfAborted();
    const target = join(to, path);
    await mkdir(target, { recursive: true });
    const inside = (await readdir(join(from, path), { withFileTypes: true }).catch((error: unknown) => ifMissing(error) ?? [])).filter(({ name }) => wants(name, isTop));
    const files = inside.filter((one) => one.isFile() || one.isSymbolicLink()).map(({ name }) => join(from, path, name));
    if (files.length) batches.push({ from: files, to: target });
    await Promise.all(inside.filter((one) => one.isDirectory()).map(({ name }) => walk(join(path, name), false)));
  };
  await walk('', true);
  return cloneFiles(to, batches, signal);
}
