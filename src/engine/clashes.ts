import { lstatSync } from 'node:fs';
import { lutimes } from 'node:fs/promises';
import { join } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { sidesOf, type Merged } from './commits.ts';
import { entriesOf, filesWith, git, isBinaryText, isLargeFile, withEntries, type Entry } from './git.ts';
import { ifMissing, isWithin } from './kept.ts';

// Which files still clash after newer commits came into a copy, until someone dealt with each of them.
//
// What the merge reported counts, and not whether a file looks like it. Every commit in which Puffin keeps
// how a copy is, names those that were open then. So a rewind, an undo, or a copy that is made again has them too.

export interface Clash {
  path: string;
  /** What the merge left there. */
  left: Entry;
  /** The lines with conflict markers in it, and how often each may be there because the sides had it. Empty when git could not put any. */
  markers: [line: string, most: number][];
}

type Entries = Map<string, Entry>;

const MARKER = /^(<{7,}|\|{7,}|={7,}|>{7,})( .*)?$/;
/** The time of a file that nobody saved since the merge. Whoever says that it is right as it is, saves it again. */
const UNTOUCHED = new Date('2001-01-01T00:00:00Z');

const same = (one?: Entry, other?: Entry) => one?.oid === other?.oid && one?.mode === other?.mode;
const textOf = (repository: string, entry?: Entry) => (entry && entry.mode !== '160000' ? git(repository, ['cat-file', 'blob', entry.oid], { isWhole: true }) : Promise.resolve(''));

function countMarkers(text: string) {
  const found = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) if (MARKER.test(line)) found.set(line, (found.get(line) ?? 0) + 1);
  return found;
}

/** Those in `text` that none of the sides brought along. */
function newMarkers(text: string, sides: string[]): Clash['markers'] {
  const known = sides.map(countMarkers);
  return [...countMarkers(text)].flatMap(([line, count]): Clash['markers'] => {
    const most = known.reduce((sum, one) => sum + (one.get(line) ?? 0), 0);
    return count > most ? [[line, most]] : [];
  });
}

/** Where a clash is now: a file can have moved, by the agent or by newer commits. */
async function placesOf(repository: string, tree: string, entries: Entries, { path, left, markers }: Clash): Promise<string[]> {
  if (entries.has(path)) return [path];
  const [own] = markers.find(([line]) => /^[<>]+ /.test(line)) ?? [];
  if (own) return filesWith(repository, tree, ['-F', '-e', own]);
  return markers.length ? [] : [...entries].flatMap(([name, entry]) => (same(entry, left) ? [name] : []));
}

/** What has to be solved after a merge, with the tree for the copy. `before` was open in it already. */
export async function clashesOf(repository: string, { tree, sides }: Merged, before: Clash[] = []): Promise<{ tree: string; clashes: Clash[] }> {
  if (!sides.size && !before.length) return { tree, clashes: [] };
  const entries = await entriesOf(repository, tree);
  const clashes = new Map<string, Clash>();
  const others: Entries = new Map();
  for (const [path, { ours, theirs }] of sides) {
    if (ours?.mode === '160000' || theirs?.mode === '160000') continue; // Accept leaves submodules out.
    const texts = await Promise.all([textOf(repository, ours), textOf(repository, theirs)]);
    // Git gives a file another name when a folder has its place.
    for (const name of entries.has(path) ? [path] : [...entries.keys()].filter((one) => one.startsWith(`${path}~`))) {
      const side = ours ?? theirs;
      // With markers in it, git would not find the large file.
      if (side && texts.some(isLargeFile)) others.set(name, side);
      const left = others.get(name) ?? entries.get(name)!;
      clashes.set(name, { path: name, left, markers: others.has(name) ? [] : newMarkers(await textOf(repository, left), texts) });
    }
  }
  for (const clash of before) {
    for (const path of await placesOf(repository, tree, entries, clash)) {
      const added = clashes.get(path)?.markers.filter(([line]) => !clash.markers.some(([known]) => known === line)) ?? [];
      clashes.set(path, { path, left: others.get(path) ?? entries.get(path)!, markers: others.has(path) ? [] : [...clash.markers, ...added] });
    }
  }
  return { tree: others.size ? await withEntries(repository, tree, others) : tree, clashes: [...clashes.values()] };
}

/** Those that nobody dealt with yet in `tree`. `top` is the copy with these files, or null when it is not there now. */
export async function stillOpen(repository: string, tree: string, clashes: Clash[], top: string | null): Promise<Clash[]> {
  if (!clashes.length) return [];
  const entries = await entriesOf(repository, tree);
  const open = new Map<string, Clash>();
  for (const clash of clashes) {
    for (const path of await placesOf(repository, tree, entries, clash)) {
      const now = entries.get(path)!;
      const isAsLeft = same(now, clash.left) || (now.mode === '120000' && clash.left.mode === '120000'); // Puffin can lead a link to the copy.
      const counts = clash.markers.length ? countMarkers(await textOf(repository, now)) : null;
      if (counts ? clash.markers.some(([line, most]) => (counts.get(line) ?? 0) > most) : isAsLeft && (top === null || isUntouched(top, path))) open.set(path, { ...clash, path });
    }
  }
  return [...open.values()];
}

/** Of a merge that the agent began itself, in the copy, and did not finish. There git says what is solved. */
export async function unfinishedIn(top: string, tree: string): Promise<Clash[]> {
  const sides = sidesOf((await git(top, ['ls-files', '--unmerged', '-z'])).split('\0').filter(Boolean));
  if (!sides.size) return [];
  const { clashes } = await clashesOf(top, { tree, sides });
  const open = await Promise.all(clashes.map(async ({ path, left, markers }) => {
    if (markers.length) return true;
    const { ours, theirs } = sides.get(path) ?? {};
    const canHaveMarkers = ours && theirs && !(await Promise.all([ours, theirs].map((side) => textOf(top, side)))).some(isBinaryText);
    return !canHaveMarkers && (same(left, ours) || same(left, theirs));
  }));
  return clashes.filter((_, index) => open[index]);
}

function isUntouched(top: string, path: string): boolean {
  try {
    return isWithin(top, path) && lstatSync(join(top, path)).mtimeMs === UNTOUCHED.getTime();
  } catch (error) {
    ifMissing(error);
    return false;
  }
}

/** Call it when the files were just written. */
export async function markUntouched(top: string, clashes: Clash[]) {
  for (const { path, markers } of clashes) if (!markers.length && isWithin(top, path)) await lutimes(join(top, path), UNTOUCHED, UNTOUCHED).catch(ifMissing);
}

const BEGIN = '\n{"clashes":';
/** For the message of the commit in which Puffin keeps a copy. */
export const withClashes = (message: string, clashes: Clash[]) => (clashes.length ? `${message}\n\n${JSON.stringify({ clashes })}` : message);
export async function clashesIn(repository: string, commit: string): Promise<Clash[]> {
  const text = await git(repository, ['cat-file', 'commit', commit]);
  const at = text.indexOf(BEGIN);
  return at < 0 ? [] : (JSON.parse(text.slice(at)) as { clashes: Clash[] }).clashes;
}

export const namesOf = (paths: string[]) => `${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}`;
/** The same words on the card and at Accept. */
export const stillClashing = (paths: string[]) =>
  new ProblemError('conflict', `${paths.length === 1 ? 'One file still clashes' : `${paths.length} files still clash`} with the newer commits: ${namesOf(paths)}.`, 'Let the agent go on, or solve it yourself in the copy. A file without conflict markers counts as solved when you change it, delete it or save it again.');
