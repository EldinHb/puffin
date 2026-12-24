import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { step, withFaults } from './steps.ts';
import type { Chat, Item, ResultItem, Turn } from '../src/protocol/index.ts';
import { openRepository } from '../src/engine/repositories.ts';
import { Results } from '../src/engine/results.ts';
import { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';

// One Accept for two repositories that breaks off, at every step of it. Each home is a computer of
// its own, so that a few can go side by side.

const NAMES = ['api', 'web'];
const OLD = 'one\n';
const NEW = 'one\nwork\n';
let room: string;
let homes: string[];

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
function clone(from: string, to: string) {
  cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  // Git's lock and our mark on it are one file with two names, and a copy makes two of it.
  for (const name of NAMES) {
    const [lock, mark] = ['index.lock', 'puffin-accept/lock'].map((one) => join(name, '.git', one)) as [string, string];
    const [one, other] = [lock, mark].map((path) => statSync(join(from, path), { throwIfNoEntry: false })?.ino);
    if (one === undefined || one !== other) continue;
    rmSync(join(to, lock));
    linkSync(join(to, mark), join(to, lock));
  }
}

/** The records can break off too. */
class FaultyStore extends Store {
  override write<T>(work: () => T): T {
    step('store');
    return super.write(work);
  }
  override putJob(...job: Parameters<Store['putJob']>) {
    step('store');
    super.putJob(...job);
  }
  override removeJob(id: string) {
    step('store');
    super.removeJob(id);
  }
}

const open = (home: string) => {
  const store = new FaultyStore(join(home, 'data'));
  return { store, results: new Results(store, new Worktrees(store, join(home, 'copies'))) };
};
const resultIn = (store: Store) => store.lastItems('c').find((item): item is ResultItem => item.kind === 'result')!;
const idOf = ({ chatId, turnId, id }: Item) => ({ chatId, turnId, itemId: id });

/** Two repositories with work of the agent in each, and a user who is in the middle of something. */
async function makeHome(home: string) {
  mkdirSync(join(home, 'data'), { recursive: true, mode: 0o700 });
  const store = new Store(join(home, 'data'));
  const copies = new Worktrees(store, join(home, 'copies'));
  const repositories: Chat['repositories'] = [];
  for (const name of NAMES) {
    const folder = join(home, name);
    mkdirSync(folder);
    git(folder, 'init', '-q');
    for (const [file, text] of Object.entries({ 'a.txt': OLD, 'gone.txt': 'x\n', 'mine.txt': 'x\n' })) writeFileSync(join(folder, file), text);
    git(folder, 'add', '.');
    git(folder, 'commit', '-qm', 'start');
    writeFileSync(join(folder, 'mine.txt'), 'mine\n');
    writeFileSync(join(folder, 'staged.txt'), 'mine\n');
    git(folder, 'add', 'staged.txt');
    repositories.push({ repositoryId: (await openRepository(store, folder)).id, access: 'change', worktree: null });
  }
  store.putProject({ id: 'p', name: 'both', createdAt: 1, repositories: repositories.map(({ repositoryId, access }) => ({ repositoryId, access })), notes: null });
  let chat: Chat = { id: 'c', projectId: 'p', title: 'The work', agentId: 'fake', modelId: 'm', effortId: null, modeId: null, createdAt: 1, updatedAt: 1, waiting: [], repositories, worksInFolder: false, limit: null, used: null, rewoundAt: null, removedAt: null };
  store.putChat(chat);
  const turn: Turn = { id: 't', chatId: 'c', number: 1, state: 'done', stoppedBy: null, problem: null, startedAt: 1, endedAt: 2, checkpointId: 't', checkpointGaps: [], usage: null, removedAt: null, models: [], chosenModel: null };
  store.putTurn(turn);
  for (const { repositoryId } of repositories) {
    const worktree = { ...(await copies.create(chat, store.repository(repositoryId)!)), isReady: true };
    chat = { ...chat, repositories: chat.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, worktree } : one)) };
    store.putChat(chat);
  }
  await copies.begin(chat, turn);
  for (const { worktree } of chat.repositories) {
    writeFileSync(join(worktree!.folder, 'a.txt'), NEW);
    writeFileSync(join(worktree!.folder, 'new.txt'), 'new\n');
    rmSync(join(worktree!.folder, 'gone.txt'));
  }
  await new Results(store, copies).show(turn, (item) => store.putItem({ id: 'r', chatId: 'c', turnId: 't', number: 1, createdAt: 1, ...item }));
  store.close();
  clone(home, `${home}-as-it-was`);
}

/** Per repository: whether all of the work is there, or nothing. Anything between fails. */
function placesIn(home: string) {
  return NAMES.map((name) => {
    const folder = join(home, name);
    const read = (file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), 'utf8') : null);
    const count = Number(git(folder, 'rev-list', '--count', 'main'));
    expect([read('mine.txt'), read('staged.txt'), git(folder, 'diff', '--cached', '--name-only')], name).toEqual(['mine\n', 'mine\n', 'staged.txt']);
    expect(existsSync(join(folder, '.git/index.lock'))).toBe(false);
    return { count, files: [read('a.txt'), read('new.txt'), read('gone.txt')] };
  });
}
const BEFORE = { count: 1, files: [OLD, null, 'x\n'] };
const AFTER = { count: 2, files: [NEW, 'new\n', null] };

const reset = (home: string, from = `${home}-as-it-was`) => {
  rmSync(home, { recursive: true, force: true });
  clone(from, home);
};

/** Accepts, and counts the steps. With a number it breaks off there, once. */
async function acceptIn(home: string, at = Infinity, onStep?: (store: Store) => void) {
  const { store, results } = open(home);
  const item = resultIn(store);
  const { faults } = await withFaults({ at, isCrash: false, onStep: () => onStep?.(store) }, () => results.accept(idOf(item)).catch(() => {}));
  store.close();
  return faults.count;
}

/** Does this for 0 up to the count, on all homes at once. */
async function forAll(count: number, work: (home: string, one: number) => Promise<string>) {
  const ends: string[] = [];
  await Promise.all(homes.map(async (home, first) => {
    for (let one = first; one < count; one += homes.length) ends.push(await work(home, one));
  }));
  return ends;
}

/** What a crash would leave behind, before every step of one Accept. The same state twice is kept once. */
let crashes: number;
async function findCrashes(home: string) {
  const found = new Map<string, string>();
  await acceptIn(home, Infinity, (store) => {
    const state = JSON.stringify([store.jobs(), resultIn(store).state, ...NAMES.map((name) => {
      const git = join(home, name, '.git');
      const text = (path: string) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null);
      const copied = join(home, 'copies/c', name);
      return [...['a.txt', 'new.txt', 'gone.txt', '.git/index', '.git/index.lock', '.git/refs/heads/main'].map((file) => text(join(home, name, file))), existsSync(join(git, 'puffin-accept')) && readdirSync(join(git, 'puffin-accept'), { recursive: true }), ...['a.txt', 'new.txt', 'gone.txt'].map((file) => text(join(copied, file)))];
    })]);
    if (found.has(state)) return;
    const kept = `${home}-crash-${found.size}`;
    found.set(state, kept);
    if ((found.size - 1) % homes.length === homes.indexOf(home)) clone(home, kept); // Its paths only hold in this home.
  });
  expect(placesIn(home)).toEqual([AFTER, AFTER]);
  return found.size;
}

beforeAll(async () => {
  room = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-steps-')));
  vi.spyOn(console, 'error').mockReturnValue(); // Every fault here is ours.
  vi.stubEnv('HOME', room);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  writeFileSync(join(room, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
  homes = Array.from({ length: 5 }, (_, index) => join(room, `home-${index}`));
  await Promise.all(homes.map(makeHome));
  const counts = await Promise.all(homes.map(findCrashes));
  crashes = counts[0]!;
  expect(new Set(counts).size).toBe(1);
  expect(crashes).toBeGreaterThan(20);
}, 120_000);
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(room, { recursive: true, force: true, maxRetries: 5 });
});

test('after a crash at any step, the next start finishes it in both, or it never began', { timeout: 120_000 }, async () => {
  const ends = await forAll(crashes, async (home, at) => {
    reset(home, `${home}-crash-${at}`);
    const { store, results } = open(home);
    await results.start();
    const result = resultIn(store);
    const places = placesIn(home);
    expect(store.jobs(), `step ${at}`).toEqual([]);
    if (result.state === 'accepted') {
      expect(places, `step ${at}`).toEqual([AFTER, AFTER]);
      expect(result.repositories.map(({ accepted }) => accepted?.commit)).toEqual(NAMES.map((name) => git(join(home, name), 'rev-parse', 'main')));
      for (const { worktree } of store.chat('c')!.repositories) expect([git(worktree!.top, 'status', '--porcelain'), git(worktree!.top, 'log', '-1', '--format=%s')]).toEqual(['', 'The work']);
    } else expect([result.state, ...places], `step ${at}`).toEqual(['open', BEFORE, BEFORE]);
    store.close();
    return result.state;
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'accepted']));
});

test('a fault at any step leaves both as they were, or both done', { timeout: 120_000 }, async () => {
  reset(homes[0]!);
  const count = await acceptIn(homes[0]!);
  expect(placesIn(homes[0]!)).toEqual([AFTER, AFTER]);
  const ends = await forAll(count, async (home, index) => {
    const at = index + 1;
    reset(home);
    await acceptIn(home, at);
    const { store, results } = open(home);
    await results.start();
    const [first, second] = placesIn(home);
    expect(second, `step ${at}`).toEqual(first);
    expect([BEFORE, AFTER]).toContainEqual(first);
    const { state } = resultIn(store);
    expect(state, `step ${at}`).toBe(first!.count === 2 ? 'accepted' : 'open');
    store.close();
    return state;
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'accepted']));
});

test('when the user changed a file after the crash, it goes back in both, or says which one has it', { timeout: 120_000 }, async () => {
  const ends = await forAll(crashes, async (home, at) => {
    reset(home, `${home}-crash-${at}`);
    const file = join(home, 'web/a.txt');
    const theirs = `${readFileSync(file, 'utf8')}the user\n`;
    writeFileSync(file, theirs);
    const { store, results } = open(home);
    await results.start();
    expect(readFileSync(file, 'utf8'), `step ${at}`).toBe(theirs);
    const { state, repositories, problem } = resultIn(store);
    const counts = NAMES.map((name) => Number(git(join(home, name), 'rev-list', '--count', 'main')));
    expect(repositories.map(({ accepted }) => (accepted ? 2 : 1)), `step ${at}: ${state}`).toEqual(counts);
    if (state === 'partly-accepted') {
      expect(problem!.message).toContain('a.txt changed since then');
      expect(counts).toEqual([2, 1]);
    } else expect(counts[0], `step ${at}: ${state}`).toBe(counts[1]);
    // The user takes their change back, and accepts the rest.
    writeFileSync(file, counts[1] === 2 ? NEW : OLD);
    if (state !== 'accepted') await results.accept(idOf(resultIn(store)));
    expect(resultIn(store).state, `step ${at}`).toBe('accepted');
    expect(placesIn(home), `step ${at}: ${state}`).toEqual([AFTER, AFTER]);
    expect(store.jobs()).toEqual([]);
    store.close();
    return state;
  });
  expect(new Set(ends)).toEqual(new Set(['open', 'partly-accepted', 'accepted']));
});
