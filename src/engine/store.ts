import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AgentProcess } from './leftovers.ts';
import { Change, Chat, Item, Project, Turn, type Checkpoint, type NumberedChange, type Snapshot } from '../protocol/index.ts';

/** How many changes are kept for a window that lost its connection. Past that it gets a snapshot. */
const KEPT_CHANGES = 10_000;

// Each step brings the database one version further. Never edit a step that was released; add one.
// Records are JSON, checked by the schemas in the protocol, with columns only for what we search by.
const MIGRATIONS = [
  `
  create table project (id text primary key, body text not null) strict;
  create table chat (id text primary key, body text not null) strict;
  create table turn (
    id text primary key, body text not null,
    chatId text not null generated always as (body ->> 'chatId') stored,
    number integer not null generated always as (body ->> 'number') stored,
    unique (chatId, number)
  ) strict;
  create table item (
    id text primary key, body text not null,
    chatId text not null generated always as (body ->> 'chatId') stored,
    turnId text not null generated always as (body ->> 'turnId') stored,
    number integer not null generated always as (body ->> 'number') stored,
    unique (chatId, number)
  ) strict;
  create index itemOfTurn on item (turnId);
  create index openItem on item (body ->> 'state') where body ->> 'state' = 'open';
  create table change (seq integer primary key autoincrement, body text not null) strict;
  `,
  // Only the engine needs these: the agent's own session of a chat, the hidden commits, and the
  // processes that may still be there after a crash.
  `
  create table session (chatId text primary key, id text not null) strict;
  create table checkpoint (id text primary key, chatId text not null, repository text not null, body text not null) strict;
  create index checkpointOfChat on checkpoint (chatId);
  create table process (pid integer primary key, started text not null) strict;
  `,
];

type StoredKind = 'project' | 'chat' | 'turn' | 'item';

/** The database. Every write also adds the numbered change that windows follow. */
export class Store {
  /** Called for each change, after it is safely stored. */
  onChange: (change: NumberedChange) => void = () => {};

  private readonly db: DatabaseSync;
  /** Changes of the write that is going on. */
  private pending: NumberedChange[] | null = null;

  constructor(folder: string) {
    this.db = new DatabaseSync(join(folder, 'puffin.db'));
    this.db.exec('pragma journal_mode = wal; pragma synchronous = normal;');
    this.migrate();
  }

  /** False once the engine is stopping. Work that was still going on then has nowhere to write. */
  get isOpen(): boolean {
    return this.db.isOpen;
  }

  close() {
    this.db.close();
  }

  /** Everything written inside `work` is stored together, or not at all. */
  write<T>(work: () => T): T {
    if (this.pending) return work();
    const changes: NumberedChange[] = [];
    this.pending = changes;
    this.db.exec('begin immediate');
    let result: T;
    try {
      result = work();
      this.db.exec('commit');
    } catch (error) {
      this.db.exec('rollback');
      throw error;
    } finally {
      this.pending = null;
    }
    for (const change of changes) this.onChange(change);
    return result;
  }

  putProject(project: Project) {
    this.put('project', project, { type: 'project', project });
  }

  putChat(chat: Chat) {
    this.put('chat', chat, { type: 'chat', chat });
  }

  /** Stores the chat as removed. Windows drop it. */
  removeChat(chat: Chat) {
    this.put('chat', chat, { type: 'chat-removed', chatId: chat.id });
  }

  restoreChat(chat: Chat) {
    const last = this.lastTurn(chat.id);
    this.put('chat', chat, { type: 'chat-restored', chat, turns: last ? [last] : [] });
  }

  putTurn(turn: Turn) {
    this.put('turn', turn, { type: 'turn', turn });
  }

  putItem(item: Item) {
    this.put('item', item, { type: 'item', item });
  }

  appendText(chatId: string, itemId: string, text: string) {
    this.write(() => {
      this.db
        .prepare(`update item set body = json_set(body, '$.text', (body ->> 'text') || ?) where id = ?`)
        .run(text, itemId);
      this.announce({ type: 'text', chatId, itemId, text });
    });
  }

  /** Adds a change for something that is not stored itself. */
  announce(change: Change) {
    this.write(() => {
      const { lastInsertRowid } = this.db.prepare('insert into change (body) values (?)').run(JSON.stringify(change));
      const seq = Number(lastInsertRowid);
      if (seq % 1000 === 0) this.db.prepare('delete from change where seq <= ?').run(seq - KEPT_CHANGES);
      this.pending!.push({ seq, change });
    });
  }

  project(id: string): Project | undefined {
    return this.read(Project, 'from project where id = ?', id)[0];
  }

  projects(): Project[] {
    return this.read(Project, 'from project order by rowid');
  }

  projectIn(folder: string): Project | undefined {
    return this.read(Project, `from project where body ->> 'folder' = ?`, folder)[0];
  }

  chat(id: string): Chat | undefined {
    return this.read(Chat, 'from chat where id = ?', id)[0];
  }

  /** Deletes chats that were removed before this time, with everything in them. Returns their checkpoints. */
  purgeRemoved(before: number): { id: string; repository: string }[] {
    return this.write(() => {
      const old = this.db.prepare(`select id from chat where body ->> 'removedAt' < ?`).all(before);
      const checkpoints = old.flatMap(({ id }) => this.db.prepare('select id, repository from checkpoint where chatId = ?').all(id!));
      for (const { id } of old) {
        for (const table of ['item', 'turn', 'session', 'checkpoint']) this.db.prepare(`delete from ${table} where chatId = ?`).run(id!);
        this.db.prepare('delete from chat where id = ?').run(id!);
      }
      return checkpoints.map(({ id, repository }) => ({ id: String(id), repository: String(repository) }));
    });
  }

  session(chatId: string): string | null {
    const row = this.db.prepare('select id from session where chatId = ?').get(chatId);
    return row ? String(row.id) : null;
  }

  setSession(chatId: string, id: string | null) {
    if (id === null) this.db.prepare('delete from session where chatId = ?').run(chatId);
    else this.db.prepare('insert or replace into session (chatId, id) values (?, ?)').run(chatId, id);
  }

  addCheckpoint(checkpoint: Checkpoint, repository: string) {
    this.db
      .prepare('insert into checkpoint (id, chatId, repository, body) values (?, ?, ?, ?)')
      .run(checkpoint.id, checkpoint.chatId, repository, JSON.stringify(checkpoint));
  }

  processes(): AgentProcess[] {
    return this.db.prepare('select pid, started from process').all().map(({ pid, started }) => ({ pid: Number(pid), started: String(started) }));
  }

  addProcess({ pid, started }: AgentProcess) {
    this.db.prepare('insert or replace into process (pid, started) values (?, ?)').run(pid, started);
  }

  removeProcess(pid: number) {
    this.db.prepare('delete from process where pid = ?').run(pid);
  }

  item(id: string): Item | undefined {
    return this.read(Item, 'from item where id = ?', id)[0];
  }

  turns(chatId: string): Turn[] {
    return this.read(Turn, 'from turn where chatId = ? order by number', chatId);
  }

  lastTurn(chatId: string): Turn | undefined {
    return this.read(Turn, 'from turn where chatId = ? order by number desc limit 1', chatId)[0];
  }

  workingTurns(): Turn[] {
    return this.read(Turn, `from turn where body ->> 'state' = 'working'`);
  }

  items(chatId: string): Item[] {
    return this.read(Item, 'from item where chatId = ? order by number', chatId);
  }

  itemsOfTurn(turnId: string): Item[] {
    return this.read(Item, 'from item where turnId = ? order by number', turnId);
  }

  nextItemNumber(chatId: string): number {
    const row = this.db.prepare('select coalesce(max(number), 0) + 1 as next from item where chatId = ?').get(chatId);
    return Number(row!.next);
  }

  snapshot(): Omit<Snapshot, 'agents'> {
    return {
      projects: this.read(Project, 'from project order by rowid'),
      chats: this.read(Chat, `from chat where body ->> 'removedAt' is null order by rowid`),
      turns: this.read(Turn, 'from turn where (chatId, number) in (select chatId, max(number) from turn group by chatId)'),
      items: this.read(Item, `from item where body ->> 'state' = 'open' order by number`),
    };
  }

  lastSeq(): number {
    // Autoincrement remembers the last number, also when all changes were deleted.
    return Number(this.db.prepare(`select seq from sqlite_sequence where name = 'change'`).get()?.seq ?? 0);
  }

  /** Null when the changes since then are not all there any more. */
  changesSince(seq: number): NumberedChange[] | null {
    const last = this.lastSeq();
    if (seq === last) return [];
    const rows = this.db.prepare('select seq, body from change where seq > ? order by seq').all(seq);
    if (seq > last || rows[0]?.seq !== seq + 1) return null;
    return rows.map((row) => ({ seq: Number(row.seq), change: Change.parse(JSON.parse(String(row.body))) }));
  }

  private put(kind: StoredKind, record: { id: string }, change: Change) {
    this.write(() => {
      this.db
        .prepare(`insert into ${kind} (id, body) values (?, ?) on conflict (id) do update set body = excluded.body`)
        .run(record.id, JSON.stringify(record));
      this.announce(change);
    });
  }

  private read<T>(schema: { parse(value: unknown): T }, query: string, ...values: string[]): T[] {
    const rows = this.db.prepare(`select body ${query}`).all(...values);
    return rows.map((row) => schema.parse(JSON.parse(String(row.body))));
  }

  private migrate() {
    const version = Number(this.db.prepare('pragma user_version').get()!.user_version);
    if (version > MIGRATIONS.length) {
      throw new Error(`This data was made by a newer version of the app (data version ${version}).`);
    }
    for (const [index, step] of MIGRATIONS.entries()) {
      if (index >= version) this.db.exec(`begin; ${step}; pragma user_version = ${index + 1}; commit;`);
    }
  }
}

export const newId = () => randomUUID();
