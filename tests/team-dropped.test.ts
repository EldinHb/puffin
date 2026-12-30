import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { withFaults } from './steps.ts';
import { aChat, aTurn } from './records.ts';
import { clone, git, open } from './two-homes.ts';
import { identityOf } from '../src/engine/kept.ts';
import { openRepository } from '../src/engine/repositories.ts';
import { Task, type Chat } from '../src/protocol/index.ts';

// A worker did something for a task that the lead dropped. Before anything else happens in its copy that is out of
// it, and what it did for its other tasks is there, whatever the order was.

let room: string;
let home: string;
let all: ReturnType<typeof open>;
const chat = (id: 'lead' | 'worker') => all.store.chat(id)!;
const folder = (id: 'lead' | 'worker') => chat(id).repositories[0]!.worktree!.folder;
const task = (id: string) => all.store.task(id)!;
const LINES = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
/** The long file with some lines changed. */
const text = (changed: Record<number, string> = {}) => `${LINES.map((line, index) => changed[index + 1] ?? line).join('\n')}\n`;
const put = (files: Record<string, string>, id: 'lead' | 'worker' = 'worker') => {
  for (const [name, content] of Object.entries(files)) writeFileSync(join(folder(id), name), content);
};
const files = (id: 'lead' | 'worker' = 'worker') => Object.fromEntries(readdirSync(folder(id)).filter((name) => name !== '.git').sort().map((name) => [name, readFileSync(join(folder(id), name), 'utf8')]));
const steps = () => all.store.items('worker').flatMap((item) => (item.kind === 'step' ? [`${item.title}. ${item.about ?? ''}`] : []));
/** What is kept of the worker's copy, by name. */
const kept = async () => Object.assign({}, ...(await all.copies.kept()).filter(({ kind }) => kind === 'brought-back').map(({ place }) => Object.fromEntries(readdirSync(place).map((name) => [name, readFileSync(join(place, name), 'utf8')])))) as Record<string, string>;

let dropped: string[];
/** As Teams does it: before a turn, and when a task is handed in. */
const goTo = (id: string | null) => all.copies.startTask(chat('worker'), chat('lead'), id === null ? null : task(id), dropped);
let ofDropped: string[];
async function handIn(id: string) {
  const { clashes, ofDropped: left } = await all.copies.bringUp(chat('worker'), chat('lead'), task(id), false, dropped);
  ofDropped = left;
  if (!clashes.length) expect(await all.copies.takeIn(chat('lead'), chat('worker'), task(id))).toMatchObject({ isTaken: true });
  all.store.removeJob(`take-${id}`);
  return clashes;
}
const leadChanges = async (changed: Record<string, string>) => {
  put(changed, 'lead');
  await all.copies.finish(chat('lead'), all.store.lastTurn('lead')!);
};

beforeAll(async () => {
  room = realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-dropped-')));
  vi.stubEnv('HOME', room);
  vi.stubEnv('XDG_CONFIG_HOME', '');
  writeFileSync(join(room, '.gitconfig'), '[user]\n\tname = Ada\n\temail = ada@example.com\n[init]\n\tdefaultBranch = main\n');
  home = join(room, 'home');
  mkdirSync(join(home, 'data'), { recursive: true, mode: 0o700 });
  const garden = join(home, 'garden');
  mkdirSync(garden);
  git(garden, 'init', '-q');
  writeFileSync(join(garden, 'long.txt'), text());
  git(garden, 'add', '.');
  git(garden, 'commit', '-qm', 'start');
  all = open(home);
  const { store, copies } = all;
  const repositories: Chat['repositories'] = [{ repositoryId: (await openRepository(store, garden)).id, access: 'change', worktree: null }];
  store.putProject({ id: 'p', name: 'garden', createdAt: 1, repositories: [{ repositoryId: repositories[0]!.repositoryId, access: 'change' }], notes: null, studio: null });
  store.putChat(aChat('lead', 'p', { repositories, worksInFolder: false }));
  store.putChat(aChat('worker', 'p', { repositories, worksInFolder: false, lead: { chatId: 'lead', itemId: 'card', name: 'Worker', isReviewer: false, taskId: null } }));
  for (const [index, id] of ['first', 'second', 'third'].entries()) store.putTask(Task.parse({ id, chatId: 'lead', workerId: 'worker', number: index + 1, title: id, text: id, after: [], isReview: false, createdAt: 1, startedAt: index + 1, question: null, handedInAt: null, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null }));
  for (const id of ['lead', 'worker'] as const) {
    store.putTurn(aTurn(`turn-${id}`, id));
    const { repositoryId } = repositories[0]!;
    const worktree = { ...(await copies.create(chat(id), store.repository(repositoryId)!, new AbortController().signal)), isReady: true };
    store.putChat({ ...chat(id), repositories: [{ ...chat(id).repositories[0]!, worktree }] });
    await copies.begin(chat(id), store.lastTurn(id)!);
  }
  store.close();
  clone(home, `${home}-new`);
}, 120_000);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(room, { recursive: true, force: true, maxRetries: 5 });
});
function reset() {
  rmSync(home, { recursive: true, force: true });
  clone(`${home}-new`, home);
  all = open(home);
  // The folders in it are other ones now.
  for (const id of ['lead', 'worker'] as const) all.store.putChat({ ...chat(id), repositories: chat(id).repositories.map((one) => ({ ...one, worktree: { ...one.worktree!, identity: identityOf(one.worktree!.top) ?? '' } })) });
  dropped = [];
}
beforeEach(reset);
afterEach(() => all.store.close());

test('an earlier task that comes back has its own work, also in a file that both changed, and nothing of the dropped one', async () => {
  await goTo('first');
  put({ 'one.txt': 'one\n', 'long.txt': text({ 1: 'first' }) });
  expect(await handIn('first')).toEqual([]);
  await goTo('second');
  put({ 'wrong.txt': 'wrong\n', 'one.txt': 'one\nwrong\n', 'long.txt': text({ 1: 'first', 9: 'wrong' }) });
  dropped = ['second'];
  await leadChanges({ 'lead.txt': 'lead\n' });
  expect(await goTo('first')).toEqual([]);
  const now = { 'lead.txt': 'lead\n', 'long.txt': text({ 1: 'first' }), 'one.txt': 'one\n' };
  expect(files()).toEqual(now);
  expect(await kept()).toEqual({ 'wrong.txt': 'wrong\n', 'one.txt': 'one\nwrong\n', 'long.txt': text({ 1: 'first', 9: 'wrong' }) });
  expect(steps()).toEqual([expect.stringMatching(/^Keep what was done for the dropped task\. .*wrong\.txt is in/)]);
  // Once is enough: what it does from now on stays.
  put({ 'wrong.txt': 'right\n' });
  await goTo('first');
  expect(await handIn('first')).toEqual([]);
  expect(files('lead')).toEqual({ ...now, 'wrong.txt': 'right\n' });
});

test('work that was not taken in yet stays, also when it went on between two turns for the dropped task', async () => {
  await goTo('first');
  put({ 'one.txt': 'one\n' });
  await goTo('second');
  put({ 'wrong.txt': 'wrong\n', 'long.txt': text({ 9: 'wrong' }) });
  await leadChanges({ 'long.txt': text({ 5: 'lead' }) });
  await goTo('first');
  put({ 'one.txt': 'one\nmore\n', 'long.txt': readFileSync(join(folder('worker'), 'long.txt'), 'utf8').replace('line 1\n', 'first\n') });
  await goTo('second');
  put({ 'worse.txt': 'worse\n' });
  dropped = ['second'];
  expect(await goTo('third')).toEqual([]);
  expect(files()).toEqual({ 'one.txt': 'one\nmore\n', 'long.txt': text({ 1: 'first', 5: 'lead' }) });
  expect(Object.keys(await kept()).sort()).toEqual(['long.txt', 'worse.txt', 'wrong.txt']);
});

test('two dropped tasks go together, also one before and one after the task that stays', async () => {
  await goTo('second');
  put({ 'wrong.txt': 'wrong\n' });
  await goTo('first');
  put({ 'one.txt': 'one\n' });
  await goTo('third');
  put({ 'worse.txt': 'worse\n' });
  dropped = ['second', 'third'];
  expect(await goTo('first')).toEqual([]);
  expect(files()).toEqual({ 'long.txt': text(), 'one.txt': 'one\n' });
  expect(await kept()).toEqual({ 'wrong.txt': 'wrong\n', 'worse.txt': 'worse\n' });
});

test('one dropped after the other, with a turn in between that is for no task', async () => {
  await goTo('second');
  put({ 'wrong.txt': 'wrong\n' });
  await goTo('third');
  put({ 'worse.txt': 'worse\n' });
  dropped = ['third'];
  await goTo(null);
  expect(files()).toEqual({ 'long.txt': text(), 'wrong.txt': 'wrong\n' });
  put({ 'note.txt': 'note\n' });
  dropped = ['third', 'second'];
  await goTo('first');
  expect(files()).toEqual({ 'long.txt': text(), 'note.txt': 'note\n' });
  expect(await kept()).toEqual({ 'wrong.txt': 'wrong\n', 'worse.txt': 'worse\n' });
});

test('what others brought while it was at the dropped task stays, also when that was handed in and came back', async () => {
  await goTo('first');
  put({ 'one.txt': 'one\n' });
  await goTo('second');
  put({ 'long.txt': text({ 5: 'wrong' }) });
  await leadChanges({ 'long.txt': text({ 5: 'lead', 11: 'lead' }) });
  expect(await handIn('second')).toEqual(['long.txt']);
  expect(ofDropped).toEqual([]);
  dropped = ['second'];
  expect(await goTo('first')).toEqual([]);
  expect(files()).toEqual({ 'one.txt': 'one\n', 'long.txt': text({ 5: 'lead', 11: 'lead' }) });
  expect(await handIn('first')).toEqual([]);
  expect(files('lead')).toEqual(files());
});

test('a task that was handed in with the dropped one in the same copy comes in without that', async () => {
  await goTo('second');
  put({ 'wrong.txt': 'wrong\n' });
  await goTo('first');
  put({ 'one.txt': 'one\n' });
  dropped = ['second'];
  expect(await handIn('first')).toEqual([]);
  expect(files('lead')).toEqual({ 'long.txt': text(), 'one.txt': 'one\n' });
  expect(files()).toEqual(files('lead'));
  expect(await kept()).toEqual({ 'wrong.txt': 'wrong\n' });
});

test('when both changed the same lines it has both, says so, and does not hand it in like that', async () => {
  await goTo('second');
  put({ 'long.txt': text({ 5: 'wrong' }), 'wrong.txt': 'wrong\n' });
  await goTo('first');
  put({ 'long.txt': text({ 5: 'wrong, and first' }) });
  dropped = ['second'];
  expect(await goTo('first')).toEqual(['long.txt']);
  expect(files()['long.txt']).toMatch(/<{7}[^]*line 5[^]*={7}[^]*wrong, and first[^]*>{7}/);
  expect(existsSync(join(folder('worker'), 'wrong.txt'))).toBe(false);
  expect((await kept())['long.txt']).toBe(text({ 5: 'wrong, and first' }));
  expect(steps()).toContainEqual(expect.stringMatching(/^Leave work of the dropped task in the copy\. .*long\.txt/));
  expect(await handIn('first')).toEqual(['long.txt']);
  expect(ofDropped).toEqual(['long.txt']);
  put({ 'long.txt': text({ 5: 'first' }) });
  expect(await handIn('first')).toEqual([]);
  expect(files('lead')).toEqual({ 'long.txt': text({ 5: 'first' }) });
});

test('taken out at a hand-in, it tells apart what the dropped task left and what others changed', async () => {
  await leadChanges({ 'other.txt': 'start\n' });
  await goTo('second');
  put({ 'long.txt': text({ 5: 'wrong' }), 'wrong.txt': 'wrong\n' });
  await goTo('first');
  put({ 'long.txt': text({ 5: 'wrong, and first' }), 'other.txt': 'first\n' });
  await leadChanges({ 'other.txt': 'lead\n' });
  dropped = ['second'];
  expect((await handIn('first')).sort()).toEqual(['long.txt', 'other.txt']);
  expect(ofDropped).toEqual(['long.txt']);
  const told = steps();
  expect(told).toHaveLength(2);
  expect(told[0]).toMatch(/^Keep what was done for the dropped task\. .*They were for a task that your agent dropped/);
  expect(told[1]).toMatch(/^Leave work of the dropped task in the copy\. .*long\.txt/);
  expect(told[1]).not.toContain('other.txt');
  // Handed in again with nothing solved, it is still known where each came from.
  expect((await handIn('first')).sort()).toEqual(['long.txt', 'other.txt']);
  expect(ofDropped).toEqual(['long.txt']);
  put({ 'long.txt': text({ 5: 'first' }), 'other.txt': 'lead\nfirst\n' });
  expect(await handIn('first')).toEqual([]);
  expect(files('lead')).toEqual({ 'long.txt': text({ 5: 'first' }), 'other.txt': 'lead\nfirst\n' });
});

/** The first step, one in the middle, one late and the last, and with PUFFIN_EVERY_STEP=1 all of them. */
const chosenOf = (count: number) => (process.env.PUFFIN_EVERY_STEP ? Array.from({ length: count }, (_, step) => step + 1) : [1, count >> 1, (count * 3) >> 2, count]);
test.each([true, false])('broken off at any step, the next try has the same end and what was dropped is kept (a crash: %s)', { timeout: 1_800_000 }, async (isCrash) => {
  const errors = vi.spyOn(console, 'error').mockReturnValue();
  /** Up to the next try, which is broken off there. */
  const toTheStep = async () => {
    reset();
    await goTo('first');
    put({ 'one.txt': 'one\n' });
    await goTo('second');
    put({ 'wrong.txt': 'wrong\n', 'long.txt': text({ 9: 'wrong' }) });
    dropped = ['second'];
  };
  await toTheStep();
  const count = (await withFaults({ isCrash, mayMiss: true }, () => goTo('first'))).faults.count;
  expect(count).toBeGreaterThan(20);
  for (const at of chosenOf(count)) {
    // What the last try left open. The one after the loop is closed with the test.
    all.store.close();
    await toTheStep();
    await withFaults({ at, isCrash, mayMiss: true }, () => goTo('first').catch(() => null));
    if (isCrash) {
      all.store.close();
      all = open(home);
      await all.copies.recover();
    }
    await goTo('first');
    expect(files(), `step ${at}`).toEqual({ 'long.txt': text(), 'one.txt': 'one\n' });
    expect(await kept(), `step ${at}`).toMatchObject({ 'wrong.txt': 'wrong\n', 'long.txt': text({ 9: 'wrong' }) });
    expect(all.store.jobs()).toEqual([]);
  }
  errors.mockRestore();
});
