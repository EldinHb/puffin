import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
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
const PATHS = ['a.txt', 'new.txt', 'gone.txt', 'mine.txt', 'staged.txt', 'notes/one.txt', 'new.txt/inside.txt', 'Src/Deep/one.txt', 'src/deep/two.txt', 'Src/Deep/mine.txt'];

/** The agent gives a folder and a file another name, that only differs in capitals and in how the accent is written. */
const [CAFE, OTHER_CAFE] = ['Caf\u00e9', 'cafe\u0301'];
useHomes(undefined, undefined, {
  more: { 'Src/Deep/one.txt': 'x\n', 'Src/Deep/two.txt': 'y\n', [`${CAFE}.txt`]: 'z\n', 'secret.txt': 'key\n' },
  work: (copy) => {
    renameSync(join(copy, 'Src'), join(copy, 'passing'));
    renameSync(join(copy, 'passing/Deep'), join(copy, 'passing/deep'));
    renameSync(join(copy, 'passing'), join(copy, 'src'));
    const text = readFileSync(join(copy, `${CAFE}.txt`));
    rmSync(join(copy, `${CAFE}.txt`));
    writeFileSync(join(copy, `${OTHER_CAFE}.txt`), text);
    // By their own names in the index: where capitals do not count, git would keep the old ones.
    git(copy, 'rm', '-q', '--cached', '-r', '.');
    git(copy, 'add', '-A');
    git(copy, 'commit', '-qm', 'other names');
  },
});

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
  /** The projects in which they took a file out of a commit that the chat began on. */
  readonly tookOut = new Set<string>();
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
      () => this.attempt(`takes the secret out of the last commit in ${name}`, () => {
        git(folder, 'rm', '-q', '--cached', '--ignore-unmatch', 'secret.txt');
        git(folder, 'commit', '-q', '--amend', '--allow-empty', '-m', 'without the secret');
        rmSync(join(folder, 'secret.txt'), { force: true });
        this.tookOut.add(name);
      }),
      () => this.attempt(`resets ${name} to a commit without the past`, () => {
        const made = git(folder, 'commit-tree', 'HEAD^{tree}', '-m', 'squashed');
        git(folder, 'reset', '-q', '--soft', made);
      }),
      () => this.attempt(`marks ${path} in the index`, () => git(folder, 'update-index', this.by.one(['--skip-worktree', '--assume-unchanged']), '--', path.slice(name.length + 1))),
      () => this.attempt(`deletes the lock of git in ${name}, and stages`, () => {
        rmSync(join(folder, '.git/index.lock'));
        git(folder, 'add', '--', path.slice(name.length + 1));
      }),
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

/** Where the folder, the index and the commit do not agree, but for what the user did there. */
function differencesIn(folder: string, user: User): string[] {
  const name = basename(folder);
  const own = user.did.map((one) => one.toLowerCase().normalize('NFC'));
  // What moves the whole folder or the index to something else says nothing about one file.
  if (own.some((one) => one.includes(name) && /^(stashes|makes a branch|moves notes|resets|commits|takes the secret|deletes the lock)/.test(one))) return [];
  git(folder, 'ls-files', '-z').split('\0').filter(Boolean).forEach((path) => git(folder, 'update-index', '--no-skip-worktree', '--', path));
  git(folder, 'ls-files', '-z').split('\0').filter(Boolean).forEach((path) => git(folder, 'update-index', '--no-assume-unchanged', '--', path));
  const changed = ['diff', 'diff --cached'].flatMap((one) => git(folder, '-c', 'core.precomposeUnicode=false', ...one.split(' '), '--name-only', '--no-renames', '-z').split('\0').filter(Boolean));
  return [...new Set(changed)].filter((path) => !['mine.txt', 'staged.txt'].includes(path) && !own.some((one) => one.includes(`${name}/${path}`.toLowerCase().normalize('NFC')) || one.includes(`${name}/${path.split('/')[0]!}`.toLowerCase().normalize('NFC'))));
}

test('whatever happens at the same time, the last version of everything of the user is still there and told', { timeout: 1_800_000 }, async () => {
  let steps = 0;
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
    const { faults } = await withFaults({ mayMiss: true, onStep: (name) => { // What the user did can make it refuse before the first step.
      step++;
      if (name !== 'store' && moments.has(step)) user.act();
      return step >= death ? 'die' : undefined;
    } }, () => work().catch(note));
    first.store.close();
    steps += faults.count;
    if (faults.isDown) user.afterCrash();
    const lines = user.end();

    let state = '';
    // The next engine, twice: what it brings in order the first time must be in order.
    for (let start = 0; start < 2; start++) {
      const { store, results, copies } = open(home);
      await results.start();
      if (what === 'accept') await copies.lateSaves(item.id, (_, __, saved) => void told.push(...saved.map(({ place }) => place)));
      const now = resultIn(store);
      state = now.state;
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
    // Accept brings nothing back that they took out.
    for (const name of user.tookOut) expect(git(join(home, name), 'ls-tree', '-r', '--name-only', 'HEAD').split('\n'), `${name}. ${story}`).not.toContain('secret.txt');
    // And git is in order.
    for (const name of NAMES) {
      if (what === 'accept') expect(differencesIn(join(home, name), user), `${name} is not as git has it. ${story}`).toEqual([]);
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
    return `${what}${faults.isDown ? ' and a crash' : ''}: ${what === 'accept' ? state : 'done'}`;
  });
  expect(steps, 'Hardly anything was done, so this says nothing.').toBeGreaterThan(20 * ends.length);
  if (RUNS <= 40) return;
  expect(new Set(ends).size).toBeGreaterThan(5);
  // If nearly all were refused, this would say nothing.
  expect(ends.filter((one) => one.endsWith(': accepted')).length, ends.sort().join(', ')).toBeGreaterThanOrEqual(Math.floor(RUNS / 40));
});
