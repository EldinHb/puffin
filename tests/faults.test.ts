import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, onTestFinished, test } from 'vitest';
import { endEngine, watch } from '../src/app/engine-process.ts';
import { Chats } from '../src/engine/chats.ts';
import { rescue, TABLES } from '../src/engine/rescue.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { Store } from '../src/engine/store.ts';
import { AgentMessage, Task, type Chat } from '../src/protocol/index.ts';
import { openDataFolder } from '../src/system/data-folder.ts';
import { exitCodeFor, explained, startProblem } from '../src/system/problems.ts';
import { aChat, aProject, aRepository, aTurn } from './records.ts';
import { agentThat, eventually, folder, online, openTrusted, start, startChat, stop, TestClient, until } from './engine-client.ts';

// What the user hears when something outside Puffin is wrong: files, the disk, the database, the connection.

const made: string[] = [];
function dataFolder() {
  made.push(realpathSync.native(mkdtempSync(join(tmpdir(), 'puffin-faults-'))));
  return made.at(-1)!;
}
afterEach(() => {
  for (const one of made.splice(0)) rmSync(one, { recursive: true });
});

// ---- Files ----

test('a folder that Puffin may not read is named, with the permission and what to do', async () => {
  const closed = join(realpathSync.native(folder), 'closed');
  mkdirSync(closed);
  const client = await online();
  for (const mode of [0o000, 0o444, 0o311]) {
    chmodSync(closed, mode);
    const reply = await client.request('addProject', { folder: closed });
    expect(reply).toMatchObject({ ok: false, problem: { code: 'no-access', message: expect.stringContaining(closed) as string, fix: expect.stringContaining('chmod u+rx') as string } });
  }
  chmodSync(closed, 0o700);
  expect((await client.request('addProject', { folder: closed })).ok).toBe(true);
});

test('a project that cannot be read any more fails with the reason, and does not keep the engine from starting', async () => {
  const project = join(realpathSync.native(folder), 'project');
  mkdirSync(project);
  const client = await online();
  const projectId = await openTrusted(client, project);
  const untrusted = join(realpathSync.native(folder), 'untrusted');
  mkdirSync(untrusted);
  await client.ask('addProject', { folder: untrusted });
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Hi' });
  await until(client, chatId, 'Done');
  chmodSync(project, 0o000);
  chmodSync(untrusted, 0o000);
  try {
    await client.ask('sendMessage', { chatId, text: 'Again' });
    await eventually(() => expect(client.chat(chatId).turns.at(-1)).toMatchObject({ state: 'failed', problem: { code: 'no-access', message: expect.stringContaining(project) as string } }));
    client.close();
    stop();
    await start();
    await online();
  } finally {
    chmodSync(project, 0o700);
    chmodSync(untrusted, 0o700);
  }
});

test('other errors of files say what is wrong, and not that Puffin is at fault', async () => {
  const client = await online();
  const file = join(folder, 'file.txt');
  writeFileSync(file, '');
  const problem = async (path: string) => {
    const reply = await client.request('addProject', { folder: path });
    return reply.ok ? null : [reply.problem.code, reply.problem.message];
  };
  expect(await problem(join(folder, 'gone'))).toEqual(['folder-missing', expect.stringContaining('gone')]);
  expect(await problem(file)).toEqual(['folder-missing', expect.stringContaining('not a folder')]);
  expect(await problem(join(folder, 'n'.repeat(300)))).toEqual(['invalid', expect.stringContaining('too long')]);
  const code = (error: object) => (explained(Object.assign(new Error('secret'), error)) as { problem?: { code: string; message: string } }).problem;
  expect(code({ code: 'ENOSPC', path: '/x' })).toMatchObject({ code: 'disk-full' });
  expect(code({ code: 'ERR_SQLITE_ERROR', errcode: 13 })).toMatchObject({ code: 'disk-full' });
  expect(code({ code: 'EROFS', path: '/x' })).toMatchObject({ code: 'no-access' });
  expect(code({ code: 'ENOENT', path: 'git', syscall: 'spawn git' })).toBeUndefined();
  expect(JSON.stringify(code({ code: 'EACCES', path: '/x' }))).not.toContain('secret');
});

test('a data folder that cannot be written is refused, and the exit code tells the app why', () => {
  const data = dataFolder();
  chmodSync(data, 0o500);
  const why = (() => {
    try {
      openDataFolder(data);
    } catch (error) {
      return error;
    }
  })();
  chmodSync(data, 0o700);
  expect(startProblem(exitCodeFor(why), data)).toMatchObject({ code: 'no-access', message: expect.stringContaining(data) as string });
  expect(startProblem(1, data)).toBeNull();
});

test('when nothing can be stored for a while, the engine lives on and the turn ends with the reason', async () => {
  stop();
  let go = () => {};
  const isReady = new Promise<void>((resolve) => (go = resolve));
  await start(0, agentThat(async ({ signal }, events) => {
    events.text('t', 'first');
    await isReady;
    events.text('t', ' second');
    await once(signal, 'abort');
  }));
  const client = await online();
  const chatId = await startChat(client, 'Hi');
  await eventually(() => expect(client.texts(chatId)).toContain('first'));
  const other = new DatabaseSync(join(folder, 'puffin.db'));
  other.exec('begin immediate');
  go();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(client.chat(chatId).turns.at(-1)!.state).toBe('working');
  other.exec('rollback');
  other.close();
  await eventually(() => expect(client.chat(chatId).turns.at(-1)).toMatchObject({ state: 'failed', problem: { code: 'internal' } }));
  expect(client.texts(chatId)).toContain('first second');
});

// ---- A message is carried out once ----

test('a message that is sent again with the same number is carried out once, also after a restart', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const first = { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Hi', messageId: 'first' };
  const { chatId } = await client.ask('startChat', first);
  expect(await client.ask('startChat', first)).toEqual({ chatId });
  await until(client, chatId, 'Done');
  for (let count = 0; count < 2; count++) await client.ask('sendMessage', { chatId, text: 'Once', messageId: 'second' });
  await until(client, chatId, 'Done');
  client.close();
  stop();
  await start();
  const later = await online();
  await later.ask('sendMessage', { chatId, text: 'Once', messageId: 'second' });
  expect(await later.ask('startChat', first)).toEqual({ chatId });
  await later.ask('loadChat', { chatId });
  expect(later.texts(chatId).filter((text) => text === 'Once')).toHaveLength(1);
  expect(later.state.chats.size).toBe(1);
});

test('a refused message is not remembered as sent', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hi');
  await until(client, chatId, 'Done');
  await client.ask('removeChat', { chatId });
  expect((await client.request('sendMessage', { chatId, text: 'Later', messageId: 'm' })).ok).toBe(false);
  await client.ask('restoreChat', { chatId });
  await client.ask('sendMessage', { chatId, text: 'Later', messageId: 'm' });
  await eventually(() => expect(client.texts(chatId)).toContain('Later'));
});

test('a chat that is brought back while the copies of another old one go keeps its own', async () => {
  const store = new Store(mkdtempSync(join(folder, 'old-')));
  onTestFinished(() => store.close());
  store.putProject(aProject('p'));
  for (const id of ['first', 'second']) store.putChat(aChat(id, 'p', { worksInFolder: false, removedAt: 1 }));
  const removed: string[] = [];
  const chats: Chats = new Chats(store, Object.assign(new ScriptedCopies(0), {
    remove: ({ id }: Chat) => {
      removed.push(id);
      if (id === 'first') chats.restoreChat('second');
      return Promise.resolve();
    },
  }));
  await chats.purge();
  expect(removed).toEqual(['first']);
  expect(store.snapshot().chats.map(({ id }) => id)).toEqual(['second']);
});

test('the engine gives a sign of life while an agent works', async () => {
  const client = await online();
  await startChat(client, 'long');
  client.write({ type: 'ping' });
  await eventually(() => expect(client.messages).toContainEqual({ type: 'pong' }));
  expect(client.isClosed).toBe(false);
  expect(new TestClient().isClosed).toBe(false);
});

test('an engine that stands still is noticed within seconds, and one that is busy is not taken for it', async () => {
  const program = (work: string) => {
    const home = { folder: dataFolder(), socketPath: '', key: '', agent: 'fake' as const };
    home.socketPath = join(home.folder, 'engine.sock');
    const script = join(home.folder, 'engine.js');
    writeFileSync(script, work);
    const engine = spawn(process.execPath, [script, home.socketPath], { stdio: 'ignore' });
    writeFileSync(join(home.folder, 'engine.pid'), String(engine.pid));
    const heard: boolean[] = [];
    let asked = 0;
    const life = watch(home, () => asked++, (isStuck) => heard.push(isStuck));
    return { home, engine, heard, life, asked: () => asked };
  };
  const still = program('setInterval(() => {}, 1e6)');
  const busy = program('for (;;);');
  try {
    await eventually(() => expect(still.heard).toEqual([true]));
    expect(still.asked()).toBe(1);
    still.life.sign();
    expect(still.heard).toEqual([true, false]);
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(busy.heard).toEqual([]);
    await endEngine(still.home, still.engine.pid!);
    await eventually(() => expect(still.engine.signalCode).toBe('SIGKILL'));
    // The number of a process that is not our engine is left alone.
    await endEngine({ ...busy.home, socketPath: '/another/engine.sock' }, busy.engine.pid!);
    expect(busy.engine.signalCode).toBeNull();
  } finally {
    for (const { engine, life } of [still, busy]) {
      life.stop();
      engine.kill('SIGKILL');
    }
  }
});

// ---- A damaged database ----

function filled(data: string, chats: number) {
  const store = new Store(data);
  store.write(() => {
    store.putRepository(aRepository('p', { trustedAt: 5 }));
    store.putProject(aProject('p'));
    store.setTrust('p', 'digest');
    for (let count = 0; count < chats; count++) {
      const id = `chat-${count}`;
      store.putChat(aChat(id, 'p'));
      store.putTurn(aTurn(`${id}-t`, id));
      for (let number = 1; number <= 5; number++) store.putItem({ id: `${id}-${number}`, chatId: id, turnId: `${id}-t`, number, createdAt: 1, kind: 'text', from: 'agent', text: `text ${number} `.repeat(60) });
    }
    store.setSession('chat-0', 'session');
    store.startNewHistory(); // So that nothing is there twice.
  });
  store.close();
}

/** The pages of the file that hold rows of a table. */
function pagesOf(data: string, table: string): { pages: number[]; size: number } {
  const db = new DatabaseSync(join(data, 'puffin.db'));
  const size = Number(db.prepare('pragma page_size').get()!.page_size);
  const file = readFileSync(join(data, 'puffin.db'));
  const root = Number(db.prepare('select rootpage from sqlite_master where name = ?').get(table)!.rootpage);
  db.close();
  const walk = (page: number): number[] => {
    const at = (page - 1) * size + (page === 1 ? 100 : 0);
    if (file[at] !== 5) return [page]; // A leaf.
    const count = file.readUInt16BE(at + 3);
    const cells = Array.from({ length: count }, (_, index) => file.readUInt32BE((page - 1) * size + file.readUInt16BE(at + 12 + index * 2)));
    return [...cells, file.readUInt32BE(at + 8)].flatMap(walk);
  };
  return { pages: walk(root), size };
}

function spoil(data: string, page: number, size: number) {
  const file = openSync(join(data, 'puffin.db'), 'r+');
  writeSync(file, Buffer.alloc(size, 0xee), 0, size, (page - 1) * size);
  closeSync(file);
}

const isDamaged = expect.objectContaining({ problem: expect.objectContaining({ code: 'data-damaged' }) as unknown }) as Error;

test('a damaged database is told, its file is kept, and the chats that can be read are saved', () => {
  const data = dataFolder();
  filled(data, 40);
  const { pages, size } = pagesOf(data, 'item');
  expect(pages.length).toBeGreaterThan(10);
  spoil(data, pages[5]!, size);
  const before = readFileSync(join(data, 'puffin.db'));
  expect(() => new Store(data)).toThrow(isDamaged);

  const { chats, isComplete, keptAs } = rescue(data);
  expect({ chats, isComplete }).toEqual({ chats: 40, isComplete: false });
  expect(readFileSync(keptAs)).toEqual(before);
  const store = new Store(data);
  const items = store.snapshot().chats.flatMap(({ id }) => store.items(id));
  expect(items.length).toBeGreaterThan(180); // Of 200: one page is gone, before and after it all is there.
  expect(items.length).toBeLessThan(200);
  expect(store.items('chat-39')).toHaveLength(5);
  expect(store.session('chat-0')).toBe('session');
  expect(store.repository('p')).toMatchObject({ trustedAt: 5 });
  expect(store.trust('p')).toBe('digest');
  // A window that followed the old one must not think that it is up to date.
  expect(store.changesSince(1)).toBeNull();
  expect(store.lastSeq()).toBeGreaterThan(1e12);
  store.close();
  expect(readdirSync(data).filter((name) => name.startsWith('rescue'))).toEqual([]);
});

test('a file that is no database at all is kept too, and Puffin says that nothing was saved', () => {
  const data = dataFolder();
  writeFileSync(join(data, 'puffin.db'), 'not a database '.repeat(1000));
  expect(() => new Store(data)).toThrow(isDamaged);
  const first = rescue(data, new Date(0));
  expect(first).toMatchObject({ chats: 0, isComplete: false });
  expect(readFileSync(first.keptAs, 'utf8')).toContain('not a database');
  new Store(data).close();
  // A second time in the same second does not overwrite it.
  writeFileSync(join(data, 'puffin.db'), 'again '.repeat(1000));
  expect(rescue(data, new Date(0)).keptAs).not.toBe(first.keptAs);
  expect(readFileSync(first.keptAs, 'utf8')).toContain('not a database');
});

test('a record that makes no sense is damage too, and trust is asked again when it is not sure', () => {
  const data = dataFolder();
  filled(data, 2);
  const db = new DatabaseSync(join(data, 'puffin.db'));
  db.exec(`insert into picture values ('kept', 'chat-0', 'data:x'), ('lost', 'chat-1', 'data:x'); update chat set body = '{"id":"chat-1"}' where id = 'chat-1'; delete from trust`);
  db.close();
  expect(() => new Store(data)).toThrow(isDamaged);
  expect(rescue(data)).toMatchObject({ chats: 1, isComplete: false });
  const store = new Store(data);
  expect(store.repository('p')).toMatchObject({ trustedAt: null });
  expect([store.picture('kept')?.data, store.picture('lost')]).toEqual(['data:x', null]);
  store.close();
});

test('a rescue that was cut off before its last step is finished at the next start', () => {
  const data = dataFolder();
  filled(data, 1);
  const { keptAs } = rescue(data);
  rmSync(keptAs);
  writeFileSync(join(data, 'puffin-rescued.db'), readFileSync(join(data, 'puffin.db')));
  rmSync(join(data, 'puffin.db'));
  const store = new Store(data);
  expect(store.snapshot().chats).toHaveLength(1);
  store.close();
  expect(existsSync(join(data, 'puffin-rescued.db'))).toBe(false);
  expect(statSync(join(data, 'puffin.db')).size).toBeGreaterThan(0);
});

// ---- A team in a damaged database ----

const aTask = (number: number, more: Partial<Task> = {}): Task =>
  Task.parse({ id: `task-${number}`, chatId: 'lead', number, title: `Task ${number}`, text: 'Do it.', workerId: 'worker', after: [], isReview: false, createdAt: number, startedAt: 1, question: null, handedInAt: null, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null, ...more });
const aMessage = (number: number): AgentMessage =>
  AgentMessage.parse({ id: `message-${number}`, chatId: 'lead', number, createdAt: 1, from: null, to: ['worker'], taskId: null, kind: 'message', text: `words ${number}`, needsAnswer: false, waitingFor: ['worker'] });

/** A team at work with a finished task and one that is not, and what else happens to its database. */
function rescuedTeam(harm: (db: DatabaseSync, data: string) => void, state: 'working' | 'stopped' | 'done' = 'working') {
  const data = dataFolder();
  let store = new Store(data);
  const worktree = { folder: '/copies/worker/p', top: '/copies/worker/p', branch: 'b', target: 'main', uncommitted: 0, isReady: true };
  store.write(() => {
    store.putRepository(aRepository('p'));
    store.putProject(aProject('p'));
    store.putChat(aChat('lead', 'p', { team: { itemId: 'plan', state, problem: null, messages: 3 } }));
    store.putChat(aChat('worker', 'p', { title: 'Backend', worksInFolder: false, repositories: [{ repositoryId: 'p', access: 'change', worktree }], lead: { chatId: 'lead', itemId: 'plan', name: 'Backend', isReviewer: false, taskId: 'task-2' } } as unknown as Partial<Chat>));
    for (const task of [aTask(1, { handedInAt: 2, takenInAt: 3 }), aTask(2), aTask(3, { startedAt: null })]) store.putTask(task);
    for (const number of [1, 2, 3]) store.putMessage(aMessage(number));
    store.startNewHistory();
  });
  store.close();
  const db = new DatabaseSync(join(data, 'puffin.db'));
  harm(db, data);
  db.close();
  const { chats, isComplete } = rescue(data);
  store = new Store(data);
  onTestFinished(() => store.close());
  return { store, chats, isComplete, team: store.chat('lead')?.team };
}

test('a rescue knows every table that the store has', () => {
  const data = dataFolder();
  new Store(data).close();
  const db = new DatabaseSync(join(data, 'puffin.db'));
  const there = db.prepare(`select name from sqlite_master where type = 'table' and name not like 'sqlite_%'`).all().map(({ name }) => String(name));
  db.close();
  // Add a new one to TABLES in rescue.ts, and save there what is in it.
  expect([...TABLES].sort()).toEqual(there.sort());
});

test('a rescue keeps the tasks and messages of a team, with its workers in their order', () => {
  const { store, chats, isComplete, team } = rescuedTeam(() => {});
  expect({ chats, isComplete, state: team!.state }).toEqual({ chats: 1, isComplete: true, state: 'working' });
  expect(store.tasks('lead')).toEqual([aTask(1, { handedInAt: 2, takenInAt: 3 }), aTask(2), aTask(3, { startedAt: null })]);
  expect(store.messages('lead')).toEqual([1, 2, 3].map(aMessage));
  expect(store.workers('lead').map(({ id }) => id)).toEqual(['worker']);
  expect(store.brokenTeam('plan')).toBeNull();
});

test('what a record of a team was is also taken from the history of changes', () => {
  const change = { type: 'task', task: aTask(3, { title: 'From the history' }) };
  const { store } = rescuedTeam((db) => {
    db.prepare('insert into change (body) values (?)').run(JSON.stringify(change));
    db.exec(`update task set body = '{"chatId":"lead"}' where id = 'task-3'`);
  });
  expect(store.tasks('lead').map(({ title }) => title)).toEqual(['Task 1', 'Task 2', 'From the history']);
  expect(store.brokenTeam('plan')).toBeNull();
});

test.each([
  ['a task makes no sense', (db: DatabaseSync) => db.exec(`update task set body = '{"chatId":"lead"}' where id = 'task-3'`)],
  ['a task is gone', (db: DatabaseSync) => db.exec(`delete from task where id = 'task-2'`)],
  ['all tasks are gone', (db: DatabaseSync) => db.exec('delete from task')],
  ['the last message is gone', (db: DatabaseSync) => db.exec(`delete from agentMessage where id = 'message-3'`)],
  ['the page with the tasks cannot be read', (_: DatabaseSync, data: string) => {
    const { pages, size } = pagesOf(data, 'task');
    spoil(data, pages[0]!, size);
  }],
])('when %s, the team is stopped and says where its copies are', (_, harm) => {
  const { store, isComplete, team } = rescuedTeam(harm);
  expect(isComplete).toBe(false);
  expect(team).toMatchObject({ state: 'stopped', problem: { code: 'agent-failed', message: expect.stringContaining('Backend: /copies/worker/p') as unknown } });
  expect(store.brokenTeam('plan')).toEqual(team!.problem);
  // An earlier version only marked it.
  store.setSetting('broken-team plan', '');
  expect(store.brokenTeam('plan')).toMatchObject({ code: 'agent-failed', message: expect.stringContaining('could not be read') as unknown });
});

test('of a team that was done, a lost task is only told as a loss', () => {
  const { isComplete, team } = rescuedTeam((db) => db.exec(`update task set body = '{"chatId":"lead"}' where id = 'task-2'`), 'done');
  expect({ isComplete, team }).toMatchObject({ isComplete: false, team: { state: 'done', problem: null } });
});
