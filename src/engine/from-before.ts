import { createHash, randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { entriesOf, git, GitError, inOneCase, nullIfNone, withEntries, withOwnSettings, type Entry } from './git.ts';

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
  time?: number;
  /** The name that git gives its content. The same written anew, as Puffin itself does in a copy, is no change. */
  oid?: string;
  /** Under which name the chat said that it is left out. */
  said?: string;
  /** The name of the repository of the chat from whose copy the agent moved it. */
  source?: string;
}

/** On the list of another repository of the chat, from where an agent can move and copy files too. */
export interface Elsewhere extends Listed {
  source: string;
  /** Its path as the user knows it. */
  name: string;
}

/** A file that was there before and that the agent changed or moved. With `like` it is a new one that is the same as that one. */
export type Changed = Pick<Listed, 'path' | 'of' | 'source'> & { like?: string };

/** What a result does not have, under its name now. `from` is its place on the list. */
export type Left = Pick<Listed, 'path' | 'of' | 'source'> & { from: string };

const BEGIN = '\n{"listed":';
const FIRST = '# Puffin: this was here before the agent began, so it is not its work.';
const LAST = '# Puffin: until here.';
const AT_ONCE = 200;
/** Of a larger file only its number, size and time count, in bytes. */
const MOST_READ = 1024 * 1024;
/** Files of which it knows each one: those inside folders that the user chose to copy, and all together those that it reads. */
export const LIMITS = { files: 1000 };
/** Smaller ones are the same by chance, in bytes. */
const LEAST_ALIKE = 16;

/** For the message of the commit in which Puffin keeps how the copy began. */
export const withListed = (message: string, listed: Listed[]) => `${message}\n${BEGIN}${JSON.stringify(listed)}}`;
/** Null for a chat of an earlier version of Puffin. */
export async function listedIn(repository: string, commit: string): Promise<Listed[] | null> {
  const text = await git(repository, ['cat-file', 'commit', commit], { isWhole: true });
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

/** As git does it for a file without filters. A repository has names of one length. */
async function oidAt(top: string, path: string, on: Stats, format: string): Promise<string | undefined> {
  if (!on.isFile() || on.size > MOST_READ) return undefined;
  const bytes = await readFile(join(top, path)).catch(() => null);
  return bytes ? createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest('hex') : undefined;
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

/** The files in a folder. Null when there are more than `most`, or when a part of it is a repository. */
async function filesIn(top: string, folder: string, most: number): Promise<string[] | null> {
  const found: string[] = [];
  const open = [folder];
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    for (const one of await readdir(join(top, at), { withFileTypes: true })) {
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
  let room = LIMITS.files;
  for (const path of [...ignored, ...others.filter(isCopied)]) {
    const hasCopied = path.endsWith('/') && of !== 'unsure' && (isCopied(path) || copies.some((one) => inOneCase(one).startsWith(inOneCase(path))));
    const inside = hasCopied && !has(path) ? await filesIn(top, path, room) : null;
    room -= inside?.length ?? 0;
    if (inside) for (const one of inside) add(one, isNew && isCopied(one));
    else add(path, hasCopied || isCopied(path));
  }
  const isIn = finder([...list.values()].filter(isFolder));
  const all = [...list.values()].filter((one) => [undefined, one].includes(isIn(one.path)));
  const read = new Set([...all.filter((one) => one.of === 'copied'), ...all.filter((one) => one.of !== 'copied')].filter((one) => !isFolder(one)).slice(0, LIMITS.files));
  return eachOf(all, async (one) => {
    if (isKnown.has(one) && !isNew) return one;
    const on = await at(top, one.path);
    if (!on) return one;
    if (isFolder(one)) return { path: one.path, of: one.of, number: on.ino, ...(one.said && { said: one.said }) };
    const oid = read.has(one) ? await oidAt(top, one.path, on, format) : undefined;
    return { path: one.path, of: one.of, number: on.ino, size: on.size, time: on.mtimeMs, ...(oid && { oid }), ...(one.said && { said: one.said }) };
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
  if (!on || (on.ino === one.number && on.size === one.size && on.mtimeMs === one.time)) return false;
  return !one.oid || on.size !== one.size || (await oidAt(top, one.path, on, one.oid.length === 40 ? 'sha1' : 'sha256')) !== one.oid;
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

export interface WithoutListed {
  tree: string;
  /** Not in it. Git would have added them, or the agent did. */
  left: Left[];
  /** In it, because the agent changed, moved or copied them. */
  changed: Changed[];
}

/**
 * The tree without what was there before the agent began. What is in `base` is a file of the project. When the copy is
 * gone, `top` is null. `known` are the ones that the agent had changed or moved, by the result before this.
 */
export async function withoutListed(repository: string, top: string | null, { tree, base, known }: { tree: string; base: string; known: string[] }, listed: Listed[], elsewhere: Elsewhere[] = []): Promise<WithoutListed> {
  if (!listed.length && !elsewhere.length) return { tree, left: [], changed: [] };
  const [now, first] = await Promise.all([entriesOf(repository, tree), entriesOf(repository, base)]);
  const find = finder(listed);
  const numbers = new Map([...elsewhere, ...listed].flatMap((one): [number, Listed][] => (one.number === undefined ? [] : [[one.number, one]])));
  const wasKnown = new Set(known);
  // What the project itself has is no secret.
  const isInFirst = new Set([...first.values()].map(({ oid }) => oid));
  const copied = new Map([...elsewhere, ...listed].flatMap((one): [string, Listed][] => (one.of === 'copied' && one.oid && (one.size ?? 0) >= LEAST_ALIKE && !isInFirst.has(one.oid) ? [[one.oid, one]] : [])));
  const likeOf = (one: Listed | Elsewhere) => ('name' in one ? `${one.name} in ${one.source}` : one.path);
  const sourceOf = ({ source }: Listed) => source !== undefined && { source };
  const folders = new Map<string, Promise<Listed | undefined>>();
  const folderAt = (path: string) => {
    const found = folders.get(path) ?? at(top!, path).then((on) => (on ? [numbers.get(on.ino)].find((one) => one && isFolder(one)) : undefined));
    folders.set(path, found);
    return found;
  };
  const back = new Map<string, Entry | undefined>();
  const [left, changed] = [new Map<string, Left>(), new Map<string, Changed>()];
  const leave = (path: string, name: string, one: Listed) => {
    back.set(path, undefined);
    left.set(name, { path: name, of: one.of, from: one.path, ...sourceOf(one) });
  };
  await eachOf([...now.keys()].filter((path) => !first.has(path)), async (path) => {
    const one = find(path);
    if (one) {
      if (!isFolder(one) && (top ? await hasChanged(top, one) : wasKnown.has(path))) changed.set(path, { path, of: one.of, ...sourceOf(one) });
      else leave(path, one.path, one);
      return;
    }
    // In a copy that was made again it has another number.
    const wasMoved = () => void (wasKnown.has(path) && changed.set(path, { path, of: 'before' }));
    if (!top) return wasMoved();
    // Under another name.
    for (let up = dirname(path); up !== '.'; up = dirname(up)) {
      const folder = await folderAt(up);
      if (folder) return leave(path, `${up}/`, folder);
    }
    const on = await at(top, path);
    const old = on && numbers.get(on.ino);
    if (!old || isFolder(old)) return wasMoved();
    if (old.of === 'unsure') leave(path, path, old);
    else changed.set(path, { path, of: old.of, ...sourceOf(old) });
  });
  // Under a new name, or in a file of the project.
  for (const [path, { oid }] of now) {
    const like = copied.get(oid);
    if (like && !back.has(path) && (changed.get(path)?.of ?? 'before') === 'before') changed.set(path, { path, of: 'copied', like: likeOf(like), ...sourceOf(like) });
  }
  if (top) {
    const waiting = listed.filter((one) => !first.has(plain(one.path)) && !changed.has(one.path));
    for (const one of await shownIn(top, waiting)) left.set(one.path, { path: one.path, of: one.of, from: one.path, ...sourceOf(one) });
  }
  const inOrder = <T extends { path: string }>(all: T[]) => all.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { tree: back.size ? await withEntries(repository, tree, back) : tree, left: inOrder([...left.values()]), changed: inOrder([...changed.values()]) };
}

/** What the card says about it. `nameOf` makes a path as the user knows it, and `some` a list of names. */
export function notesOnListed({ left, changed }: { left: Pick<Listed, 'path' | 'of' | 'source'>[]; changed: Changed[] }, nameOf: (path: string) => string, some: (names: string[]) => string): string[] {
  const named = (all: Pick<Listed, 'path' | 'source'>[]) => some(all.map(({ path, source }) => `${nameOf(path)}${source === undefined ? '' : ` (from ${source})`}`));
  const all = (ones: Pick<Listed, 'path' | 'of' | 'source'>[], of: Listed['of'], say: (them: string, were: string) => string) => {
    const paths = ones.filter((one) => one.of === of);
    return paths.length ? [`${paths.length === 1 ? say('it', 'was') : say('them', 'were')}: ${named(paths)}.`] : [];
  };
  // What it is like says where that is.
  const alike = changed.flatMap(({ path, like, source }) => (like ? [{ path, like: source === undefined ? nameOf(like) : like }] : []));
  const likes = [...new Set(alike.map(({ like }) => like))];
  const folders = left.filter(isFolder);
  const large = left.filter((one) => isFolder(one) && one.of === 'copied');
  return [
    ...all(left, 'setup', (them) => `Left out, because the setup made ${them}`),
    ...all(left, 'copied', (them) => `Left out, because Puffin copied ${them} from your folder`),
    ...all(left, 'before', (them, were) => `Left out, because the agent did not make ${them}: ${them === 'it' ? 'it' : 'they'} ${were} in the copy before it began`),
    ...all(left, 'unsure', (them) => `Left out, because git ignored ${them} when this chat began and Puffin cannot tell who made or changed ${them}`),
    ...(folders.length ? [`What the agent made in ${folders.length === 1 ? 'this folder' : 'these folders'} stays in its copy: ${named(folders)}.`] : []),
    ...(large.length ? [`Puffin did not look inside ${large.length === 1 ? 'this folder' : 'these folders'}, because there is too much in ${large.length === 1 ? 'it' : 'them'}, so it does not know whether the agent took something from there: ${named(large)}.`] : []),
    ...(likes.length === 1 ? [`The same as ${likes[0]}, which Puffin copied from your folder, so look whether others may see it: ${named(alike)}.`] : []),
    ...(likes.length > 1 ? [`The same as files that Puffin copied from your folder, so look whether others may see them: ${named(alike)}. Those are ${some(likes)}.`] : []),
    ...all(changed.filter(({ like }) => !like), 'copied', () => 'With what Puffin copied from your folder, because the agent changed or moved it, so look whether others may see it'),
    ...all(changed, 'setup', (them) => `With what the setup made, because the agent changed or moved ${them}`),
    ...all(changed, 'before', (them, were) => `With what the agent did not make itself but changed or moved: ${them === 'it' ? 'it' : 'they'} ${were} in the copy before it began`),
  ];
}
