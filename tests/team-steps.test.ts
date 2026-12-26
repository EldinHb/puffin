import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { withFaults } from './steps.ts';
import { aChat, aTurn } from './records.ts';
import { clone, git, open } from './two-homes.ts';
import { wholeOf } from './whole-of.ts';
import { identityOf } from '../src/engine/kept.ts';
import { openRepository } from '../src/engine/repositories.ts';
import { Task, type Chat } from '../src/protocol/index.ts';

// The work of a worker goes to the lead in two repositories, and breaks off at every step of it: the lead has
// all of the task or nothing, and what Puffin wrote down says the same.

const NAMES = ['api', 'web'];
let room: string;
let homes: string[];
type Home = ReturnType<typeof open>;

const lead = ({ store }: Home) => store.chat('lead')!;
const worker = ({ store }: Home) => store.chat('worker')!;
const task = ({ store }: Home): Task => store.task('task')!;
const read = (folder: string, file: string) => (existsSync(join(folder, file)) ? readFileSync(join(folder, file), 'utf8') : null);
const filesOf = (chat: Chat) => chat.repositories.map(({ worktree }) => ['a.txt', 'new.txt', 'gone.txt', 'lead.txt', 'tested.txt'].map((file) => read(worktree!.folder, file)));
const OLD = Array(2).fill(['one\ntwo\n', null, 'x\n', 'lead\n', null]);
const NEW = Array(2).fill(['one\ntwo\nwork\n', 'new\n', null, 'lead\n', null]);
/** What the worker has before it gets the work of the lead. */
const OWN = Array(2).fill(['one\ntwo\nwork\n', 'new\n', null, null, null]);
const TAKEN = { isTaken: true, changed: [] };
const users = (home: string) => NAMES.map((name) => wholeOf(join(home, name)));

async function makeHome(home: string) {
  mkdirSync(join(home, 'data'), { recursive: true, mode: 0o700 });
  const all = open(home);
  const { store, copies } = all;
  const repositories: Chat['repositories'] = [];
  for (const name of NAMES) {
    const folder = join(home, name);
    mkdirSync(folder);
    git(folder, 'init', '-q');
    for (const [file, text] of Object.entries({ 'a.txt': 'one\ntwo\n', 'gone.txt': 'x\n' })) writeFileSync(join(folder, file), text);
    git(folder, 'add', '.');
    git(folder, 'commit', '-qm', 'start');
    writeFileSync(join(folder, 'mine.txt'), 'of the user\n');
    repositories.push({ repositoryId: (await openRepository(store, folder)).id, access: 'change', worktree: null });
  }
  store.putProject({ id: 'p', name: 'both', createdAt: 1, repositories: repositories.map(({ repositoryId, access }) => ({ repositoryId, access })), notes: null, studio: null });
  store.putChat(aChat('lead', 'p', { repositories, worksInFolder: false }));
  store.putChat(aChat('worker', 'p', { repositories, worksInFolder: false, lead: { chatId: 'lead', itemId: 'card', name: 'Worker', isReviewer: false, taskId: 'task' } }));
  store.putTask(Task.parse({ id: 'task', chatId: 'lead', workerId: 'worker', number: 1, title: 'Work', text: 'Work', after: [], isReview: false, createdAt: 1, startedAt: 1, question: null, handedInAt: 2, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null }));
  for (const id of ['lead', 'worker']) {
    store.putTurn(aTurn(`turn-${id}`, id));
    for (const { repositoryId } of repositories) {
      const worktree = { ...(await copies.create(store.chat(id)!, store.repository(repositoryId)!, new AbortController().signal)), isReady: true };
      const chat = store.chat(id)!;
      store.putChat({ ...chat, repositories: chat.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, worktree } : one)) });
    }
    if (id === 'worker') await copies.startTask(worker(all), lead(all), task(all), []);
    await copies.begin(store.chat(id)!, store.lastTurn(id)!);
  }
  for (const { worktree } of worker(all).repositories) {
    writeFileSync(join(worktree!.folder, 'a.txt'), 'one\ntwo\nwork\n');
    writeFileSync(join(worktree!.folder, 'new.txt'), 'new\n');
    rmSync(join(worktree!.folder, 'gone.txt'));
  }
  // The lead got this only after the worker began.
  for (const { worktree } of lead(all).repositories) writeFileSync(join(worktree!.folder, 'lead.txt'), 'lead\n');
  await copies.finish(lead(all), store.lastTurn('lead')!);
  store.close();
  clone(home, `${home}-before`);
  const again = open(home);
  await bring(again);
  again.store.close();
  clone(home, `${home}-brought`);
}

/** As Teams does it: the lead's work comes to the worker, and tests run there. */
async function bring(all: Home) {
  const found = await all.copies.bringUp(worker(all), lead(all), task(all), false, []);
  await all.copies.beforeTests(worker(all), task(all));
  for (const { worktree } of worker(all).repositories) writeFileSync(join(worktree!.folder, 'tested.txt'), 'left behind\n');
  return found;
}

function reset(home: string, state: 'before' | 'brought') {
  rmSync(home, { recursive: true, force: true });
  clone(`${home}-${state}`, home);
  // The folders in it are other ones now.
  const { store } = open(home);
  for (const id of ['lead', 'worker']) {
    const chat = store.chat(id)!;
    store.putChat({ ...chat, repositories: chat.repositories.map((one) => ({ ...one, worktree: { ...one.worktree!, identity: identityOf(one.worktree!.top) ?? '' } })) });
  }
  store.close();
}

const steps = { bring: 0, take: 0 };
beforeAll(async () => {
  room = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-team-')));
  vi.spyOn(console, 'error').mockReturnValue(); // Every fault here is ours.
  vi.stubEnv('HOME', room);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  writeFileSync(join(room, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
  homes = Array.from({ length: 4 }, (_, index) => join(room, `home-${index}`));
  await Promise.all(homes.map(makeHome));
  const home = homes[0]!;
  const before = users(home);
  for (const what of ['bring', 'take'] as const) {
    reset(home, what === 'bring' ? 'before' : 'brought');
    const all = open(home);
    const { faults, result } = await withFaults({}, (): Promise<unknown> => (what === 'bring' ? bring(all) : all.copies.takeIn(lead(all), worker(all), task(all))));
    steps[what] = faults.count;
    if (what === 'bring') expect(result).toMatchObject({ clashes: [], changes: [{ files: [{}, {}, {}] }, { files: [{}, {}, {}] }] });
    else expect([result, filesOf(lead(all)), filesOf(worker(all))]).toEqual([TAKEN, NEW, NEW]);
    all.store.close();
  }
  expect(users(home)).toEqual(before);
  expect(steps.take).toBeGreaterThan(20);
}, 240_000);
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(room, { recursive: true, force: true, maxRetries: 5 });
}, 60_000);

/** Each with its own time: a busy computer makes all of it slow. */
const PARTS = 4;
/** Every fifth step, and with PUFFIN_EVERY_STEP=1 all of them, which takes a long time. */
const EVERY = process.env.PUFFIN_EVERY_STEP ? 1 : 5;
async function forEach(count: number, part: number, work: (home: string, at: number) => Promise<string>) {
  const ends: string[] = [];
  await Promise.all(homes.map(async (home, first) => {
    for (let index = first; (index * PARTS + part) * EVERY < count; index += homes.length) ends.push(await work(home, (index * PARTS + part) * EVERY + 1));
  }));
  return new Set(ends);
}

for (const part of Array.from({ length: PARTS }, (_, index) => index)) for (const isCrash of [true, false]) {
  const how = isCrash ? 'a crash' : 'a fault';
  test(`after ${how} at any step of taking in, the lead has all of it or nothing, and the task can say which, part ${part}`, { timeout: 1_800_000 }, async () => {
    const ends = await forEach(steps.take, part, async (home, at) => {
      reset(home, 'brought');
      const before = users(home);
      let all = open(home);
      const { result } = await withFaults({ at, isCrash }, () => all.copies.takeIn(lead(all), worker(all), task(all)).catch(() => null));
      if (isCrash) {
        all.store.close();
        all = open(home);
        await all.copies.recover();
      }
      // Before anyone works in the lead's copy, or looks at it.
      await all.copies.finishJoins('lead');
      const isDone = all.store.jobs().some((job) => job.kind === 'join' && job.taskId === 'task' && job.isDone);
      expect(filesOf(lead(all)), `step ${at}`).toEqual(isDone ? NEW : OLD);
      if (result) expect(isDone).toBe(true);
      if (!isDone) expect(await all.copies.takeIn(lead(all), worker(all), task(all)), `step ${at}`).toEqual(TAKEN);
      expect([filesOf(lead(all)), filesOf(worker(all))], `step ${at}`).toEqual([NEW, NEW]);
      expect(all.store.jobs().filter((job) => job.kind !== 'join' || !job.isDone)).toEqual([]);
      expect(users(home)).toEqual(before);
      all.store.close();
      return isDone ? 'in' : 'not in';
    });
    if (EVERY === 1) expect(ends).toEqual(new Set(['in', 'not in']));
  });

  test(`after ${how} at any step before that, nothing of the worker is lost, and the lead has nothing of it, part ${part}`, { timeout: 1_800_000 }, async () => {
    await forEach(steps.bring, part, async (home, at) => {
      reset(home, 'before');
      let all = open(home);
      await withFaults({ at, isCrash }, () => bring(all).catch(() => null));
      if (isCrash) {
        all.store.close();
        all = open(home);
        await all.copies.recover();
      }
      await all.copies.finishJoins('worker');
      expect(filesOf(lead(all)), `step ${at}`).toEqual(OLD);
      const now = filesOf(worker(all)).map((files) => files.slice(0, 3));
      expect(now, `step ${at}`).toEqual(OWN.map((files: unknown[]) => files.slice(0, 3)));
      expect(await bring(all), `step ${at}`).toMatchObject({ clashes: [], changes: [{ files: [{}, {}, {}] }, { files: [{}, {}, {}] }] });
      expect(await all.copies.takeIn(lead(all), worker(all), task(all))).toEqual(TAKEN);
      expect(filesOf(lead(all)), `step ${at}`).toEqual(NEW);
      all.store.close();
      return '';
    });
  });
}

test('when the lead has something else by then, nothing is taken in, and the next time has both', { timeout: 300_000 }, async () => {
  reset(homes[0]!, 'brought');
  const all = open(homes[0]!);
  const folder = lead(all).repositories[1]!.worktree!.folder;
  writeFileSync(join(folder, 'later.txt'), 'later\n');
  expect(await all.copies.takeIn(lead(all), worker(all), task(all))).toEqual({ isTaken: false, changed: ['later.txt'] });
  expect(filesOf(lead(all))).toEqual(OLD);
  await bring(all);
  expect(await all.copies.takeIn(lead(all), worker(all), task(all))).toEqual(TAKEN);
  expect([filesOf(lead(all)), read(folder, 'later.txt')]).toEqual([NEW, 'later\n']);
  all.store.close();
});
