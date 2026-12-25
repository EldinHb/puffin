import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { withFaults } from './steps.ts';
import { forAll, git, idOf, NAMES, open, reset, resultIn, useHomes } from './two-homes.ts';

// Everybody at once, by chance: the user, an editor, git, a program that has a file open, and a power
// cut, during an Accept and everything that takes a copy away. Afterwards one thing counts: the last
// version of everything that the user wrote is still there, in its place, in git, or in a place that
// the user is told about. To repeat one: PUFFIN_SEED=123 PUFFIN_RUNS=1 npx vitest run tests/random.test.ts

const FIRST = Number(process.env.PUFFIN_SEED ?? 1);
const RUNS = Number(process.env.PUFFIN_RUNS ?? 48);
/** These went wrong once. */
const KNOWN = process.env.PUFFIN_SEED ? [] : [100618, 500042];
const PATHS = ['a.txt', 'new.txt', 'gone.txt', 'mine.txt', 'staged.txt', 'notes/one.txt', 'new.txt/inside.txt'];

useHomes();

/** Numbers that seem to be by chance, and are the same each time for one seed. */
function chance(seed: number) {
  let state = seed * 2654435761;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  return { below: (count: number) => Math.floor(next() * count), one: <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]! };
}
type Chance = ReturnType<typeof chance>;

/** What the user did, and what must still be somewhere. Something they wrote over or deleted themselves need not be. */
class User {
  readonly wrote = new Map<string, string>();
  readonly did: string[] = [];
  private count = 0;
  private readonly open: { file: number; path: string }[] = [];

  constructor(private readonly home: string, private readonly by: Chance) {}

  private attempt(what: string, work: () => void) {
    try {
      work();
      this.did.push(what);
    } catch (error) {
      this.did.push(`${what}: ${(error as NodeJS.ErrnoException).code ?? 'refused'}`);
    }
  }

  /** Not behind a link that they made: that is one more name for something else. */
  private isPlain(place: string): boolean {
    for (let up = dirname(place); up !== this.home; up = dirname(up)) if (lstatSync(up, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    return lstatSync(place, { throwIfNoEntry: false })?.isDirectory() !== true;
  }

  act() {
    const name = this.by.one(NAMES);
    const path = join(name, this.by.one(PATHS));
    const place = join(this.home, path);
    const text = `the user, ${++this.count}\n`;
    const folder = join(this.home, name);
    const write = (work: () => void) => this.attempt(`${text.trim()} in ${path}`, () => {
      if (!this.isPlain(place)) throw new Error('not here');
      mkdirSync(dirname(place), { recursive: true });
      work();
      this.wrote.set(path, text);
    });
    const actions: (() => void)[] = [
      () => write(() => writeFileSync(place, text)),
      () => write(() => {
        writeFileSync(`${place}~`, text);
        renameSync(`${place}~`, place);
      }),
      // As long as what is there, with its time.
      () => write(() => {
        const old = lstatSync(place);
        writeFileSync(place, text);
        utimesSync(place, old.atime, old.mtime);
      }),
      () => this.attempt(`deletes ${path}`, () => {
        if (!this.isPlain(place)) throw new Error('not here');
        rmSync(place);
        this.wrote.delete(path);
      }),
      () => this.attempt(`opens ${path}`, () => {
        if (this.isPlain(place)) this.open.push({ file: openSync(place, 'a'), path });
      }),
      () => this.attempt(`stages ${path}`, () => git(folder, 'add', '--', path.slice(name.length + 1))),
      () => this.attempt(`commits in ${name}`, () => git(folder, 'commit', '-qm', 'mine')),
      () => this.attempt(`makes a branch in ${name}`, () => git(folder, 'switch', '-qc', `mine-${this.count}`)),
      () => this.attempt(`stashes in ${name}`, () => git(folder, 'stash', '-qu')),
      () => this.attempt(`moves notes of ${name} and links there`, () => {
        const elsewhere = join(this.home, `elsewhere-${this.count}`);
        renameSync(join(folder, 'notes'), elsewhere);
        symlinkSync(elsewhere, join(folder, 'notes'));
        for (const [one, said] of this.wrote) if (one.startsWith(`${name}/notes/`)) this.wrote.set(join(`elsewhere-${this.count}`, one.slice(name.length + 7)), said);
        this.wrote.delete(`${name}/notes/one.txt`);
      }),
    ];
    this.by.one(actions)();
  }

  /** After a crash also what they need to go on. */
  afterCrash() {
    for (const name of NAMES) if (this.by.below(2)) this.attempt(`deletes the lock in ${name}`, () => rmSync(join(this.home, name, '.git/index.lock')));
    for (let more = this.by.below(4); more; more--) this.act();
  }

  /** A program that had a file open all the time writes its last line in it. */
  end(): string[] {
    return this.open.map(({ file, path }, index) => {
      const line = `the last line, ${index}\n`;
      writeSync(file, line);
      closeSync(file);
      this.did.push(`writes ${line.trim()} in what was ${path}`);
      return line;
    });
  }
}

/** Every file below this, but not behind links. */
const filesBelow = (at: string): string[] =>
  lstatSync(at, { throwIfNoEntry: false })?.isDirectory() !== true ? [] : readdirSync(at, { withFileTypes: true }).flatMap((one) => (one.isDirectory() ? filesBelow(join(at, one.name)) : one.isFile() ? [join(at, one.name)] : []));

/** Everything that a branch, the stash or the index of the user has, where they would look for it. */
function inGit(folder: string): string {
  const commits = git(folder, 'rev-list', '--exclude=refs/puffin/*', '--all', '--reflog').split('\n');
  const listed = [git(folder, 'ls-files', '--stage'), ...commits.map((one) => git(folder, 'ls-tree', '-r', one))].join('\n');
  const blobs = new Set([...listed.matchAll(/\b[0-9a-f]{40}\b/g)].map(([oid]) => oid));
  return [...blobs].map((oid) => `${git(folder, 'cat-file', 'blob', oid)}\n`).join('');
}

test('whatever happens at the same time, the last version of everything of the user is still there and told', { timeout: 600_000 }, async () => {
  const ends = await forAll(KNOWN.length + RUNS, async (home, index) => {
    const seed = KNOWN[index] ?? FIRST + index - KNOWN.length;
    const by = chance(seed);
    reset(home);
    const user = new User(home, by);
    const told: string[] = [];
    const what = by.one(['accept', 'accept', 'accept', 'accept', 'throwAway', 'remove', 'park'] as const);
    const agents = NAMES.map((name) => join(home, 'copies/c', name));
    if (what === 'remove' || what === 'park') for (const top of agents) appendFileSync(join(top, 'a.txt'), 'only in the copy\n');
    const isReplaced = what !== 'accept' && by.below(4) === 0;
    if (isReplaced) {
      renameSync(join(home, 'copies/c'), join(home, 'moved'));
      symlinkSync(home, join(home, 'copies/c')); // Where the copies are, the projects are now.
      user.did.push('links the place of the copies to the projects');
    }
    for (let early = by.below(4); early; early--) user.act();
    // Up to four things during it, and sometimes the end of the engine.
    const moments = new Set(Array.from({ length: 1 + by.below(4) }, () => by.below(130)));
    const death = by.below(3) === 0 ? by.below(130) : Infinity;
    let step = 0;
    const first = open(home);
    const chat = first.store.chat('c')!;
    const item = resultIn(first.store);
    const note = (error: unknown) => void told.push(String((error as Error).message));
    const work = { accept: () => first.results.accept(idOf(item)), throwAway: () => first.results.throwAway(idOf(item)), remove: () => first.copies.remove(chat), park: () => first.copies.park(chat) }[what];
    const { faults } = await withFaults({ onStep: (name) => {
      step++;
      if (name !== 'store' && moments.has(step)) user.act();
      return step >= death ? 'die' : undefined;
    } }, () => work().catch(note));
    first.store.close();
    if (faults.isDown) user.afterCrash();
    const lines = user.end();

    // The next engine, twice: what it brings in order the first time must be in order.
    for (let start = 0; start < 2; start++) {
      const { store, results, copies } = open(home);
      await results.start();
      if (what === 'accept') await copies.lateSaves(item.id, (_, __, saved) => void told.push(...saved.map(({ place }) => place)));
      const now = resultIn(store);
      told.push(now.problem?.message ?? '', ...now.repositories.flatMap(({ accepted }) => accepted?.saved.map(({ place }) => place) ?? []));
      store.close();
    }
    const story = `seed ${seed}, ${what}${faults.isDown ? `, dead at step ${death}` : ''}: ${user.did.join('; ')}. Told: ${told.join(' ')}`;
    const git2 = NAMES.map((name) => inGit(join(home, name)));
    const everywhere = filesBelow(home).filter((path) => !path.includes('/.git/') && !path.startsWith(join(home, 'copies/')) && !path.startsWith(join(home, 'data')));
    const inPlace = everywhere.map((path) => readFileSync(path, 'utf8')).join('\n');
    const kept = filesBelow(join(home, 'data/kept'));
    const inTold = kept.filter((path) => told.some((one) => one.includes(path))).map((path) => readFileSync(path, 'utf8')).join('\n');
    for (const [path, text] of user.wrote) expect([inPlace, ...git2, inTold].some((one) => one.includes(text)), `${path} with “${text.trim()}” is gone. ${story}`).toBe(true);
    // A line in a file that they deleted, or wrote over, went with it.
    const all = [inPlace, ...git2, ...kept.map((path) => readFileSync(path, 'utf8'))].join('\n');
    const deleted = user.did.some((one) => /^(deletes [aw]|stashes|the user)/.test(one));
    if (!deleted) for (const line of lines) expect(all.includes(line), `“${line.trim()}” is gone. ${story}`).toBe(true);
    // And git is in order.
    for (const name of NAMES) {
      const own = join(home, name, '.git');
      // What git made for an Accept that never began can wait there for the next one.
      const left = [...readdirSync(own).filter((one) => one.startsWith('puffin-lock')), ...filesBelow(join(own, 'puffin-accept')).filter((one) => !/puffin-accept\/(new\/|index$)/.test(one))];
      expect(left, story).toEqual([]);
      expect(git(join(home, name), 'fsck', '--connectivity-only', '--no-dangling', '--no-progress'), story).toBe('');
    }
    if (what === 'remove' || what === 'park') {
      const copies = [...filesBelow(join(home, 'copies')), ...filesBelow(join(home, 'moved')), ...kept].filter((path) => path.endsWith('/a.txt') && !path.includes('/.git/') && readFileSync(path, 'utf8').includes('only in the copy'));
      expect(copies.length, story).toBe(2);
    }
    return `${what}${faults.isDown ? ' and a crash' : ''}`;
  });
  if (RUNS > 40) expect(new Set(ends).size).toBeGreaterThan(5);
});
