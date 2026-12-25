import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Chat, Checkpoint, Item, Project, Repository, Turn, type FreshStart } from '../protocol/index.ts';
import { DAMAGED } from '../system/data-folder.ts';
import type { Job } from './jobs.ts';
import { OutsidePlugin, PluginVersion } from './outside-plugins.ts';
import { DATABASE, RESCUED, Store } from './store.ts';
import { repositoryIn, upgradeChat, upgradeItem, upgradeProject, upgradeTurn } from './upgrade.ts';

// Starts with a new database when the old one is damaged. The old file is only renamed: everything
// is read from a copy, because opening a database can already change it.

const PARTS = ['', '-wal', '-shm'];
type Row = Record<string, unknown>;

export function rescue(folder: string, now = new Date()): FreshStart {
  for (const part of PARTS) rmSync(join(folder, RESCUED + part), { force: true }); // Of a try that broke off.
  const scratch = mkdtempSync(join(folder, 'rescue-'));
  let saved: { chats: number; isComplete: boolean };
  try {
    for (const part of PARTS) {
      if (existsSync(join(folder, DATABASE + part))) copyFileSync(join(folder, DATABASE + part), join(scratch, DATABASE + part));
    }
    saved = save(join(scratch, DATABASE), folder);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const name = keptName(folder, now);
  for (const part of PARTS.toReversed()) {
    if (existsSync(join(folder, DATABASE + part))) renameSync(join(folder, DATABASE + part), join(folder, name + part));
  }
  // When Puffin is cut off right here, the next start takes this file by itself.
  renameSync(join(folder, RESCUED), join(folder, DATABASE));
  return { ...saved, keptAs: join(folder, name) };
}

function keptName(folder: string, now: Date): string {
  const time = now.toISOString().slice(0, 19).replace(/[T:]/g, '-');
  let name = `${DAMAGED}${time}.db`;
  for (let count = 2; existsSync(join(folder, name)); count++) name = `${DAMAGED}${time}-${count}.db`;
  return name;
}

/** Puts everything that can be read into a new database. */
function save(from: string, folder: string) {
  let isComplete = true;
  const onLoss = () => (isComplete = false);
  const rows = readAll(from, onLoss);
  const list = <T extends { id: string }>(kind: 'project' | 'repository' | 'chat' | 'turn' | 'item', schema: Parser<T>, upgrade: (record: Row) => Row | null = (record) => record, from: keyof typeof rows = kind) => {
    const parse = (value: unknown) => (value && typeof value === 'object' ? schema.safeParse(upgrade(value as Row)).data : undefined);
    // The history of changes has the newest records a second time.
    const records = new Map<string, T>();
    for (const row of rows.change) {
      const change = json(row.body) as Record<string, unknown> | null;
      const record = change?.type === from ? parse(change[from]) : undefined;
      if (record) records.set(record.id, record);
    }
    for (const row of rows[from]) {
      const record = parse(json(row.body));
      if (record) records.set(record.id, record);
      else if (from === kind) onLoss();
    }
    return records;
  };
  const projects = list('project', Project, upgradeProject);
  // In an older database they are in the projects.
  const repositories = new Map([...list('repository', Repository, repositoryIn, 'project'), ...list('repository', Repository)]);
  const chats = list('chat', Chat, upgradeChat);
  const projectOf = (record: Row) => chats.get(String(record.chatId))?.projectId;
  const turns = list('turn', Turn, (turn) => upgradeTurn(turn, projectOf(turn)));
  const items = list('item', Item, (item) => upgradeItem(item, projectOf(item)));
  const trust = new Map(rows.trust.map((row) => [String(row.repositoryId ?? row.projectId), String(row.digest)]));

  const store = new Store(folder, RESCUED);
  try {
    store.write(() => {
      for (const repository of repositories.values()) {
        const digest = trust.get(repository.id);
        // Without what exactly was trusted, the question comes back.
        store.putRepository({ ...repository, trustedAt: digest === undefined ? null : repository.trustedAt });
        if (digest !== undefined) store.setTrust(repository.id, digest);
      }
      const keep = <T>(records: Map<string, T>, isWhole: (record: T) => boolean, put: (record: T) => void) => {
        for (const [id, record] of records) {
          if (isWhole(record)) put(record);
          else {
            records.delete(id); // A part of something that is gone.
            onLoss();
          }
        }
      };
      const areThere = (list: { repositoryId: string }[]) => list.every((one) => repositories.has(one.repositoryId));
      keep(projects, (project) => areThere(project.repositories), (project) => store.putProject(project));
      keep(chats, (chat) => projects.has(chat.projectId) && areThere(chat.repositories), (chat) => store.putChat(chat));
      keep(turns, (turn) => chats.has(turn.chatId), (turn) => store.putTurn(turn));
      keep(items, (item) => turns.has(item.turnId), (item) => store.putItem(item));
      for (const row of rows.session) if (chats.has(String(row.chatId))) store.setSession(String(row.chatId), String(row.id), row.isEarlier === 1);
      for (const row of rows.sessionBefore) if (chats.has(String(row.chatId))) store.putKeptSession(String(row.id), String(row.chatId), typeof row.session === 'string' ? row.session : null);
      for (const { name, value } of rows.setting) store.setSetting(String(name), String(value));
      // At the start their files are compared with the hash, so what is wrong in here cannot run something.
      const versions = rows.pluginVersion.flatMap((row) => PluginVersion.safeParse(json(row.body)).data ?? []);
      for (const row of rows.outsidePlugin) {
        const plugin = OutsidePlugin.safeParse(json(row.body)).data;
        if (!plugin || !versions.some((one) => one.pluginId === plugin.id && one.hash === plugin.hash)) {
          onLoss();
          continue;
        }
        store.putOutsidePlugin(plugin);
        for (const one of versions) if (one.pluginId === plugin.id) store.putPluginVersion(one);
      }
      // An Accept that broke off holds git's lock, and only this knows how to finish it.
      for (const row of rows.job) if (json(row.body)) store.putJob(json(row.body) as Job);
      for (const row of rows.prompt) if (chats.has(String(row.chatId))) store.setPrompt(String(row.chatId), String(row.text));
      for (const row of rows.picture) if (chats.has(String(row.chatId))) store.putPicture(String(row.id), String(row.chatId), String(row.data));
      for (const row of rows.received) if (chats.has(String(row.chatId))) store.setReceived(String(row.id), String(row.chatId));
      for (const row of rows.checkpoint) {
        const checkpoint = Checkpoint.safeParse(json(row.body)).data;
        const repositoryId = String(row.repositoryId ?? row.projectId);
        if (checkpoint && repositories.has(repositoryId)) store.addCheckpoint(checkpoint, repositoryId, String(row.repository));
      }
      // Programs of a turn that broke off. The engine ends them when it starts.
      for (const { pid, group, started, program } of rows.process) {
        store.addProcess({ pid: Number(pid), group: Number(group), started: String(started), program: String(program) });
      }
      store.startNewHistory();
    });
  } finally {
    store.close();
  }
  return { chats: [...chats.values()].filter((chat) => chat.removedAt === null).length, isComplete };
}

interface Parser<T> {
  safeParse(value: unknown): { data?: T };
}

const TABLES = ['project', 'repository', 'chat', 'turn', 'item', 'change', 'trust', 'session', 'prompt', 'received', 'checkpoint', 'process', 'setting', 'job', 'sessionBefore', 'picture', 'outsidePlugin', 'pluginVersion'] as const;

function readAll(path: string, onLoss: () => void): Record<(typeof TABLES)[number], Row[]> {
  const rows = Object.fromEntries(TABLES.map((table) => [table, [] as Row[]])) as Record<(typeof TABLES)[number], Row[]>;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path);
    // By name, so that a table that an older version did not have is no loss.
    const there = new Set(db.prepare(`select name from sqlite_master where type = 'table'`).all().map((row) => String(row.name)));
    if (!there.has('chat')) onLoss();
    for (const table of TABLES) if (there.has(table)) rows[table] = readTable(db, table, onLoss);
  } catch {
    onLoss(); // Not even the list of tables.
  } finally {
    db?.close();
  }
  return rows;
}

/** Rows are stored in the order of their number. Where that breaks off, it looks for the next one that can be read. */
function readTable(db: DatabaseSync, table: string, onLoss: () => void): Row[] {
  const rows: Row[] = [];
  let last = 0;
  for (;;) {
    try {
      for (const row of db.prepare(`select rowid as "row", * from ${table} where rowid > ? order by rowid`).iterate(last)) {
        rows.push(row);
        last = Number(row.row);
      }
      return rows;
    } catch {
      onLoss();
      const next = nextReadable(db, table, last);
      if (next === null) return rows;
      rows.push(next);
      last = Number(next.row);
    }
  }
}

function nextReadable(db: DatabaseSync, table: string, after: number): Row | null {
  // One by one at first, and then in ever larger steps.
  for (let step = 1; step < 2 ** 40; step = step < 3000 ? step + 1 : step * 2) {
    try {
      return db.prepare(`select rowid as "row", * from ${table} where rowid >= ? order by rowid limit 1`).get(after + step) ?? null;
    } catch {
      // Still in the damaged part.
    }
  }
  return null;
}

function json(text: unknown): unknown {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
}
