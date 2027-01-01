import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AgentMessage, Attachment, Chat, Checkpoint, Done, Item, Project, Repository, Task, Turn, type FreshStart, type Problem } from '../protocol/index.ts';
import { DAMAGED } from '../system/data-folder.ts';
import type { Job } from './jobs.ts';
import { OutsidePlugin, PluginVersion } from './outside-plugins.ts';
import { DATABASE, RESCUED, Store, StoredDevice } from './store.ts';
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
  const onLoss = () => void (isComplete = false);
  const unread = new Set<Table>();
  const rows = readAll(from, (table) => {
    onLoss();
    if (table) unread.add(table);
  });
  // `inChanges` is where the history of changes has them: by the type of a change, the name of the record in it.
  const list = <T extends { id: string }>(kind: 'project' | 'repository' | 'chat' | 'turn' | 'item' | 'task' | 'agentMessage', schema: Parser<T>, upgrade: (record: Row) => Row | null = (record) => record, from: Table = kind, inChanges: Record<string, string> = { [from]: from }) => {
    const parse = (value: unknown) => (value && typeof value === 'object' ? schema.safeParse(upgrade(value as Row)).data : undefined);
    // The history of changes has the newest records a second time. The order is that of the table.
    const records = new Map<string, T | undefined>(rows[from].map((row) => [String(row.id), undefined]));
    for (const row of rows.change) {
      const change = json(row.body) as Record<string, unknown> | null;
      const field = inChanges[String(change?.type)];
      const record = field === undefined ? undefined : parse(change![field]);
      if (record) records.set(record.id, record);
    }
    for (const row of rows[from]) {
      const record = parse(json(row.body));
      if (record) records.set(record.id, record);
      else if (from === kind) onLoss();
    }
    return new Map([...records].filter((one): one is [string, T] => one[1] !== undefined));
  };
  const projects = list('project', Project, upgradeProject);
  // In an older database they are in the projects.
  const repositories = new Map([...list('repository', Repository, repositoryIn, 'project'), ...list('repository', Repository)]);
  const chats = list('chat', Chat, upgradeChat, 'chat', { chat: 'chat', worker: 'chat' });
  const projectOf = (record: Row) => chats.get(String(record.chatId))?.projectId;
  const turns = list('turn', Turn, (turn) => upgradeTurn(turn, projectOf(turn)));
  const items = list('item', Item, (item) => upgradeItem(item, projectOf(item)));
  const tasks = list('task', Task);
  const messages = list('agentMessage', AgentMessage, undefined, 'agentMessage', { 'agent-message': 'message' });
  const broken = new Map<string, Problem>();
  for (const chat of chats.values()) {
    const { team } = chat;
    if (!team || team.state === 'done') continue;
    const of = <T extends { chatId: string }>(records: Map<string, T>) => [...records.values()].filter(({ chatId }) => chatId === chat.id);
    const [its, theirs] = [of(tasks), of(messages)];
    const workers = [...chats.values()].filter(({ lead }) => lead?.chatId === chat.id && lead.itemId === team.itemId);
    const isWhole =
      !unread.has('task') && !unread.has('agentMessage') &&
      !rows.task.some((row) => row.chatId === chat.id && !tasks.has(String(row.id))) &&
      !rows.agentMessage.some((row) => row.chatId === chat.id && !messages.has(String(row.id))) &&
      isWholeRow(its) && isWholeRow(theirs, team.messages) &&
      its.some(({ droppedAt, removedAt }) => droppedAt === null && !removedAt) &&
      its.every(({ workerId, droppedAt, removedAt }) => droppedAt !== null || removedAt || chats.has(workerId)) &&
      workers.every(({ lead }) => lead!.taskId === null || tasks.has(lead!.taskId));
    if (isWhole) continue;
    onLoss();
    const problem = brokenTeam(workers);
    broken.set(team.itemId, problem);
    chats.set(chat.id, { ...chat, team: { ...team, state: 'stopped', problem } });
  }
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
      const hasProject = (chat: Chat | undefined) => chat !== undefined && projects.has(chat.projectId) && areThere(chat.repositories);
      keep(chats, (chat) => hasProject(chat) && (!chat.lead || hasProject(chats.get(chat.lead.chatId))), (chat) => store.putChat(chat));
      keep(turns, (turn) => chats.has(turn.chatId), (turn) => store.putTurn(turn));
      keep(items, (item) => turns.has(item.turnId), (item) => store.putItem(item));
      keep(tasks, (task) => chats.has(task.chatId), (task) => store.putTask(task));
      keep(messages, (message) => chats.has(message.chatId), (message) => store.putMessage(message));
      for (const [itemId, problem] of broken) store.setTeamBroken(itemId, problem);
      for (const row of rows.session) if (chats.has(String(row.chatId))) store.setSession(String(row.chatId), String(row.id), row.isEarlier === 1);
      for (const row of rows.sessionBefore) if (chats.has(String(row.chatId))) store.putKeptSession(String(row.id), String(row.chatId), typeof row.session === 'string' ? row.session : null, typeof row.prompt === 'string' ? row.prompt : null, row.isOfUser === 1);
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
      for (const row of rows.prompt) {
        const chat = chats.get(String(row.chatId));
        // Older data still has that of the turns that were rewound.
        if (chat && (row.isOfUser !== undefined || chat.rewoundAt === null)) store.setPrompt(chat.id, String(row.text), row.isOfUser === 1);
      }
      for (const row of rows.file) {
        const file = Attachment.safeParse(json(row.body)).data;
        if (file && chats.has(String(row.chatId))) store.putFile(file, String(row.chatId));
      }
      for (const row of rows.instructions) if (chats.has(String(row.chatId))) store.addInstructions(String(row.chatId), String(row.text), Number(row.at));
      for (const row of rows.picture) if (chats.has(String(row.chatId))) store.putPicture(String(row.id), String(row.chatId), String(row.data));
      for (const row of rows.received) if (chats.has(String(row.chatId))) store.setReceived(String(row.id), String(row.chatId));
      for (const row of rows.checkpoint) {
        const checkpoint = Checkpoint.safeParse(json(row.body)).data;
        const repositoryId = String(row.repositoryId ?? row.projectId);
        if (checkpoint && repositories.has(repositoryId)) store.addCheckpoint(checkpoint, repositoryId, String(row.repository));
      }
      for (const row of rows.done) {
        const done = Done.safeParse(json(row.body)).data;
        if (done) store.putDone(done);
        else onLoss();
      }
      // Someone who is away cannot pair again.
      for (const row of rows.device) {
        const device = StoredDevice.safeParse(json(row.body)).data;
        if (device && /^[0-9a-f]{64}$/.test(String(row.hash))) store.addDevice(device, String(row.hash), row.signsWith === 'cookie' ? 'cookie' : 'token');
        else onLoss();
      }
      // Programs of a turn that broke off. The engine ends them when it starts.
      for (const { pid, group, started, program, mark } of rows.process) {
        store.addProcess({ pid: Number(pid), group: Number(group), started: String(started), program: String(program), mark: typeof mark === 'string' ? mark : null });
      }
      store.startNewHistory();
    });
  } finally {
    store.close();
  }
  return { chats: [...chats.values()].filter((chat) => chat.removedAt === null && !chat.lead).length, isComplete };
}

/** Numbers rise by one, also of what was taken away, so a hole is something that is lost. */
const isWholeRow = (all: { number: number }[], last = 0) => new Set(all.map(({ number }) => number)).size >= all.reduce((most, { number }) => Math.max(most, number), last);

/** Nobody can tell what the team did not do yet. So it does not go on, and the user hears where its work is. */
function brokenTeam(workers: Chat[]): Problem {
  const copies = workers.flatMap(({ title, repositories }) => repositories.flatMap(({ worktree }) => (worktree ? [`${title}: ${worktree.folder}`] : [])));
  return {
    code: 'agent-failed',
    message: `The database was damaged, and a part of this team could not be read. So Puffin stopped it, and cannot tell what is not done. ${copies.length ? `What was not handed in is still in the copies of its workers. ${copies.join('; ')}.` : 'Puffin cannot tell either where the copies of its workers are.'}`,
    fix: 'This team cannot go on. Take what you need from those copies first, because they go when you accept or throw away the result. Then write to your agent what is still to do.',
  };
}

interface Parser<T> {
  safeParse(value: unknown): { data?: T };
}

/** All that the store has. */
export const TABLES = ['project', 'repository', 'chat', 'turn', 'item', 'task', 'agentMessage', 'change', 'trust', 'session', 'prompt', 'received', 'checkpoint', 'process', 'setting', 'job', 'sessionBefore', 'picture', 'file', 'outsidePlugin', 'pluginVersion', 'done', 'instructions', 'device'] as const;
type Table = (typeof TABLES)[number];

/** `onLoss` gets the table, or nothing when it is about all. */
function readAll(path: string, onLoss: (table?: Table) => void): Record<Table, Row[]> {
  const rows = Object.fromEntries(TABLES.map((table) => [table, [] as Row[]])) as Record<Table, Row[]>;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path);
    // By name, so that a table that an older version did not have is no loss.
    const there = new Set(db.prepare(`select name from sqlite_master where type = 'table'`).all().map((row) => String(row.name)));
    if (!there.has('chat')) onLoss();
    for (const table of TABLES) if (there.has(table)) rows[table] = readTable(db, table, () => onLoss(table));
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
