import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { disk, type FileId } from '../platform/index.ts';
import { isInside } from './paths.ts';
import { commitText } from './commits.ts';
import { entriesOf, git, GitError, inOneCase, nullIfNone, orElse, withEntries, withOwnSettings, type Entry } from './git.ts';

// Which files a copy had before its agent began and that git ignored: what the setup built, and what Puffin copied
// from the folder of the user. That can be private or huge, and it must not become work of the agent when git ignores
// it no longer, whoever changed that. So Puffin remembers them. As long as they are the same they are in no result:
// they are in git's own list of ignored files in the copy, and what gets round that is taken out of the result.

/** What was in a copy before the agent began. */
export interface Listed {
  /** From the top of the copy. A folder that git ignores as a whole ends with a slash. */
  path: string;
  /** Who made it. `before` is something else that was there, and of `unsure` nobody knows when it came. */
  of: 'setup' | 'copied' | 'before' | 'unsure';
  /** The number that the disk gave it, which stays when it is moved. */
  number?: number;
  size?: number;
  /** When it last changed. Of a folder that the user chose to copy: when it was as Puffin copied it. */
  time?: number;
  /** The name that git gives its content. The same written anew, as Puffin itself does in a copy, is no change. */
  oid?: string;
  /** The same with the ends of its lines as git stores them, when those are others. */
  text?: string;
  /** Under which name the chat said that it is left out, and in which turn. That can be rewound. */
  said?: string;
  saidIn?: string;
  /** A file that a worker made as an exact copy of one that Puffin copied for it, as long as it has that content. */
  like?: { path: string; oid: string };
  /** The name of the repository of the chat from whose copy the agent moved it. */
  source?: string;
}

/** On the list of another repository of the chat, from where an agent can move and copy files too. */
export interface Elsewhere extends Listed {
  source: string;
  /** Its path as the user knows it. */
  name: string;
}

/**
 * A file that was there before and that the agent changed or moved. With `like` it is a new one that is the same as
 * that one. `isMoved` is on that very file, out of a large folder: it stays known when its content changes.
 */
export type Changed = Pick<Listed, 'path' | 'of' | 'source'> & { like?: string; isMoved?: true };

/** What a result does not have, under its name now. `from` is its place on the list. */
export type Left = Pick<Listed, 'path' | 'of' | 'source' | 'number'> & { from: string };

interface Place {
  at: string;
  /** In the copy. */
  path: string;
  /** Nothing outside it is looked at. */
  root: string;
  isCopy: boolean;
  /** When the copy was as the user had it. */
  copiedAt: number;
}
/** A folder that the user chose to copy, with too much in it to know each file. */
export interface Large {
  /** As the user knows it. */
  name: string;
  source?: string;
  /** What a file in it is called, from its path in the copy. */
  nameOf: (path: string) => string;
  /** Where its files are now: at the user and in the copy. */
  places: Place[];
}

const BEGIN = '\n{"listed":';
const FIRST = '# Puffin: this was here before the agent began, so it is not its work.';
const LAST = '# Puffin: until here.';
const AT_ONCE = 200;
/** More is faster, but then what else reads the disk meanwhile has to wait. */
const FOLDERS_AT_ONCE = 3;
/** Of a larger file only its number, size and time count, in bytes. */
const MOST_READ = 1024 * 1024;
/**
 * `files` it knows each one of: those inside folders that the user chose to copy, and all together those that it reads.
 * `time` is how long it looks in larger ones, in milliseconds. `chats` that do not work have those in their copies remembered.
 */
export const LIMITS = { files: 1000, time: 3000, chats: 8 };
/** Smaller ones are the same by chance, in bytes. */
const LEAST_ALIKE = 16;

/** For the message of the commit in which Puffin keeps how the copy began. */
export const withListed = (message: string, listed: Listed[]) => `${message}\n${BEGIN}${JSON.stringify(listed)}}`;
/** Null for a chat of an earlier version of Puffin. */
export async function listedIn(repository: string, commit: string): Promise<Listed[] | null> {
  const text = await commitText(repository, commit);
  const at = text.indexOf(BEGIN);
  return at < 0 ? null : (JSON.parse(text.slice(at + 1).split('\n', 1)[0]!) as { listed: Listed[] }).listed;
}

const isFolder = ({ path }: Pick<Listed, 'path'>) => path.endsWith('/');
const plain = (path: string) => path.replace(/\/$/, '');

async function eachOf<T, R>(all: T[], work: (one: T) => Promise<R>): Promise<R[]> {
  const found: R[] = [];
  for (let at = 0; at < all.length; at += AT_ONCE) found.push(...(await Promise.all(all.slice(at, at + AT_ONCE).map(work))));
  return found;
}

const at = (top: string, path: string) => lstat(join(top, plain(path))).catch(() => null);

const bytesAt = async (path: string, on: Stats) => (on.isFile() && on.size <= MOST_READ ? readFile(path).catch(() => null) : null);
/** As git does it for a file without filters. A repository has names of one length. */
const oidOf = (bytes: Buffer, format: string) => createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const formatOf = (oid: string) => (oid.length === 40 ? 'sha1' : 'sha256');
async function oidAt(top: string, path: string, on: Stats, format: string): Promise<string | undefined> {
  const bytes = await bytesAt(join(top, path), on);
  return bytes ? oidOf(bytes, format) : undefined;
}

/** Finds what is listed at or around a path. */
export function finder(listed: Listed[]) {
  const all = new Map(listed.map((one) => [inOneCase(one.path), one]));
  return (path: string): Listed | undefined => {
    const name = inOneCase(path);
    for (let end = name.indexOf('/'); end >= 0; end = name.indexOf('/', end + 1)) {
      const folder = all.get(name.slice(0, end + 1));
      if (folder) return folder;
    }
    return all.get(name);
  };
}

/** What git ignores, each folder that it ignores as a whole in one line, and the files that it would add. */
async function seenIn(top: string): Promise<{ ignored: string[]; others: string[] }> {
  const args = ['status', '--porcelain=v1', '-z', '--no-renames', '--ignore-submodules=all', '--untracked-files=all', '--ignored=matching'];
  const lines = (await withOwnSettings(top, { filters: false, isReadOnly: true }, (run) => run(args, undefined, { isWhole: true }))).split('\0');
  const which = (mark: string) => lines.flatMap((line) => (line.startsWith(mark) ? [line.slice(mark.length)] : []));
  return { ignored: which('!! '), others: which('?? ') };
}

/** The files in a folder. Null when there are more than `most`, when a part of it is a repository, or when it cannot be read. */
async function filesIn(top: string, folder: string, most: number): Promise<string[] | null> {
  const found: string[] = [];
  const open = [folder];
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    const all = await readdir(join(top, at), { withFileTypes: true }).catch(() => null);
    if (!all) return null;
    for (const one of all) {
      if (one.name === '.git') return null;
      if (one.isDirectory()) open.push(`${at}${one.name}/`);
      else if (found.push(`${at}${one.name}`) > most) return null;
    }
  }
  return found.sort();
}

/**
 * The list for a copy as it is now, in which nothing works. What `known` has stays in it. With `isNew` the copy was
 * just made or set up again, so all of it is as it was before the agent; otherwise that only holds for what is new.
 * `copies` are the paths that Puffin copied from the folder of the user, also those that git does not ignore.
 * Of a folder with such files in it, each one is on the list, unless there are too many.
 */
export async function listNow(top: string, known: Listed[], { copies, of, isNew }: { copies: string[]; of: Listed['of']; isNew: boolean }): Promise<Listed[]> {
  const [{ ignored, others }, format] = await Promise.all([seenIn(top), git(top, ['rev-parse', '--show-object-format'])]);
  const isCopied = (path: string) => copies.some((one) => inOneCase(plain(path)) === inOneCase(one) || inOneCase(path).startsWith(`${inOneCase(one)}/`));
  const list = new Map(known.map((one) => [inOneCase(one.path), one]));
  const has = finder(known);
  const isKnown = new Set(known);
  const add = (path: string, isOfUser = isCopied(path)) => void (has(path) || list.set(inOneCase(path), { path, of: of !== 'unsure' && isOfUser ? 'copied' : of }));
  // What the agent made there since is not copied.
  const found = await Promise.all([...ignored, ...(isNew ? others.filter(isCopied) : [])].map(async (path) => {
    const hasCopied = path.endsWith('/') && of !== 'unsure' && (isCopied(path) || copies.some((one) => inOneCase(one).startsWith(inOneCase(path))));
    return { path, hasCopied, inside: hasCopied && !has(path) ? await filesIn(top, path, LIMITS.files) : null };
  }));
  let room = LIMITS.files;
  // The smallest first, so that a large folder does not take the room of the others.
  for (const { path, hasCopied, inside } of found.sort((a, b) => (a.inside?.length ?? 0) - (b.inside?.length ?? 0))) {
    if (inside && inside.length <= room) {
      room -= inside.length;
      for (const one of inside) add(one, isNew && isCopied(one));
    } else if (isNew || !known.some((one) => inOneCase(one.path).startsWith(inOneCase(path)))) add(path, isNew && (hasCopied || isCopied(path)));
  }
  const isIn = finder([...list.values()].filter(isFolder));
  const all = [...list.values()].filter((one) => [undefined, one].includes(isIn(one.path)));
  const read = new Set([...all.filter((one) => one.of === 'copied'), ...all.filter((one) => one.of !== 'copied')].filter((one) => !isFolder(one)).slice(0, LIMITS.files));
  return eachOf(all, async (one) => {
    if (isKnown.has(one) && !isNew) return one;
    const on = await at(top, one.path);
    if (!on) return one;
    const { path, of, said, saidIn, source } = one;
    const same = { path, of, number: disk.idOf(on), ...(said !== undefined && { said }), ...(saidIn !== undefined && { saidIn }), ...(source !== undefined && { source }) };
    if (isFolder(one)) return { ...same, ...(of === 'copied' && { time: Date.now() }) };
    const bytes = read.has(one) ? await bytesAt(join(top, path), on) : null;
    const text = bytes?.includes('\r\n') ? Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : null;
    return { ...same, size: on.size, time: on.mtimeMs, ...(bytes && { oid: oidOf(bytes, format) }), ...(text && { text: oidOf(text, format) }) };
  });
}

/**
 * For a chat of an earlier version of Puffin: which of these paths, which it did not have when it began, the rules
 * of git ignored then. Nobody can tell any more who made or changed them.
 */
export async function ignoredThen(repository: string, commit: string, exclude: string, paths: string[]): Promise<Listed[]> {
  if (!paths.length) return [];
  const rules = [...(await entriesOf(repository, commit))].filter(([path, { mode }]) => /(^|\/)\.gitignore$/.test(path) && mode.startsWith('100'));
  const place = await mkdtemp(join(tmpdir(), 'puffin-rules-'));
  try {
    await git(place, ['init', '--quiet', '--template=', place]);
    await mkdir(join(place, '.git/info'), { recursive: true });
    await writeFile(join(place, '.git/info/exclude'), withoutBlock(await textOf(exclude)));
    const folders = new Set<string>();
    for (const path of paths) for (let up = dirname(path); up !== '.' && !folders.has(up); up = dirname(up)) folders.add(up);
    // Git looks whether a name is a folder.
    for (const folder of [...folders, ...rules.map(([path]) => dirname(path))]) await mkdir(join(place, folder), { recursive: true });
    for (const [path, { oid }] of rules) await writeFile(join(place, path), await git(repository, ['cat-file', 'blob', oid], { isWhole: true }));
    const asked = [...folders].map((path) => `${path}/`).concat(paths).sort((a, b) => a.length - b.length);
    const ignored = new Set(((await git(place, ['check-ignore', '--no-index', '-z', '--stdin'], { input: asked.map((path) => `${plain(path)}\0`).join(''), isWhole: true }).catch(nullIfNone)) ?? '').split('\0'));
    const found: Listed[] = [];
    for (const path of asked) if (ignored.has(plain(path)) && !finder(found)(path)) found.push({ path, of: 'unsure' });
    return found;
  } finally {
    await rm(place, { recursive: true, force: true });
  }
}

/** Not of a folder: nobody looks at everything in it. Of what is `unsure` nobody can tell. */
async function hasChanged(top: string, one: Listed): Promise<boolean> {
  if (isFolder(one) || one.of === 'unsure') return false;
  const on = await at(top, one.path);
  if (!on || (disk.idOf(on) === one.number && on.size === one.size && on.mtimeMs === one.time)) return false;
  return !one.oid || on.size !== one.size || (await oidAt(top, one.path, on, formatOf(one.oid))) !== one.oid;
}

const textOf = (path: string) => readFile(path, 'utf8').catch(() => '');
function withoutBlock(text: string): string {
  const [begin, end] = [text.indexOf(FIRST), text.lastIndexOf(LAST)];
  return begin < 0 ? text : text.slice(0, begin) + (end < begin ? '' : text.slice(end + LAST.length + 1));
}

/** Tells git in the copy to ignore what is listed, whatever the project says, except the files that the agent changed. An agent can have changed that list. */
export async function hideListed(top: string, listed: Listed[]) {
  const info = join(await git(top, ['rev-parse', '--absolute-git-dir']), 'info');
  const exclude = join(info, 'exclude');
  // It is in the hands of the agent, and a link could lead to any file of the user.
  if ((await lstat(info).catch(() => null))?.isDirectory() !== true) await rm(info, { recursive: true, force: true });
  const now = (await lstat(exclude).catch(() => null))?.isFile() ? await textOf(exclude) : '';
  const isOut = await eachOf(listed, (one) => hasChanged(top, one));
  // A name with a line end cannot be in that list. What it lets through is taken out later.
  const lines = listed.flatMap(({ path }, index) => (isOut[index] || /[\r\n]/.test(path) ? [] : [`/${path.replace(/[\\*?[]/g, '\\$&').replace(/ (?= *$)/g, '\\ ')}`]));
  const own = withoutBlock(now);
  const wanted = lines.length ? `${own}${own && !own.endsWith('\n') ? '\n' : ''}${[FIRST, ...lines, LAST].join('\n')}\n` : own;
  if (wanted === now) return;
  await mkdir(info, { recursive: true });
  const made = join(info, `puffin-${randomUUID()}`);
  await writeFile(made, wanted, { flag: 'wx' });
  await rename(made, exclude);
}

/** Which of what is listed the project itself does not ignore now. */
async function shownIn(top: string, listed: Listed[]): Promise<Listed[]> {
  const there = (await eachOf(listed, async (one) => ((await at(top, one.path)) ? [one] : []))).flat();
  if (!there.length) return [];
  const ignored = await withOwnSettings(top, { filters: false, isReadOnly: true }, async (run, index) => {
    const exclude = join(dirname(index), 'info/exclude');
    await writeFile(exclude, withoutBlock(await textOf(exclude)));
    return run(['check-ignore', '--no-index', '-z', '--stdin'], there.map(({ path }) => `${plain(path)}\0`).join(''), { isWhole: true }).catch(nullIfNone);
  }).catch((error: unknown) => {
    // Such as when the agent made a link of a folder around it. Then it is rather named.
    if (error instanceof GitError && !error.hasNoAnswer) return '';
    throw error;
  });
  const is = new Set((ignored ?? '').split('\0'));
  return there.filter(({ path }) => !is.has(plain(path)));
}

/** A file that the new one can be the same as. */
type Alike = Pick<Changed, 'like' | 'source'>;

interface Pass {
  /** Where the place really is. */
  real: string;
  files: { path: string; size: number; number: number }[];
  /** False when a part of it could not be read. That is not tried again. */
  isReadable: boolean;
  /** Folders in it for which there was no time. */
  rest: string[];
  /** The agent worked before this began or before it was whole, so it can have moved something out unseen. */
  isLate: boolean;
}
/** What is in the places of large folders. Null when there is nothing to look at. */
export type Walked = Map<string, Promise<Pass | null>>;
const keyOf = ({ at, copiedAt }: Place) => `${at} ${copiedAt}`;
const placesOf = (large: Large[]) => large.flatMap(({ places }) => places);

/**
 * Goes through the folders in copies before the agent works, so that a file that it moves out of them is known.
 * `known` is from an earlier turn, and it goes on where that had no more time. `workedAt` is when the agent last worked.
 */
export async function walkCopies(large: Large[], known: Walked = new Map(), workedAt = 0): Promise<Walked> {
  const walked: Walked = new Map();
  for (const place of placesOf(large)) {
    if (!place.isCopy) continue;
    const before = await known.get(keyOf(place));
    const isDone = before && !before.rest.length;
    walked.set(keyOf(place), isDone ? Promise.resolve(before) : walk(place, Date.now() + LIMITS.time, before).then((has) => has && { ...has, isLate: workedAt > place.copiedAt }));
  }
  await Promise.all(walked.values());
  return walked;
}

/** Begins with the folders of the user, for one look: they can change at any time. */
export function walkTheirs(large: Large[], copies: Walked = new Map()): Walked {
  const walked = new Map(copies);
  for (const place of placesOf(large)) if (!place.isCopy) walked.set(keyOf(place), walk(place, Date.now() + LIMITS.time));
  return walked;
}

const realOf = (path: string) => realpath(path).catch(() => null);

/** Null when it is not there, or a link leads out of `root`: that is not copied either. */
async function walk({ at, root, isCopy, copiedAt }: Place, end: number, before: Pass | null = null): Promise<Pass | null> {
  const [top, real] = await Promise.all([root, at].map(realOf));
  if (!top || !real || !isInside(top, real)) return null;
  const files = [...(before?.files ?? [])];
  let isReadable = before?.isReadable ?? true;
  const missed = () => void (isReadable = false);
  const read = async (path: string): Promise<Pass['files']> => {
    const on = await lstat(join(real, path)).catch(missed);
    // What changed in the copy since is of the agent.
    return on?.isFile() && !(isCopy && on.ctimeMs > copiedAt) ? [{ path, size: on.size, number: disk.idOf(on) }] : [];
  };
  const open = [...(before?.rest ?? [''])];
  const rest: string[] = [];
  if ((await lstat(real).catch(missed))?.isFile()) files.push(...(await read('')));
  else while (open.length) await Promise.all(open.splice(-FOLDERS_AT_ONCE).map(async (folder) => {
    if (Date.now() >= end) return void rest.push(folder);
    const all = (await readdir(join(real, folder), { withFileTypes: true }).catch(missed)) ?? [];
    for (const one of all) if (one.isDirectory()) open.push(join(folder, one.name));
    for (const one of await eachOf(all.filter((one) => one.isFile()), ({ name }) => read(join(folder, name)))) files.push(...one);
  }));
  return { real, files, isReadable, rest, isLate: false };
}

/** The files of these sizes in large folders, by content, as far as there is time. `partly` are the folders of which it did not see everything. */
async function lookInside(large: Large[], sizes: Set<number>, format: string, walked: Walked): Promise<{ found: Map<string, Alike>; seen: Set<number>; partly: Large[] }> {
  const end = Date.now() + LIMITS.time;
  const [found, seen] = [new Map<string, Alike & { like: string }>(), new Set<number>()];
  const isWhole = await Promise.all(large.map(async ({ places, nameOf, source }) => {
    const all = await Promise.all(places.map(async (place) => {
      const key = keyOf(place);
      if (!walked.has(key)) walked.set(key, walk(place, end));
      const has = await walked.get(key)!;
      // The agent can have put a link in its place since.
      if (!has || (await realOf(place.at)) !== has.real) return null;
      let sawAll = has.isReadable && !has.rest.length;
      await eachOf(has.files.filter(({ size }) => sizes.has(size)), async ({ path }) => {
        if (Date.now() >= end) return void (sawAll = false);
        const at = join(has.real, path);
        const on = (await realOf(at)) === at ? await lstat(at).catch(() => null) : null;
        if (!on || !sizes.has(on.size) || (place.isCopy && on.ctimeMs > place.copiedAt)) return; // It is no longer there.
        // One that is only in a cloud has nothing on the disk, and reading it would download it.
        const bytes = on.size > 0 && on.blocks === 0 ? null : await bytesAt(at, on);
        if (!bytes) return void (sawAll = false);
        const [oid, like] = [oidOf(bytes, format), nameOf(join(place.path, path))];
        seen.add(bytes.length);
        const known = found.get(oid);
        if (!known || like < known.like) found.set(oid, { like, ...(source !== undefined && { source }) });
      });
      return sawAll;
    }));
    // The user can have removed theirs, and the agent can have moved the one in the copy. Not both.
    return !all.includes(false) && all.includes(true);
  }));
  return { found, seen, partly: large.filter((_, index) => !isWhole[index]) };
}

async function sizesOf(repository: string, oids: string[]): Promise<Map<string, number>> {
  const lines = await git(repository, ['cat-file', '--batch-check=%(objectname) %(objectsize)'], { input: oids.map((oid) => `${oid}\n`).join(''), isWhole: true });
  return new Map(lines.split('\n').filter(Boolean).map((line) => line.split(' ') as [string, string]).map(([oid, size]) => [oid, Number(size)]));
}

/** By the number of a file in a copy: the contents that git knew it with. */
export type Numbers = Map<FileId, Set<string>>;

/**
 * A file that is changed in place keeps its number, and git only gives that to other content after `git add`. So this
 * is read before the agent works, and once more for what git itself put there since. Empty when git does not say it: then nothing is sure.
 */
export async function numbersIn(top: string, before: Numbers = new Map()): Promise<Numbers> {
  const parts = (await git(top, ['ls-files', '--stage', '--debug', '-z'], { isWhole: true }).catch(orElse(''))).split('\0');
  const numbers: Numbers = new Map([...before].map(([number, oids]) => [number, new Set(oids)]));
  // After each name come five lines about that file, and then the next one.
  for (const [index, part] of parts.slice(0, -1).entries()) {
    const oid = (index ? part.split('\n').slice(5).join('\n') : part).split(' ')[1];
    const number = Number(/\bino: (\d+)$/.exec(parts[index + 1]!.split('\n')[2] ?? '')?.[1] ?? 0);
    if (oid && number) numbers.set(number, (numbers.get(number) ?? new Set()).add(oid));
  }
  return numbers;
}

export interface WithoutListed {
  tree: string;
  /** Not in it. Git would have added them, or the agent did. */
  left: Left[];
  /** In it, because the agent changed, moved or copied them. */
  changed: Changed[];
  /** Files in it that can come from a folder of which Puffin did not see everything. `old` are those that are older than the work of the agent. */
  unsure: { files: string[]; folders: string[]; old: string[] };
}

/**
 * The tree without what was there before the agent began. What is in `base` is a file of the project. When the copy is
 * gone, `top` is null. `known` are the ones that the agent had changed or moved, by the result before this, and `shown` is that result.
 */
export async function withoutListed(repository: string, top: string | null, { tree, base, known, shown }: { tree: string; base: string; known: string[]; shown?: string }, listed: Listed[], { elsewhere = [], large = [], walked = new Map(), numbers: atStart }: { elsewhere?: Elsewhere[]; large?: Large[]; walked?: Walked; /** From before the agent worked. */ numbers?: Numbers } = {}): Promise<WithoutListed> {
  if (!listed.length && !elsewhere.length) return { tree, left: [], changed: [], unsure: { files: [], folders: [], old: [] } };
  const [now, first] = await Promise.all([entriesOf(repository, tree), entriesOf(repository, base)]);
  const find = finder(listed);
  const numbers = new Map([...elsewhere, ...listed].flatMap((one): [number, Listed][] => (one.number === undefined ? [] : [[one.number, one]])));
  const wasKnown = new Set(known);
  // What the project itself has is no secret.
  const isInFirst = new Set([...first.values()].map(({ oid }) => oid));
  const sizes = new Set<number>();
  const sourceOf = ({ source }: Listed) => source !== undefined && { source };
  const copied = new Map<string, Alike>();
  const all: (Listed | Elsewhere)[] = [...elsewhere, ...listed];
  for (const one of all) {
    if (one.of !== 'copied' || !one.oid || (one.size ?? 0) < LEAST_ALIKE || isInFirst.has(one.oid)) continue;
    sizes.add(one.size!);
    for (const oid of [one.oid, one.text]) if (oid) copied.set(oid, { like: 'name' in one ? `${one.name} in ${one.source}` : one.path, ...sourceOf(one) });
  }
  const folders = new Map<string, Promise<Listed | undefined>>();
  const folderAt = (path: string) => {
    const found = folders.get(path) ?? at(top!, path).then((on) => (on ? [numbers.get(disk.idOf(on))].find((one) => one && isFolder(one)) : undefined));
    folders.set(path, found);
    return found;
  };
  // In a large folder each file has a number too, as long as Puffin remembers them.
  const inLarge = new Map<number, { source?: string }>();
  /** Large folders out of which the agent can have moved something before Puffin knew the numbers, by when the agent began. */
  const late = new Map<Large, number>();
  for (const one of top ? large : []) {
    for (const place of one.places) {
      if (!place.isCopy) continue;
      const pass = await walked.get(keyOf(place));
      if (!pass || pass.isLate || pass.rest.length || !pass.isReadable) late.set(one, place.copiedAt);
      for (const { number } of pass?.files ?? []) inLarge.set(number, one.source === undefined ? {} : { source: one.source });
    }
  }
  const back = new Map<string, Entry | undefined>();
  const [left, changed] = [new Map<string, Left>(), new Map<string, Changed>()];
  const leave = (path: string, name: string, one: Listed) => {
    back.set(path, undefined);
    // One from another copy is not on this list yet.
    left.set(name, { path: name, of: one.of, ...('name' in one ? { from: name, number: one.number } : { from: one.path }), ...sourceOf(one) });
  };
  const isMovedTo = (path: string, on: Stats | null) => {
    const old = on && numbers.get(disk.idOf(on));
    if (old && !isFolder(old) && old.of !== 'unsure') return changed.set(path, { path, of: old.of, ...sourceOf(old) });
    const from = on && inLarge.get(disk.idOf(on));
    return from && changed.set(path, { path, of: 'copied', isMoved: true, ...from });
  };
  // In a copy that was made again it has another number, and after a restart Puffin does not know those in large folders.
  const wasMoved = (path: string) => void (wasKnown.has(path) && changed.set(path, { path, of: 'before' }));
  await eachOf([...now.keys()].filter((path) => !first.has(path)), async (path) => {
    const one = find(path);
    if (one?.like) {
      // With other content it is what somebody made of it since.
      if (now.get(path)!.oid === one.like.oid) changed.set(path, { path, of: one.of, like: one.like.path, ...sourceOf(one) });
    } else if (one) {
      if (!isFolder(one) && (top ? await hasChanged(top, one) : wasKnown.has(path))) changed.set(path, { path, of: one.of, ...sourceOf(one) });
      else leave(path, one.path, one);
    }
    if (one) return;
    if (!top) return wasMoved(path);
    // Under another name.
    for (let up = dirname(path); up !== '.'; up = dirname(up)) {
      const folder = await folderAt(up);
      if (folder) return leave(path, `${up}/`, folder);
    }
    const on = await at(top, path);
    const old = on && numbers.get(disk.idOf(on));
    if (old && !isFolder(old) && old.of === 'unsure') leave(path, path, old);
    else if (!isMovedTo(path, on)) wasMoved(path);
  });
  // Over a file of the project.
  await eachOf([...now].filter(([path, { oid, mode }]) => mode.startsWith('100') && first.has(path) && first.get(path)!.oid !== oid && !find(path)), async ([path]) => {
    if (!top || !isMovedTo(path, await at(top, path))) wasMoved(path);
  });
  // Under a new name, or in a file of the project. Git can have it with other ends of lines than the disk.
  const canBeNew = (one: Changed | undefined) => !one || one.of === 'before' || one.isMoved;
  const fresh = !copied.size && !large.length ? [] : [...now].filter(([path, { oid, mode }]) => mode.startsWith('100') && !isInFirst.has(oid) && !back.has(path) && canBeNew(changed.get(path)));
  const inGit = !top && large.length && fresh.length ? await sizesOf(repository, fresh.map(([, { oid }]) => oid)) : null;
  const asked = await eachOf(fresh, async ([path, { oid }]) => {
    const on = top && (await at(top, path));
    return { path, oid, on, size: on ? on.size : (inGit?.get(oid) ?? 0) };
  });
  const canBeAlike = ({ size }: { size: number }) => size >= LEAST_ALIKE && size <= MOST_READ;
  const wanted = new Set(asked.filter(canBeAlike).map(({ size }) => size));
  const { found, seen, partly } = wanted.size && large.length ? await lookInside(large, wanted, formatOf(tree), walked) : { found: new Map<string, Alike>(), seen: [], partly: [] as Large[] };
  for (const size of seen) sizes.add(size);
  const unlike = await eachOf(asked, async (one) => {
    const { path, oid, on, size } = one;
    const onDisk = on && sizes.has(size) ? await oidAt(top!, path, on, formatOf(oid)) : undefined;
    const like = [oid, onDisk].flatMap((each) => (each ? [copied.get(each) ?? found.get(each)] : [])).find((each) => each);
    const was = changed.get(path);
    if (like) changed.set(path, { path, of: 'copied', ...like, ...(was && { isMoved: true }) });
    return !like && !was?.isMoved && canBeAlike(one) ? [path] : [];
  });
  // A file keeps its time of birth when it is moved, and also when it is changed.
  const older = asked.filter(({ path, on }) => on && !changed.has(path) && [...late.values()].some((began) => disk.madeAt(on) <= began));
  const before = older.length && shown !== undefined ? [...(await entriesOf(repository, shown))] : [];
  const named = new Set(before.flatMap(([path, { oid }]) => (wasKnown.has(path) ? [oid] : [])));
  // What the project had, or a card had without naming it, is not from such a folder.
  const isOwn = new Set([...isInFirst, ...before.flatMap(([, { oid }]) => (named.has(oid) ? [] : [oid]))]);
  const own: Numbers = older.length ? await numbersIn(top!, atStart) : new Map<number, Set<string>>();
  const wasOwn = (id: FileId) => [...(own.get(disk.idInGit(id)) ?? [])].some((oid) => isOwn.has(oid));
  const old = older.flatMap(({ path, oid, on }) => (isOwn.has(oid) || (on && wasOwn(disk.idOf(on))) ? [] : [path]));
  const files = [...new Set([...(partly.length ? unlike.flat() : []), ...old])].sort();
  const unseen = large.filter((one) => partly.includes(one) || (old.length > 0 && late.has(one)));
  if (top) {
    const waiting = listed.filter((one) => !one.like && !first.has(plain(one.path)) && !changed.has(one.path));
    for (const one of await shownIn(top, waiting)) left.set(one.path, { path: one.path, of: one.of, from: one.path, ...sourceOf(one) });
  }
  const inOrder = <T extends { path: string }>(all: T[]) => all.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { tree: back.size ? await withEntries(repository, tree, back) : tree, left: inOrder([...left.values()]), changed: inOrder([...changed.values()]), unsure: { files, folders: files.length ? unseen.map(({ name }) => name) : [], old } };
}

/** What the card says about it. `nameOf` makes a path as the user knows it, and `some` a list of names. */
export function notesOnListed({ left, changed, unsure }: { left: Pick<Listed, 'path' | 'of' | 'source'>[]; changed: Changed[]; unsure?: WithoutListed['unsure'] }, nameOf: (path: string) => string, some: (names: string[]) => string): string[] {
  const named = (all: Pick<Listed, 'path' | 'source'>[]) => some(all.map(({ path, source }) => `${nameOf(path)}${source === undefined ? '' : ` (from ${source})`}`));
  const all = (ones: Pick<Listed, 'path' | 'of' | 'source'>[], of: Listed['of'], say: (them: string, were: string) => string) => {
    const paths = ones.filter((one) => one.of === of);
    return paths.length ? [`${paths.length === 1 ? say('it', 'was') : say('them', 'were')}: ${named(paths)}.`] : [];
  };
  // What it is like says where that is.
  const alike = changed.flatMap(({ path, like, source }) => (like ? [{ path, like: source === undefined ? nameOf(like) : like }] : []));
  const likes = [...new Set(alike.map(({ like }) => like))];
  const folders = left.filter(isFolder);
  return [
    ...all(left, 'setup', (them) => `Left out, because the setup made ${them}`),
    ...all(left, 'copied', (them) => `Left out, because Puffin copied ${them} from your folder`),
    ...all(left, 'before', (them, were) => `Left out, because the agent did not make ${them}: ${them === 'it' ? 'it' : 'they'} ${were} in the copy before it began`),
    ...all(left, 'unsure', (them) => `Left out, because git ignored ${them} when this chat began and Puffin cannot tell who made or changed ${them}`),
    ...(folders.length ? [`What the agent made in ${folders.length === 1 ? 'this folder' : 'these folders'} stays in its copy: ${named(folders)}.`] : []),
    ...(likes.length === 1 ? [`The same as ${likes[0]}, which Puffin copied from your folder, so look whether others may see it: ${named(alike)}.`] : []),
    ...(likes.length > 1 ? [`The same as files that Puffin copied from your folder, so look whether others may see them: ${named(alike)}. Those are ${some(likes)}.`] : []),
    ...(unsure?.folders.length ? [`Puffin could not compare this work with everything in ${some(unsure.folders)}, which it copied from your folder, so look whether something in it comes from there.`] : []),
    ...all(changed.filter(({ like }) => !like), 'copied', () => 'With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it'),
    ...all(changed, 'setup', (them) => `With what the setup made, because the agent changed or moved ${them}`),
    ...all(changed, 'before', (them, were) => `With what the agent did not make itself but changed or moved: ${them === 'it' ? 'it' : 'they'} ${were} in the copy before it began`),
  ];
}
