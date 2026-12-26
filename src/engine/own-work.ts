import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { crossing, entriesOf, git, inOneCase, isSameEntry, withEntries, withOwnSettings, type Entry } from './git.ts';

// Nobody looks at what a chat that Puffin runs by itself makes before it is sent. So only what its agent made
// goes into the result. What was in the copy before, such as what the setup built or a file that Puffin copied
// from the folder of the user, can be private, also when git does not ignore it (any more).

/** How a copy was just before the agent began. */
export interface Before {
  /** In milliseconds. */
  since: number;
  /** The tree with only what belongs in the result: of the commit where the work began, with what the agent did in earlier turns. */
  prior: string;
  /** What git ignored: files, and folders with everything in them, which end with a slash. As seen from the top. */
  ignored: string[];
  /** The numbers that the disk gave to files that are as in `prior`. A file that is moved keeps its number. */
  known: number[];
  /** What the user has to be asked about since an earlier turn. */
  asks: string[];
}

export interface OwnWork {
  tree: string;
  /** Left out: they are as they were before the agent began. */
  left: string[];
  /** In it, but they were there before and the agent changed them, or nobody can tell. */
  asks: string[];
}

const BEGIN = '\n{"before":';
const ASKS = '\n{"asks":';
const AT_ONCE = 200;

const lineIn = (text: string, begin: string): string | null => {
  const at = text.indexOf(begin);
  return at < 0 ? null : text.slice(at + 1).split('\n', 1)[0]!;
};
const textOf = (repository: string, commit: string) => git(repository, ['cat-file', 'commit', commit], { isWhole: true });

/** For the message of the commit in which Puffin keeps the copy at the start of a turn. */
export const withBefore = (message: string, before: Before) => `${message}\n${BEGIN}${JSON.stringify(before)}}`;
export async function beforeIn(repository: string, commit: string): Promise<Before | null> {
  const line = lineIn(await textOf(repository, commit), BEGIN);
  return line === null ? null : (JSON.parse(line) as { before: Before }).before;
}
/** For the message of the commit of a result. */
export const withAsks = (message: string, asks: string[]) => `${message}\n${ASKS}${JSON.stringify(asks)}}`;
/** Null when it was made by a version of Puffin that did not look. */
export async function asksIn(repository: string, commit: string): Promise<string[] | null> {
  const line = lineIn(await textOf(repository, commit), ASKS);
  return line === null ? null : (JSON.parse(line) as { asks: string[] }).asks;
}

/** Looks at a copy in which nothing works now. `tree` is what git sees of it. */
export async function lookBefore({ top, tree }: { top: string; tree: string }, prior: { repository: string; tree: string }, asks: string[]): Promise<Before> {
  const list = await withOwnSettings(top, { filters: false, isReadOnly: true }, (run) => run(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], undefined, { isWhole: true }));
  const [now, then] = await Promise.all([entriesOf(top, tree), entriesOf(prior.repository, prior.tree)]);
  const same = [...now].flatMap(([path, entry]) => (isSameEntry(entry, then.get(path)) ? [path] : []));
  const known: number[] = [];
  for (let at = 0; at < same.length; at += AT_ONCE) {
    known.push(...(await Promise.all(same.slice(at, at + AT_ONCE).map((path) => lstat(join(top, path)).then(({ ino }) => ino, () => 0)))).filter(Boolean));
  }
  return { since: Date.now(), prior: prior.tree, ignored: list.split('\0').filter(Boolean), known, asks };
}

/**
 * What the agent itself did. `begin` is the tree when it began and `tree` the one now, with how that was in `before`.
 * Without it, as after a crash of an earlier version, nobody can tell, and then the user is asked. `base` is where the
 * work began. When the copy is gone, `top` is null.
 */
export async function ownWork(repository: string, top: string | null, tree: string, begin: string | null, before: Before | null, base: string): Promise<OwnWork> {
  const prior = before?.prior ?? base;
  const [now, then, wanted, first] = await Promise.all([tree, begin ?? prior, prior, base].map((one) => entriesOf(repository, one))) as [Map<string, Entry>, Map<string, Entry>, Map<string, Entry>, Map<string, Entry>];
  const [ignored, folders] = [new Set<string>(), [] as string[]];
  for (const path of before?.ignored ?? []) {
    if (path.endsWith('/')) folders.push(inOneCase(path));
    else ignored.add(inOneCase(path));
  }
  const wasIgnored = (path: string) => ignored.has(inOneCase(path)) || folders.some((folder) => inOneCase(path).startsWith(folder));
  const known = new Set(before?.known);
  const back = new Map<string, Entry | undefined>();
  const asks = new Set<string>();

  const judge = async (path: string) => {
    const [is, was, should] = [now.get(path), then.get(path), wanted.get(path)];
    if (isSameEntry(is, was)) return void back.set(path, should);
    if (!is) return; // The agent took it away.
    if (was && !isSameEntry(was, should)) return void asks.add(path);
    const on = before && top !== null ? await lstat(join(top, path)).catch(() => null) : null;
    if (!before || !on) return void asks.add(path);
    // It can come from somewhere else in the copy.
    const isMoved = on.birthtimeMs < before.since && !known.has(on.ino);
    if (was ? !isMoved : !isMoved && !wasIgnored(path)) return;
    // The disk says when a file or its name last changed, and a program cannot choose that.
    if (!was && on.ctimeMs < before.since) back.set(path, should);
    else asks.add(path);
  };
  const paths = [...new Set([...now.keys(), ...wanted.keys()])].filter((path) => !isSameEntry(now.get(path), wanted.get(path)));
  for (let at = 0; at < paths.length; at += AT_ONCE) await Promise.all(paths.slice(at, at + AT_ONCE).map(judge));

  // What stays can be in the way: a file of the agent in a folder that was a file, or the other way round.
  const coming = [...back].flatMap(([path, entry]) => (entry && !now.has(path) ? [path] : []));
  for (const path of crossing(coming, [...now.keys()].filter((one) => !back.has(one) || back.get(one)))) {
    back.delete(path);
    asks.add(path);
  }
  const own = back.size ? await withEntries(repository, tree, back) : tree;
  for (const path of before?.asks ?? []) if (!back.has(path) && !isSameEntry(now.get(path), first.get(path))) asks.add(path);
  return { tree: own, left: [...back.keys()].sort(), asks: [...asks].sort() };
}
