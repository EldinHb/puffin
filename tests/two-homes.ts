import { execFileSync } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { step, withFaults } from './steps.ts';
import type { Chat, Item, ResultItem, Turn } from '../src/protocol/index.ts';
import { identityOf } from '../src/engine/kept.ts';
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
  const copies = new Worktrees(store, join(home, 'copies'), join(home, 'data/kept'));
  return { store, copies, results: new Results(store, copies) };
};
export const resultIn = (store: Store) => store.lastItems('c').find((item): item is ResultItem => item.kind === 'result')!;
export const idOf = ({ chatId, turnId, id }: Item) => ({ chatId, turnId, itemId: id });

/** What the agent does in each copy. */
const agentWork = (copy: string) => {
  writeFileSync(join(copy, 'a.txt'), NEW);
  writeFileSync(join(copy, 'new.txt'), 'new\n');
  rmSync(join(copy, 'gone.txt'));
};

/** Two repositories with work of the agent in each, and a user who is in the middle of something. */
async function makeHome(home: string, { more, work }: { more: Record<string, string>; work: (copy: string) => void }) {
  mkdirSync(join(home, 'data'), { recursive: true, mode: 0o700 });
  const store = new Store(join(home, 'data'));
  const copies = new Worktrees(store, join(home, 'copies'), join(home, 'data/kept'));
  const repositories: Chat['repositories'] = [];
  for (const name of NAMES) {
    const folder = join(home, name);
    mkdirSync(folder);
    git(folder, 'init', '-q');
    for (const [file, text] of Object.entries({ 'a.txt': OLD, 'gone.txt': 'x\n', 'mine.txt': 'x\n', ...more })) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      writeFileSync(join(folder, file), text);
    }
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
    agentWork(worktree!.folder);
    work(worktree!.folder);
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
  // The folders in it are other ones now, and the records know them by their number on the disk.
  const store = new Store(join(home, 'data'));
  for (const { id } of store.snapshot().chats) {
    const chat = store.chat(id)!;
    store.putChat({ ...chat, repositories: chat.repositories.map((one) => (one.worktree ? { ...one, worktree: { ...one.worktree, identity: identityOf(one.worktree.top) ?? '' } } : one)) });
  }
  for (const job of store.jobs()) {
    if (job.kind === 'accept') store.putJob({ ...job, takes: job.takes.map((take) => ({ ...take, at: take.at && { ...take.at, identities: (take.at.places ?? []).map((one) => identityOf(one)!) } })) });
    if (job.kind === 'remove') store.putJob({ ...job, identity: identityOf(job.top) ?? '' });
  }
  store.close();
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
  let hasFailed = false; // Then the others stop too, before the next test takes their homes.
  const all = await Promise.allSettled(homes.map(async (home, first) => {
    for (let one = first; one < count && !hasFailed; one += homes.length) ends.push(await work(home, one).catch((error: unknown) => {
      hasFailed = true;
      throw error;
    }));
  }));
  for (const one of all) if (one.status === 'rejected') throw one.reason;
  return ends;
}

/** Calls this in a test file. `prepare` is for what the tests in it need besides, and `extra` for files that the projects have besides, and what the agent does with them. */
export function useHomes(prepare = async () => {}, count = 8, extra: Parameters<typeof makeHome>[1] = { more: {}, work: () => {} }) {
  beforeAll(async () => {
    room = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-steps-')));
    vi.spyOn(console, 'error').mockReturnValue(); // Every fault here is ours.
    vi.stubEnv('HOME', room);
    vi.stubEnv('XDG_CONFIG_HOME', '');
    writeFileSync(join(room, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n[maintenance]\n\tauto = false\n');
    homes = Array.from({ length: count }, (_, index) => join(room, `home-${index}`));
    await Promise.all(homes.map((home) => makeHome(home, extra)));
    await prepare();
  }, 240_000);
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(room, { recursive: true, force: true, maxRetries: 5 });
  }, 240_000);
}
