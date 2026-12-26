import { crossing, entriesOf, git, isBinaryText, withEntries, type Entry } from './git.ts';

/** The commits, or trees, between which it looks. */
interface Places {
  /** Before the setup ran, and after it. */
  began: string;
  setup: string;
  /** On what the result stands, and the result. */
  base: string;
  result: string;
}

/** Up to where it looks. A look at the end of a turn must not hold that up, and git gives at most 256 MB at once. */
export const LIMITS = {
  /** Of one file, in bytes. A larger one is not compared by its lines. */
  file: 4 * 1024 * 1024,
  /** Of all files together. */
  all: 48 * 1024 * 1024,
  /** Pairs of files that git compares to find copies, as the root of their number. */
  pairs: 300,
  /** Of one command of git, in milliseconds. */
  time: 10_000,
};

export interface WorkOfSetup {
  changed: string[];
  copied: string[];
  /** Made by the agent from a file that only the setup had made: with other content, or another name. */
  ofMade: string[];
  /** As the setup left it, and in the result because the agent worked where that made a file of a folder, or a folder of a file. */
  swapped: string[];
  /** Not all could be looked at, so new files can have it too. */
  isUnsure: boolean;
}

/**
 * Which files of a result have what the setup changed in files of the project. Not of a file that is newer in `base`:
 * there the setup gave way, and what the agent wrote since is its own. What cannot be told by its lines is named.
 */
export async function withWorkOfSetup(repository: string, { began, setup, base, result }: Places, limits = LIMITS): Promise<WorkOfSetup> {
  const [before, after, known, now] = (await Promise.all([began, setup, base, result].map((one) => entriesOf(repository, one)))) as [Entries, Entries, Entries, Entries];
  const ofSetup = [...before].flatMap(([path, entry]) => (isSame(known.get(path), entry) && after.has(path) && !isSame(entry, after.get(path)) ? [path] : []));
  const madeBySetup = [...after.keys()].filter((path) => !before.has(path) && !known.has(path));
  const asLeft = [...new Set([...before.keys(), ...after.keys()])].filter((path) => !isSame(before.get(path), after.get(path)) && isSame(known.get(path), before.get(path)) && isSame(now.get(path), after.get(path)));
  // Also when it only deleted something: the agent can have made a file where a folder was.
  const swapped = asLeft.length ? [...new Set([...crossing(asLeft, now.keys()), ...crossing(asLeft, known.keys())])].sort() : [];
  if (!ofSetup.length && !madeBySetup.length) return { changed: [], copied: [], ofMade: [], swapped, isUnsure: false };
  const works = new Map(ofSetup.map((path) => [path, { before: before.get(path)!, after: after.get(path)! }]));

  const changed = ofSetup.flatMap((path): Asked[] => {
    const is = now.get(path);
    return is && !isSame(known.get(path), is) ? [{ path, is, work: works.get(path)! }] : [];
  });
  const isNew = ([path, { mode }]: [string, Entry]) => !known.has(path) && isFile(mode);
  const copies = await copiesOf(repository, new Map([...only(after, [...ofSetup, ...madeBySetup])].filter(([, { mode }]) => isFile(mode))), new Map([...now].filter(isNew)), limits)
    .catch(() => ({ found: [], isUnsure: true }));
  const copied = copies.found.flatMap(([path, from]): Asked[] => {
    const work = works.get(from);
    return work ? [{ path, is: now.get(path)!, work }] : [];
  });
  const edited = madeBySetup.filter((path) => now.has(path) && !isSame(now.get(path), after.get(path)));
  const ofMade = [...edited, ...copies.found.flatMap(([path, from]) => (works.has(from) ? [] : [path]))].sort();

  const having = await whichHaveIt(repository, [...changed, ...copied], limits);
  const paths = (all: Asked[]) => all.filter((one) => having.has(one)).map(({ path }) => path);
  return { changed: paths(changed), copied: paths(copied), ofMade, swapped, isUnsure: copies.isUnsure };
}

type Entries = Map<string, Entry>;
const isSame = (one?: Entry, other?: Entry) => one?.oid === other?.oid && one?.mode === other?.mode;
const only = (all: Entries, paths: string[]): Entries => new Map(paths.map((path) => [path, all.get(path)!]));
/** Not a link, and not a repository inside this one. */
const isFile = (mode: string) => mode.startsWith('100');

/** What the setup did to one file. */
interface Work {
  before: Entry;
  after: Entry;
}
/** Whether some of `work` is in this version, of the same file or of one that was made from it. */
interface Asked {
  path: string;
  is: Entry;
  work: Work;
}

/** Without reading any file. Null when only the lines can tell. */
function withoutLines({ is, work: { before, after } }: Asked): boolean | null {
  const areFiles = [is, before, after].every(({ mode }) => isFile(mode));
  if (areFiles && after.mode !== before.mode && is.mode === after.mode) return true; // It may run, or not any more, whatever its lines are.
  if (is.oid === before.oid || before.oid === after.oid) return false;
  if (is.oid === after.oid) return true;
  if (areFiles) return null;
  if (isFile(is.mode) && isFile(after.mode)) return true; // The setup made a file of something else, and there are no lines from before.
  return is.mode === '160000'; // Which commits are in that one is not looked up. A link has one place, and this is another.
}

async function whichHaveIt(repository: string, all: Asked[], limits: typeof LIMITS): Promise<Set<Asked>> {
  const having = new Set(all.filter((one) => withoutLines(one)));
  const open = all.filter((one) => withoutLines(one) === null);
  const texts = await textsOf(repository, new Set(open.flatMap(({ is, work }) => [is.oid, work.before.oid, work.after.oid])), limits).catch(() => new Map<string, string>());
  const known = new Map<Work, Lines | null>();
  for (const one of open) {
    const { is, work } = one;
    if (!known.has(work)) known.set(work, linesBetween(texts.get(work.before.oid), texts.get(work.after.oid)));
    const lines = known.get(work)!;
    const text = texts.get(is.oid);
    if (!lines || text === undefined || areIn(lines, text)) having.add(one); // What cannot be told by lines is rather said.
  }
  return having;
}

interface Lines {
  came: string[];
  went: string[];
  /** Came at the end, without a line end, so the file can go on in the same line. */
  end: string | null;
}

function linesBetween(before?: string, after?: string): Lines | null {
  if (before === undefined || after === undefined) return null;
  const [old, made] = [linesOf(before), linesOf(after)];
  const [hadLine, hasLine] = [new Set(old), new Set(made)];
  const came = made.filter((line) => !hadLine.has(line));
  const went = old.filter((line) => !hasLine.has(line));
  if (!came.length && !went.length) return null; // Only their order, or how often they are there.
  return { came, went, end: came.length && came.at(-1) === made.at(-1) && !after.endsWith('\n') ? came.at(-1)! : null };
}

function areIn({ came, went, end }: Lines, text: string): boolean {
  const has = new Set(linesOf(text));
  return came.length ? came.some((line) => has.has(line)) || (end !== null && text.includes(end)) : !went.some((line) => has.has(line));
}

/** The size of each that is there and is a file. */
async function sizesOf(repository: string, oids: Iterable<string>, { time }: typeof LIMITS): Promise<Map<string, number>> {
  const lines = await git(repository, ['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { input: [...oids].map((oid) => `${oid}\n`).join(''), timeout: time });
  return new Map(lines.split('\n').map((line) => line.split(' ')).flatMap(([oid, type, size]) => (type === 'blob' ? [[oid!, Number(size)]] : [])));
}

/** All in one go. Those that are missing in the answer are no text, or too large. */
async function textsOf(repository: string, oids: Set<string>, limits: typeof LIMITS): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  if (!oids.size) return texts;
  const sizes = [...(await sizesOf(repository, oids, limits))].sort(([, one], [, other]) => one - other);
  let room = limits.all;
  const read = sizes.filter(([, size]) => size <= limits.file && (room -= size) >= 0);
  if (!read.length) return texts;
  const bytes = Buffer.from(await git(repository, ['cat-file', '--batch'], { input: read.map(([oid]) => `${oid}\n`).join(''), isBytes: true, isWhole: true, timeout: limits.time }), 'latin1');
  let at = 0;
  for (const [oid, size] of read) {
    const start = bytes.indexOf(10, at) + 1; // After the line that names it.
    const text = bytes.toString('utf8', start, start + size);
    at = start + size + 1;
    if (!isBinaryText(text)) texts.set(oid, text);
  }
  return texts;
}

/** Without what a formatter changes, and without empty ones. */
const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** Which of the new files git takes for a copy of one of the others, or for that one with a new name. */
async function copiesOf(repository: string, from: Entries, made: Entries, limits: typeof LIMITS): Promise<{ found: [path: string, from: string][]; isUnsure: boolean }> {
  if (!made.size || !from.size) return { found: [], isUnsure: false };
  const sizes = await sizesOf(repository, [...from.values(), ...made.values()].map(({ oid }) => oid), limits);
  const isSmall = ([, { oid }]: [string, Entry]) => (sizes.get(oid) ?? Infinity) <= limits.file;
  // A copy is about as large as what it was made from.
  const isNearLarge = (all: Entries) => [...all.values()].some(({ oid }) => (sizes.get(oid) ?? Infinity) > limits.file / 2);
  const areAllSmall = [...from, ...made].every(isSmall);
  const [sources, added] = [new Map([...from].filter(isSmall)), new Map([...made].filter(isSmall))];
  const isUnsure = (!areAllSmall && isNearLarge(from) && isNearLarge(made)) || sources.size * added.size > limits.pairs ** 2;
  if (!sources.size || !added.size) return { found: [], isUnsure };
  const empty = await git(repository, ['hash-object', '-t', 'tree', '-w', '--stdin'], { input: '' });
  const before = await withEntries(repository, empty, sources);
  // Past this limit git still finds those that are exactly the same.
  const args = ['diff-tree', '-r', '-z', '--name-status', '--find-copies-harder', '-C', `-l${limits.pairs}`, before, await withEntries(repository, before, added)];
  const parts = (await git(repository, args, { timeout: limits.time })).split('\0');
  const found: [string, string][] = [];
  while (parts[0]) {
    const [status] = parts.splice(0, 1) as [string];
    if (/^[CR]/.test(status)) {
      const [source, path] = parts.splice(0, 2) as [string, string];
      found.push([path, source]);
    } else parts.splice(0, 1);
  }
  return { found, isUnsure };
}
