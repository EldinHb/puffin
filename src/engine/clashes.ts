import { basename, isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ProblemError } from '../protocol/index.ts';
import { sidesOf, type Merged } from './commits.ts';
import { entriesOf, filesWith, git, isBinaryText, isLargeFile, linesWith, withEntries, type Entry } from './git.ts';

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
  /** Of a merge that the agent began itself: git says when it is solved, for as long as the copy has that merge. */
  isOwn?: true;
  /** It has no markers any more, but it is too large to tell whether that is enough. Git has to say it, or the user. */
  isToAdd?: true;
  /** The user said that it is right as it is, and git keeps calling it open. */
  isSettled?: true;
  /** It came from taking out what a worker of a team did for a dropped task, and not from the work of others. */
  isOfDropped?: true;
  /** Dealt with. It stays in the list, because its markers can come back, such as from a stash. */
  isSolved?: true;
}

type Entries = Map<string, Entry>;
const ofDropped = ({ isOfDropped }: Clash) => (isOfDropped ? { isOfDropped } : {});

const MARKER = /^(<{7,}|\|{7,}|={7,}|>{7,})( .*)?$/;
/** The only one of the markers that a text can have by itself, such as below a title. */
const isMiddle = (line: string) => line.startsWith('=');

const same = (one?: Entry, other?: Entry) => one?.oid === other?.oid && one?.mode === other?.mode;
/** Git gives at most 256 MB at once. */
const TOO_LARGE = 200 * 1024 * 1024;

/**
 * The text of a file. Of one that is too large only the lines that can be markers, because git puts those in a text of
 * up to 1 GB. Whether that is a text at all is not known then.
 */
async function contentOf(repository: string, entry?: Entry): Promise<{ text: string; isTooLarge: boolean }> {
  if (!entry || entry.mode === '160000') return { text: '', isTooLarge: false };
  try {
    return { text: await git(repository, ['cat-file', 'blob', entry.oid], { isWhole: true }), isTooLarge: false };
  } catch (error) {
    if (Number(await git(repository, ['cat-file', '-s', entry.oid]).catch(() => 0)) <= TOO_LARGE) throw error;
    return { text: await linesWith(repository, entry.oid, '^(<{7}|[|]{7}|={7}|>{7})'), isTooLarge: true };
  }
}
const textOf = async (repository: string, entry?: Entry) => (await contentOf(repository, entry)).text;

function countMarkers(text: string) {
  const found = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) if (MARKER.test(line)) found.set(line, (found.get(line) ?? 0) + 1);
  return found;
}

/** Those in `text` that the merge put there, and that none of the sides brought along. */
function newMarkers(text: string, sides: string[]): Clash['markers'] {
  const known = sides.map(countMarkers);
  const all = countMarkers(text);
  const own = [...all].flatMap(([line, count]): Clash['markers'] => {
    const most = known.reduce((sum, one) => sum + (one.get(line) ?? 0), 0);
    return count > most && !isMiddle(line) ? [[line, most]] : [];
  });
  // Each clash has one of each kind. What is left of the lines in the middle was in the text already.
  const countOf = (kind: string) => own.reduce((sum, [line, most]) => sum + (line.startsWith(kind) ? all.get(line)! - most : 0), 0);
  const clashes = Math.max(countOf('<'), countOf('>'));
  const middle = '='.repeat(/^[<>]+/.exec(own.find(([line]) => /^[<>]/.test(line))?.[0] ?? '')?.[0].length ?? 0);
  return clashes && all.has(middle) ? [...own, [middle, Math.max(0, all.get(middle)! - clashes)]] : own;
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
      clashes.set(path, { path, left: others.get(path) ?? entries.get(path)!, markers: others.has(path) ? [] : [...clash.markers, ...added], ...ofDropped(clash) });
    }
  }
  return { tree: others.size ? await withEntries(repository, tree, others) : tree, clashes: [...clashes.values()] };
}

/**
 * Those that nobody dealt with yet in `tree`. A file without markers has to be changed or gone: that a program
 * wrote the same again says nothing. With `isRight` the user says that it is solved: then only what cannot be meant counts.
 */
export async function stillOpen(repository: string, tree: string, clashes: Clash[], isRight = false): Promise<Clash[]> {
  if (!clashes.length) return [];
  const entries = await entriesOf(repository, tree);
  const open = new Map<string, Clash>();
  for (const clash of clashes) {
    if (!clash.markers.length) {
      if (!isRight && (await isAsLeft(repository, entries.get(clash.path), clash.left))) open.set(clash.path, clash);
      continue;
    }
    for (const path of await placesOf(repository, tree, entries, clash)) {
      const counts = countMarkers(await textOf(repository, entries.get(path)));
      if (clash.markers.some(([line, most]) => (counts.get(line) ?? 0) > most && !(isRight && isMiddle(line)))) open.set(path, { ...clash, path });
    }
  }
  return [...open.values()];
}

async function isAsLeft(repository: string, now: Entry | undefined, left: Entry): Promise<boolean> {
  if (!now || same(now, left)) return now !== undefined;
  if (now.mode !== '120000' || left.mode !== '120000') return false;
  // Puffin leads a link to the user's folder to the same place in the copy.
  const [one, other] = await Promise.all([textOf(repository, now), textOf(repository, left)]);
  return isAbsolute(one) && isAbsolute(other) && basename(one) === basename(other);
}

/** Of a merge that the agent began itself, in the copy, and did not finish. There git says what is solved. */
export async function unfinishedIn(top: string, tree: string, before: Clash[]): Promise<Clash[]> {
  const sides = sidesOf((await git(top, ['ls-files', '--unmerged', '-z'])).split('\0').filter(Boolean));
  if (!sides.size) return [];
  const { clashes } = await clashesOf(top, { tree, sides });
  const open = await Promise.all(clashes.map(async ({ path, left, markers }): Promise<boolean | 'to-add'> => {
    if (markers.length) return true;
    const { ours, theirs } = sides.get(path) ?? {};
    const contents = await Promise.all([ours, theirs].map((side) => contentOf(top, side)));
    if (contents.some(({ isTooLarge }) => isTooLarge)) return same(left, ours) || same(left, theirs) || 'to-add'; // Until git says that it is solved.
    const canHaveMarkers = ours && theirs && !contents.some(({ text }) => isBinaryText(text));
    return !canHaveMarkers && (same(left, ours) || same(left, theirs));
  }));
  const isSettled = (clash: Clash) => before.some((one) => one.isSettled && one.path === clash.path && same(one.left, clash.left));
  return clashes.flatMap((clash, index) => (open[index] ? [{ ...clash, isOwn: true as const, ...(open[index] === 'to-add' && { isToAdd: true as const }), ...(isSettled(clash) && { isSettled: true as const }) }] : []));
}

const BEGIN = '\n{"clashes":';
/** For the message of the commit in which Puffin keeps a copy. */
export const withClashes = (message: string, clashes: Clash[]) => (clashes.length ? `${message}\n\n${JSON.stringify({ clashes })}` : message);
/** Also those that are settled. */
export async function clashesIn(repository: string, commit: string): Promise<Clash[]> {
  const text = await git(repository, ['cat-file', 'commit', commit]);
  const at = text.indexOf(BEGIN);
  return at < 0 ? [] : (JSON.parse(text.slice(at)) as { clashes: Clash[] }).clashes;
}

/** Git puts `~` and a commit behind the name of a file when a folder of the other side has its place. */
const ASIDE = /~[0-9a-f]{40}([0-9a-f]{24})?(_\d+)?$/;
const withPlace = (path: string) => (ASIDE.test(path) ? `${path.replace(ASIDE, '')} (a file on one side and a folder on the other)` : path);
/** The same for the agent, that finds the file in the copy under this name. */
export const nameInCopy = (path: string) => (ASIDE.test(path) ? `${path} (that is the file ${path.replace(ASIDE, '')} of one side: on the other side it is a folder)` : path);
export const namesOf = (paths: string[]) => `${paths.slice(0, 5).map(withPlace).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}`;
/** For the card, about files that look solved while git does not say so. */
export const toAdd = (paths: string[]) =>
  `Git still lists ${namesOf(paths)} as not solved. Once ${paths.length === 1 ? 'it is right, add it' : 'they are right, add them'} in the copy with \`git add\`, or say that you solved ${paths.length === 1 ? 'it' : 'them'}.`;
/** The same words on the card and at Accept. */
export const stillClashing = (paths: string[]) =>
  new ProblemError('conflict', `${paths.length === 1 ? 'One file still clashes' : `${paths.length} files still clash`} with the newer commits: ${namesOf(paths)}.`, 'Let the agent go on, or solve it yourself in the copy. A file without conflict markers counts as solved when you change or delete it, or when you say that you solved it.');
export const isOpen = ({ isSettled, isSolved }: Clash) => !isSettled && !isSolved;
/** Adds what was known before and is not open now, as solved. */
export const withSolved = (now: Clash[], before: Clash[]): Clash[] => [
  ...now,
  ...before.flatMap(({ path, left, markers }) => (markers.length && !now.some((one) => one.path === path && isDeepStrictEqual(one.markers, markers)) ? [{ path, left, markers, isSolved: true as const }] : [])),
];
/** For a copy that gets its files anew: git knows of no merge there. */
export const inNewCopy = (clashes: Clash[]): Clash[] => clashes.filter(isOpen).map((clash) => ({ path: clash.path, left: clash.left, markers: clash.markers, ...ofDropped(clash) }));
