import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { DATA_VERSION, Store } from '../src/engine/store.ts';
import { aRepository } from './records.ts';

// Databases as users have them, made by the app of that time.

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'puffin-'))));
afterEach(() => rmSync(folder, { recursive: true }));

function within<T>(use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  try {
    return use(db);
  } finally {
    db.close();
  }
}
const made = (version: number, also = '') => within((db) => db.exec(readFileSync(join(import.meta.dirname, 'databases', `v${version}.sql`), 'utf8') + also));
const names = () => within((db) => db.prepare(`select name from sqlite_schema where name not like 'sqlite_%' order by name`).all().map(({ name }) => String(name)));

const PICTURES = 'create table picture (id text primary key, chatId text not null, data text not null) strict;';
const TASKS = `create table task (id text primary key, body text not null, chatId text not null generated always as (body ->> 'chatId') stored) strict;`;

test.each([
  ['of 3622290', 10, '', ['said']],
  ['with a card about signing in', 11, '', ['said', 'card']],
  // These were never released. Only who built Puffin has them.
  ['of a test version with the browser', 10, `${PICTURES} pragma user_version = 11;`, ['said']],
  ['of a test version with teams', 10, `${TASKS} pragma user_version = 11;`, ['said']],
  ['of a test version with both', 10, `${PICTURES} ${TASKS} pragma user_version = 12;`, ['said']],
] as const)('a database %s opens with everything in it, and gets the same tables as a new one', (_, version, also, items) => {
  new Store(folder).close();
  const fresh = names();
  rmSync(join(folder, 'puffin.db'));
  made(version, also);
  const store = new Store(folder);
  expect(store.snapshot()).toMatchObject({ projects: [{ id: 'garden' }], repositories: [{ id: 'garden' }], chats: [{ id: 'chat' }], turns: [{ id: 'turn' }] });
  expect(store.items('chat').map(({ id }) => id)).toEqual(items);
  store.close();
  expect(names()).toEqual(fresh);
  expect(within((db) => db.prepare('pragma user_version').get()!.user_version)).toBe(DATA_VERSION);
});

test('the number that users get first comes before those of the browser and teams', () => {
  made(11);
  expect(names()).not.toContain('picture');
  new Store(folder).close();
  expect(names()).toEqual(expect.arrayContaining(['picture', 'task', 'agentMessage']));
});

test('what was allowed for a chat while a model judged in Auto is gone, and the rest stays, with the old data kept', () => {
  const allowed = (id: string, more = {}) => ({ id, agentId: 'fake', rule: id, rules: [id], allowedAt: 1, ...more });
  const store = new Store(folder);
  store.putRepository(aRepository('garden', { allowed: [allowed('first'), allowed('in-chat', { chatId: 'c' }), allowed('last')] }));
  store.putRepository(aRepository('shed', { allowed: [allowed('only-in-chat', { chatId: 'c' })] }));
  store.putRepository(aRepository('untouched'));
  store.close();
  within((db) => db.exec('pragma user_version = 30'));
  const again = new Store(folder);
  expect(again.repository('garden')!.allowed).toEqual([allowed('first'), allowed('last')]);
  expect(again.repository('shed')!.allowed).toEqual([]);
  expect(again.repository('untouched')).toEqual(aRepository('untouched'));
  again.close();
  expect(readdirSync(folder).some((name) => /^puffin-before-v\d+-.*\.db$/.test(name))).toBe(true);
});
