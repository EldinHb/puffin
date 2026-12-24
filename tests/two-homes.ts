import { execFileSync } from 'node:child_process';
import { constants, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { step, withFaults } from './steps.ts';
import type { Chat, Item, ResultItem, Turn } from '../src/protocol/index.ts';
import { openRepository } from '../src/engine/repositories.ts';
import { Results } from '../src/engine/results.ts';
import { Store } from '../src/engine/store.ts';
import { Worktrees } from '../src/engine/worktrees.ts';

// One Accept for two repositories that breaks off, at every step of it. Each home is a computer of
// its own, so that a few can go side by side.

export const NAMES = ['api', 'web'];
export const OLD = 'one\n';
export const NEW = 'one\nwork\n';
let room: string;
export let homes: string[];

export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
export function clone(from: string, to: string) {
  cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE, preserveTimestamps: true });
  // Accept tells files apart by their number on the disk, and a copy has other numbers.
  for (const name of NAMES) {
    const [before, now] = [from, to].map((home) => join(home, name, '.git')) as [string, string];
    for (const room of ['puffin-accept', 'puffin-accept-done']) {
      const inode = (path: string) => statSync(path, { throwIfNoEntry: false })?.ino;
      const mark = inode(join(before, room, 'lock'));
      if (mark !== undefined && mark === inode(join(before, 'index.lock'))) {
        rmSync(join(now, 'index.lock'));
        linkSync(join(now, room, 'lock'), join(now, 'index.lock'));
      }
      const list = join(room, 'list');
      if (!existsSync(join(before, list))) continue;
      const listed = JSON.parse(readFileSync(join(before, list), 'utf8') || '[]') as { path: string; number: number; mark: { size: number; mtimeMs: number; ino: number } | null }[];
      for (const { path, number, mark } of listed) {
        const place = [join(room, 'old', String(number)), join('..', path)].find((one) => mark && lstatSync(join(before, one), { throwIfNoEntry: false })?.ino === mark.ino);
        if (!mark || !place) continue;
        const { ino, mtimeMs } = lstatSync(join(now, place));
        Object.assign(mark, { ino, mtimeMs });
      }
      writeFileSync(join(now, list), JSON.stringify(listed));
    }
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

export const open = (home: string) => {
  const store = new FaultyStore(join(home, 'data'));
  return { store, results: new Results(store, new Worktrees(store, join(home, 'copies'))) };
};
export const resultIn = (store: Store) => store.lastItems('c').find((item): item is ResultItem => item.kind === 'result')!;
export const idOf = ({ chatId, turnId, id }: Item) => ({ chatId, turnId, itemId: id });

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
    const worktree = { ...(await copies.create(chat, store.repository(repositoryId)!, new AbortController().signal)), isReady: true };
    chat = { ...chat, repositories: chat.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, worktree } : one)) };
    store.putChat(chat);
  }
  await copies.begin(chat, turn);
  for (const { worktree } of chat.repositories) {
    writeFileSync(join(worktree!.folder, 'a.txt'), NEW);
    writeFileSync(join(worktree!.folder, 'new.txt'), 'new\n');
    rmSync(join(worktree!.folder, 'gone.txt'));
  }
  await new Results(store, copies).show(turn, new Map(), (item) => store.putItem({ id: 'r', chatId: 'c', turnId: 't', number: 1, createdAt: 1, ...item }));
  store.close();
  clone(home, `${home}-as-it-was`);
}

/** Per repository: whether all of the work is there, or nothing. Anything between fails. */
export function placesIn(home: string) {
  return NAMES.map((name) => {
    const folder = join(home, name);
    const read = (file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), 'utf8') : null);
    const count = Number(git(folder, 'rev-list', '--count', 'main'));
    expect([read('mine.txt'), read('staged.txt'), git(folder, 'diff', '--cached', '--name-only')], name).toEqual(['mine\n', 'mine\n', 'staged.txt']);
    expect(existsSync(join(folder, '.git/index.lock'))).toBe(false);
    return { count, files: [read('a.txt'), read('new.txt'), read('gone.txt')] };
  });
}
export const BEFORE = { count: 1, files: [OLD, null, 'x\n'] };
export const AFTER = { count: 2, files: [NEW, 'new\n', null] };

export const reset = (home: string, from = `${home}-as-it-was`) => {
  rmSync(home, { recursive: true, force: true });
  clone(from, home);
};

/** Accepts, and counts the steps. With a number it breaks off there, once. */
export async function acceptIn(home: string, at = Infinity, onStep?: (store: Store) => void) {
  const { store, results } = open(home);
  const item = resultIn(store);
  const { faults } = await withFaults({ at, isCrash: false, onStep: () => onStep?.(store) }, () => results.accept(idOf(item)).catch(() => {}));
  store.close();
  return faults.count;
}

/** Does this for 0 up to the count, on all homes at once. */
export async function forAll(count: number, work: (home: string, one: number) => Promise<string>) {
  const ends: string[] = [];
  await Promise.all(homes.map(async (home, first) => {
    for (let one = first; one < count; one += homes.length) ends.push(await work(home, one));
  }));
  return ends;
}

/** Calls this in a test file. `prepare` is for what the tests in it need besides. */
export function useHomes(prepare = async () => {}) {
  beforeAll(async () => {
    room = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-steps-')));
    vi.spyOn(console, 'error').mockReturnValue(); // Every fault here is ours.
    vi.stubEnv('HOME', room);
    vi.stubEnv('XDG_CONFIG_HOME', '');
    writeFileSync(join(room, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
    homes = Array.from({ length: 8 }, (_, index) => join(room, `home-${index}`));
    await Promise.all(homes.map(makeHome));
    await prepare();
  }, 240_000);
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(room, { recursive: true, force: true, maxRetries: 5 });
  }, 240_000);
}
