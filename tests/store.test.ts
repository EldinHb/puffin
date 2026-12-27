import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Store } from '../src/engine/store.ts';
import { Task, type NumberedChange, type TextItem } from '../src/protocol/index.ts';
import { aChat, aProject } from './records.ts';

const DAY = 24 * 60 * 60 * 1000;
let folder: string;
let store: Store;
const project = (id: string) => aProject(id);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-'));
  store = new Store(folder);
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true });
});

function reopen() {
  store.close();
  store = new Store(folder);
}

test('records and the numbering of changes survive a restart', () => {
  store.putProject(project('one'));
  store.putProject({ ...project('one'), name: 'New name' });
  reopen();
  expect(store.snapshot().projects).toEqual([{ ...project('one'), name: 'New name' }]);
  expect(store.lastSeq()).toBe(2);
  store.putProject(project('two'));
  expect(store.lastSeq()).toBe(3);
});

test('streamed text is added to the stored item', () => {
  const item: TextItem = {
    id: 'i', chatId: 'c', turnId: 't', number: 1, createdAt: 1, kind: 'text', from: 'agent', text: 'Say “',
  };
  store.putItem(item);
  store.appendText('c', 'i', 'hé\n"');
  store.appendText('c', 'i', '👋');
  reopen();
  expect(store.item('i')).toEqual({ ...item, text: 'Say “hé\n"👋' });
});

test('changes are announced after the whole write is stored, and not when it fails', () => {
  const seen: NumberedChange[] = [];
  store.onChange = (change) => seen.push(change);
  store.write(() => {
    store.putProject(project('one'));
    store.putProject(project('two'));
    expect(seen).toEqual([]);
  });
  expect(seen.map((change) => change.seq)).toEqual([1, 2]);

  expect(() =>
    store.write(() => {
      store.putProject(project('three'));
      throw new Error('no');
    }),
  ).toThrow('no');
  expect(seen).toHaveLength(2);
  expect(store.project('three')).toBeUndefined();
});

test('a client gets the changes it missed, or null when they are gone', () => {
  for (const id of ['one', 'two', 'three']) store.putProject(project(id));
  expect(store.changesSince(1)!.map((change) => change.seq)).toEqual([2, 3]);
  expect(store.changesSince(3)).toEqual([]);
  expect(store.changesSince(4)).toBeNull();

  const agent = { id: 'a', name: 'a', models: [], defaultModelId: null, modes: [], defaultModeId: null, problem: null, warnings: [], takesMessages: true };
  store.write(() => {
    for (let count = 0; count < 11_000; count++) store.announce({ type: 'agent', agent });
  });
  expect(store.changesSince(1)).toBeNull();
  expect(store.changesSince(store.lastSeq() - 5)).toHaveLength(5);
});

test('chats that were removed long ago are deleted, others stay', () => {
  const chat = (id: string, removedAt: number | null) => aChat(id, 'p', { removedAt });
  for (const one of [chat('old', 5), chat('recent', 50), chat('kept', null)]) store.putChat(one);
  store.purgeRemoved(10 + DAY);
  expect(['old', 'recent', 'kept'].map((id) => store.chat(id)?.id)).toEqual([undefined, 'recent', 'kept']);
  expect(store.snapshot().chats.map((one) => one.id)).toEqual(['kept']);
});

test('data of a newer version is refused, not damaged', () => {
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.exec('pragma user_version = 99');
  db.close();
  expect(() => new Store(folder)).toThrow('newer version');
});

test('when a write cannot begin, the next one works as usual', () => {
  const other = new DatabaseSync(join(folder, 'puffin.db'));
  other.exec('begin immediate');
  expect(() => store.putProject(project('one'))).toThrow('locked');
  other.exec('rollback');
  other.close();
  const seen: NumberedChange[] = [];
  store.onChange = (change) => seen.push(change);
  store.putProject(project('two'));
  expect(seen).toHaveLength(1);
  expect(() =>
    store.write(() => {
      store.putProject(project('three'));
      throw new Error('no');
    }),
  ).toThrow('no');
  expect(store.project('three')).toBeUndefined();
});

test('nothing of a deleted chat is left in the files, and a window that was away gets a snapshot', () => {
  const secret = 'the word PERSIMMON';
  store.putChat(aChat('c', 'p', { title: secret, removedAt: 5 }));
  store.putItem({ id: 'i', chatId: 'c', turnId: 't', number: 1, createdAt: 1, kind: 'text', from: 'user', text: secret });
  store.setPrompt('c', secret);
  store.putPicture('x', 'c', secret);
  store.putPicture('y', 'never', secret);
  store.purgeRemoved(10 + DAY);
  expect(store.changesSince(store.lastSeq() - 1)).toBeNull();
  expect(store.changesSince(store.lastSeq())).toEqual([]);
  store.close();
  for (const file of readdirSync(folder)) expect(readFileSync(join(folder, file), 'latin1'), file).not.toContain('PERSIMMON');
  store = new Store(folder);
});

test('settings that an earlier version stored in an approval are removed', () => {
  const ask = { chatId: 'c', turnId: 't', number: 1, createdAt: 1, kind: 'approval' as const, note: null, reason: null, helper: null, address: null, repositoryId: null, always: null, forProject: false, state: 'answered' as const, allowed: true };
  store.putItem({ ...ask, id: 'old', title: 'Trust this project’s Claude settings', detail: 'KEY=secret' });
  store.close();
  // Back to the version before.
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.exec(`drop table trust; drop table prompt; drop table received; drop table setting; drop table repository; drop index if exists resultOfChat; drop index if exists removedTurn; drop table checkpoint;
    drop table job; drop table sessionBefore; drop table task; drop table agentMessage; drop table picture; drop table outsidePlugin; drop table pluginVersion; drop index workerOfChat; alter table session drop column isEarlier;
    create table checkpoint (id text primary key, chatId text not null, repository text not null, body text not null) strict; pragma user_version = 2`);
  db.close();
  store = new Store(folder);
  expect(store.item('old')).toMatchObject({ detail: 'Not kept.' });
  expect(store.changesSince(0)).toBeNull();
});

test('chats lose the limit that all new ones had, and no question about it stays open', () => {
  const chats = [['default', 5], ['chosen', 8], ['near', 5.5], ['none', null]] as const;
  for (const [id, limit] of chats) {
    store.putChat(aChat(id, 'p', { limit }));
    store.putItem({ id: `of-${id}`, chatId: id, turnId: 't', number: 1, createdAt: 1, kind: 'limit', limit: limit ?? 1, used: 9, state: 'open', raisedTo: null });
  }
  store.close();
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.exec('alter table prompt drop column isOfUser; alter table sessionBefore drop column prompt; alter table sessionBefore drop column isOfUser; alter table process drop column mark; drop table task; drop table agentMessage; drop table picture; drop table outsidePlugin; drop table pluginVersion; drop index workerOfChat; pragma user_version = 8'); // As it was then.
  db.close();
  store = new Store(folder);
  expect(chats.map(([id]) => [store.chat(id)!.limit, store.item(`of-${id}`)])).toMatchObject([[null, { state: 'answered', raisedTo: null }], [8, { state: 'open' }], [5.5, { state: 'open' }], [null, { state: 'open' }]]);
  expect(store.changesSince(0)).toBeNull();
});

const NO_KEPT = 'alter table prompt drop column isOfUser; alter table sessionBefore drop column prompt; alter table sessionBefore drop column isOfUser;';
const NO_TEAMS = 'drop table task; drop table agentMessage; drop index workerOfChat;';
const NO_PICTURES = 'drop table picture;';
const NO_PLUGINS = 'drop table outsidePlugin; drop table pluginVersion;';
test.each([
  ['before all three', [NO_TEAMS, NO_PICTURES, NO_PLUGINS], 10],
  ['teams alone', [NO_PICTURES, NO_PLUGINS], 11],
  ['the browser alone', [NO_TEAMS, NO_PLUGINS], 11],
  ['the browser and plugins, without teams', [NO_TEAMS], 12],
  ['the browser and teams, without plugins', [NO_PLUGINS], 12],
  ['the branch with teams', [NO_PLUGINS], 13],
  ['the branch with plugins, before teams were there', [NO_TEAMS], 13],
  ['the branch with plugins', [], 14],
])('data from %s opens with everything in it, and can keep all three', (_, missing, version) => {
  store.putChat(aChat('c', 'p'));
  const task = Task.parse({ id: 'task', chatId: 'c', number: 1, title: 'Water', text: 'Do it.', workerId: 'w', after: [], isReview: false, createdAt: 1, startedAt: null, question: null, handedInAt: null, summary: null, check: null, changes: [], takenInAt: null, findings: [], reviewedAt: null, droppedAt: null });
  const [hasTeams, hasPictures] = [NO_TEAMS, NO_PICTURES].map((one) => !missing.includes(one));
  if (hasTeams) store.putTask(task);
  if (hasPictures) store.putPicture('x', 'c', 'data:');
  store.close();
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.exec(`${NO_KEPT} ${missing.join('')} pragma user_version = ${version}`);
  db.close();
  store = new Store(folder);
  expect(store.chat('c')).toBeDefined();
  if (hasTeams) expect(store.task('task')).toEqual(task);
  if (hasPictures) expect(store.picture('x')).toEqual({ chatId: 'c', data: 'data:' });
  store.putTask({ ...task, id: 'new' });
  store.putPicture('new', 'c', 'data:');
  reopen();
  expect([store.task('new')?.id, store.picture('new')?.chatId, store.outsidePlugins()]).toEqual(['new', 'c', []]);
});

test('data from before that was rewound: what the agent did not have is there again after the undo, and not before', () => {
  store.putChat(aChat('back', 'p', { rewoundAt: 5 }));
  store.putChat(aChat('c', 'p'));
  for (const id of ['back', 'c']) {
    store.setPrompt(id, `In blue, ${id}`);
    store.keepSession(id, id);
  }
  store.close();
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.exec(`${NO_KEPT} pragma user_version = 17`);
  db.close();
  store = new Store(folder);
  expect(['back', 'c'].map((id) => store.prompt(id))).toEqual([null, 'In blue, c']);
  store.bringPromptBack('back', 'back');
  expect(store.prompt('back')).toBe('In blue, back');
});
