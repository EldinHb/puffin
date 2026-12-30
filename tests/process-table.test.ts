import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { identify, ProcessTree } from '../src/engine/leftovers.ts';
import { Store } from '../src/engine/store.ts';
import { processes, type Listed } from '../src/platform/index.ts';
import { folder, online, start, stop } from './engine-client.ts';

// What the engine writes down of the processes of a turn, and how the next engine gets rid of it. A turn once left two
// million of them, and then Puffin did not start.

const children: ChildProcess[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const one of children.splice(0)) one.kill('SIGKILL');
});

function sleeper() {
  const child = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  children.push(child);
  return identify(child.pid!)!;
}

/** A turn of which the computer tells what the test says. Nothing is really ended. */
function turn() {
  const store = new Store(mkdtempSync(join(folder, 'turn-')));
  const leader = sleeper();
  let all: Listed[] = [{ ...leader, parent: 1 }];
  vi.spyOn(processes, 'list').mockImplementation(() => Promise.resolve(all));
  const ended = vi.spyOn(processes, 'end').mockImplementation((groups, pids) => void (all = all.filter(({ pid, group }) => !groups.includes(group) && !pids.includes(pid))));
  const tree = new ProcessTree(store, leader.pid);
  /** With a number that no process of this computer has. */
  const one = (pid: number, parent = leader.pid, more: Partial<Listed> = {}): Listed => ({ pid, parent, group: leader.pid, started: leader.started, program: 'node', ...more });
  return {
    store, tree, leader, one, ended,
    look: (...others: Listed[]) => {
      all = [{ ...leader, parent: 1 }, ...others];
      return tree.lookNow();
    },
    lookWithoutLeader: (...others: Listed[]) => {
      all = others;
      return tree.lookNow();
    },
    written: () => store.processes().map(({ pid }) => pid - (pid >= FIRST ? FIRST : 0)).sort((a, b) => a - b),
  };
}
const FIRST = 10_000_000;

test('while a turn runs, only what is there is written down, however much came and went', async () => {
  const { store, tree, leader, one, look, written } = turn();
  await look(one(FIRST));
  for (let round = 1; round <= 30; round++) {
    const at = FIRST + round * 100;
    await look(one(FIRST), ...Array.from({ length: 50 }, (_, n) => one(at + n)), ...Array.from({ length: 20 }, (_, n) => one(at + 50 + n, leader.pid, { isOver: true, program: '<defunct>' })));
    expect(store.processes()).toHaveLength(52); // With the agent and the one that stays.
  }
  await look(one(FIRST));
  expect(written()).toEqual([0, leader.pid].sort((a, b) => a - b));
  // In memory neither.
  const { known, origins } = tree as unknown as Record<'known' | 'origins', Map<number, unknown>>;
  expect([known.size, origins.size]).toEqual([2, 2]);
  await tree.end();
  expect(store.processes()).toEqual([]);
  store.close();
});

test('the one that a group is named after stays written down for as long as something is in it', async () => {
  const { store, tree, leader, one, look, written } = turn();
  const [boss, member] = [one(FIRST + 1, leader.pid, { group: FIRST + 1 }), one(FIRST + 2, FIRST + 1, { group: FIRST + 1 })];
  await look(boss, member);
  await look({ ...boss, isOver: true }, { ...member, parent: 1 });
  expect(written()).toContain(1);
  await look({ ...member, parent: 1 });
  expect(written()).toEqual(expect.arrayContaining([1, 2]));
  // What comes in the group later is found through it.
  await look({ ...member, parent: 1 }, one(FIRST + 3, 1, { group: FIRST + 1 }));
  expect(written()).toContain(3);
  await look();
  expect(written()).toEqual([leader.pid]);
  await tree.end();
  store.close();
});

test('one that was over before anybody saw it is written down when its group goes on', async () => {
  const { store, tree, leader, one, look, written } = turn();
  await look(one(FIRST + 1, leader.pid, { group: FIRST + 1, isOver: true }), one(FIRST + 2, 1, { group: FIRST + 1 }));
  expect(written()).toEqual(expect.arrayContaining([1, 2]));
  await tree.end();
  store.close();
});

test('the agent itself stays written down until the turn ends, because the next engine finds the rest by its mark', async () => {
  const { store, tree, leader, one, lookWithoutLeader, look, written } = turn();
  await look(one(FIRST + 1, leader.pid, { group: FIRST + 1 }));
  await lookWithoutLeader(one(FIRST + 1, 1, { group: FIRST + 1 }));
  await lookWithoutLeader();
  expect(written()).toEqual([leader.pid]);
  await tree.end();
  expect(store.processes()).toEqual([]);
  store.close();
});

test('a server stays after the turn, also when all that led from its command to it is gone', async () => {
  const { store, tree, leader, one, look, written, ended } = turn();
  const [shell, script] = [one(FIRST + 1), one(FIRST + 2, FIRST + 1)];
  const server = one(FIRST + 3, FIRST + 2, { group: FIRST + 3 });
  // The command is over before the next look, so only the shell that began in it leads to it.
  const early = new Date(Date.parse(leader.started) - 60_000).toISOString();
  const commands = [{ since: 0, until: Date.parse(early) }];
  shell.started = early;
  await look(shell, script);
  await look(script, server);
  await look({ ...server, parent: 1 }, one(FIRST + 1)); // The number of the shell is used again, by something that no command began.
  expect(await tree.leave(commands)).toBe(true);
  expect(tree.stayed().map(([pid]) => pid - FIRST)).toEqual([3]);
  expect(written()).toEqual([3]);
  expect(ended.mock.calls.flatMap(([groups, pids]) => [...groups, ...pids])).not.toContain(FIRST + 3);
  // Afterwards it is the same: what it starts and ends does not pile up.
  const later = Array.from({ length: 5 }, (_, n) => one(FIRST + 10 + n, FIRST + 3, { group: FIRST + 3 }));
  for (const each of later) expect(tree.follow([server, each]).map(({ pid }) => pid - FIRST)).toEqual([3, each.pid - FIRST]);
  expect(store.processes()).toHaveLength(2);
  tree.follow([]);
  expect(store.processes()).toEqual([]);
  store.close();
});

test('when nothing goes on after a turn, nothing of it stays written down', async () => {
  const { store, tree, one, look, lookWithoutLeader } = turn();
  await look(one(FIRST + 1), one(FIRST + 2, FIRST + 1));
  await lookWithoutLeader(one(FIRST + 1, 1)); // The agent has ended, as after most turns.
  expect(await tree.leave([])).toBe(false);
  expect(store.processes()).toEqual([]);
  store.close();
});

test('a number that is used again leaves nothing of the one before', async () => {
  const { store, tree, leader, one, look } = turn();
  const again = new Date(Date.parse(leader.started) + 60_000).toISOString();
  const rows = () => store.processes().filter(({ pid }) => pid === FIRST).map(({ started }) => started);
  await look(one(FIRST));
  await look(one(FIRST, leader.pid, { started: again }));
  expect(rows()).toEqual([again]);
  await look({ ...one(FIRST, 1, { started: leader.started }), group: FIRST }); // Now it is of somebody else.
  expect(rows()).toEqual([]);
  await tree.end();
  store.close();
});

// ---- A table that is huge already ----

/** As many as there were, under numbers that go round, just as those of the system. */
function fill(place: string, count: number) {
  const db = new DatabaseSync(join(place, 'puffin.db'));
  db.prepare(`
    with recursive n(at) as (select 0 union all select at + 1 from n where at + 1 < ?)
    insert into process (pid, "group", started, program, mark)
    select 2 + at % 98959, 2 + at % 98959, strftime('%Y-%m-%dT%H:%M:%S.000Z', 1700000000 + at, 'unixepoch'), '(node)', case when at % 70000 = 0 then 'gone-' || at end from n`).run(count);
  db.close();
}

test('an engine starts within seconds when two million are written down, and ends only what is really of the one before', { timeout: 120_000 }, async () => {
  stop();
  fill(folder, 2_000_000);
  const [ours, other] = [sleeper(), sleeper()];
  const store = new Store(folder);
  store.addProcess(ours);
  store.addProcess({ ...other, started: '2020-01-01T00:00:00.000Z' });
  store.close();
  const began = Date.now();
  await start();
  const took = Date.now() - began;
  await online();
  expect(identify(ours.pid)?.program).not.toBe('sleep');
  expect(identify(other.pid)).toEqual(other);
  stop();
  const after = new Store(folder);
  expect(after.processes()).toEqual([]);
  after.close();
  await start();
  expect(took).toBeLessThan(15_000); // One or two seconds on a quiet computer. One by one it was two minutes.
});

test('an engine that breaks off in the middle of that loses nothing of what still runs', async () => {
  stop();
  fill(folder, 200_000);
  const ours = [sleeper(), sleeper(), sleeper()];
  const store = new Store(folder);
  ours.forEach((one) => store.addProcess(one));
  const all = () => store.processes().length;
  const before = all();
  const engine = spawn('node', ['--experimental-transform-types', '--no-warnings', '--input-type=module', '-e', `
    import { forgetGone } from ${JSON.stringify(join(import.meta.dirname, '../src/engine/leftovers.ts'))};
    import { Store } from ${JSON.stringify(join(import.meta.dirname, '../src/engine/store.ts'))};
    const store = new Store(${JSON.stringify(folder)});
    const add = store.addProcess.bind(store);
    store.addProcess = (one) => (add(one), ${JSON.stringify(ours[1]!.pid)} === one.pid && process.kill(process.pid, 'SIGKILL'));
    await forgetGone(store);`], { stdio: 'ignore' });
  expect(await once(engine, 'exit')).toEqual([null, 'SIGKILL']);
  expect(all()).toBe(before);
  store.close();
  await start();
  await vi.waitFor(() => expect(ours.map(({ pid }) => identify(pid)?.program === 'sleep')).toEqual([false, false, false]));
});

test('without a list of what runs, nothing is forgotten', async () => {
  const { forgetGone } = await import('../src/engine/leftovers.ts');
  const store = new Store(mkdtempSync(join(folder, 'list-')));
  store.addProcess({ pid: FIRST, group: FIRST, started: 'x', program: 'node' });
  vi.spyOn(processes, 'list').mockResolvedValue([]);
  await forgetGone(store);
  expect(store.processes()).toHaveLength(1);
  store.close();
});
