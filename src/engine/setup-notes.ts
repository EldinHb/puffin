import { entriesOf, git, isBinaryText, withEntries, type Entry } from './git.ts';

/** The commits, or trees, between which it looks. */
interface Places {
  /** Before the setup ran, and after it. */
  began: string;
  setup: string;
  /** On what the result stands, and the result. */
  base: string;
  result: string;
}

/** Which files of a result have what the setup changed in files of the project. Not of a file that is newer in `base`: there the setup gave way, and what the agent wrote since is its own. */
export async function withWorkOfSetup(repository: string, { began, setup, base, result }: Places): Promise<{ changed: string[]; copied: string[] }> {
  const [before, after, known, now] = (await Promise.all([began, setup, base, result].map((one) => entriesOf(repository, one)))) as [Entries, Entries, Entries, Entries];
  const ofSetup = [...before].flatMap(([path, entry]) => (isSame(known.get(path), entry) && after.has(path) && !isSame(entry, after.get(path)) ? [path] : []));
  if (!ofSetup.length) return { changed: [], copied: [] };
  const isIn = (path: string, entry: Entry, isOther = false) => new WorkOfSetup(repository, before.get(path)!, after.get(path)!).isIn(entry, isOther);

  const changed: string[] = [];
  for (const path of ofSetup) {
    const is = now.get(path);
    if (is && !isSame(known.get(path), is) && (await isIn(path, is))) changed.push(path);
  }
  const added = [...now.keys()].filter((path) => !known.has(path));
  const copied: string[] = [];
  for (const [path, from] of await copiesOf(repository, only(after, ofSetup), only(now, added))) if (await isIn(from, now.get(path)!, true)) copied.push(path);
  return { changed, copied };
}

type Entries = Map<string, Entry>;
const isSame = (one?: Entry, other?: Entry) => one?.oid === other?.oid && one?.mode === other?.mode;
const only = (all: Entries, paths: string[]): Entries => new Map(paths.map((path) => [path, all.get(path)!]));

/** What the setup did to one file. */
class WorkOfSetup {
  private lines: Promise<{ came: string[]; went: string[]; /** Came at the end, without a line end, so the file can go on in the same line. */ end: string | null } | null> | null = null;

  constructor(
    private readonly repository: string,
    private readonly before: Entry,
    private readonly after: Entry,
  ) {}

  /** Whether some of it is in this version. `isOther` is for another file, that was made from this one. */
  async isIn({ oid, mode }: Entry, isOther = false): Promise<boolean> {
    if (oid === this.before.oid) return !isOther && mode !== this.before.mode && mode === this.after.mode;
    if (this.before.oid === this.after.oid) return !isOther && mode === this.after.mode && mode !== this.before.mode;
    const lines = await (this.lines ??= this.read());
    const text = await this.text(oid);
    if (!lines || text === null) return true; // It cannot be told by lines, so rather say it.
    const has = new Set(linesOf(text));
    if (lines.came.length) return lines.came.some((line) => has.has(line)) || (lines.end !== null && text.includes(lines.end));
    return !lines.went.some((line) => has.has(line));
  }

  private async read() {
    const [before, after] = await Promise.all([this.text(this.before.oid), this.text(this.after.oid)]);
    if (before === null || after === null) return null;
    const [old, made] = [linesOf(before), linesOf(after)];
    const [hadLine, hasLine] = [new Set(old), new Set(made)];
    const came = made.filter((line) => !hadLine.has(line));
    const lines = { came, went: old.filter((line) => !hasLine.has(line)), end: came.length && came.at(-1) === made.at(-1) && !after.endsWith('\n') ? came.at(-1)! : null };
    return lines.came.length || lines.went.length ? lines : null; // Only their order, or how often they are there.
  }

  /** Null for what is no text. */
  private async text(oid: string): Promise<string | null> {
    const text = await git(this.repository, ['cat-file', 'blob', oid], { isWhole: true });
    return isBinaryText(text) ? null : text;
  }
}

/** Without what a formatter changes, and without empty ones. */
const linesOf = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** Which of the new files git takes for a copy of one of the others, or for that one with a new name. */
async function copiesOf(repository: string, from: Entries, made: Entries): Promise<[path: string, from: string][]> {
  if (!made.size) return [];
  const empty = await git(repository, ['hash-object', '-t', 'tree', '-w', '--stdin'], { input: '' });
  const before = await withEntries(repository, empty, from);
  const parts = (await git(repository, ['diff-tree', '-r', '-z', '--name-status', '--find-copies-harder', '-C', before, await withEntries(repository, before, made)])).split('\0');
  const found: [string, string][] = [];
  while (parts[0]) {
    const [status] = parts.splice(0, 1) as [string];
    if (/^[CR]/.test(status)) {
      const [source, path] = parts.splice(0, 2) as [string, string];
      found.push([path, source]);
    } else parts.splice(0, 1);
  }
  return found;
}
