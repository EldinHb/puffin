import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { z } from 'zod';
import type { Job } from './jobs.ts';
import type { DidOne } from '../plugin-api/index.ts';
import type { AgentProcess } from './leftovers.ts';
import { PluginVersion, type OutsidePlugin } from './outside-plugins.ts';
import { AgentMessage, Attachment, Change, Chat, Device, Done, Item, KEEP_DONE, KEEP_WITH_PROJECT, Later, Problem, Project, Prompt, Repository, Task, Turn, type Checkpoint, type NumberedChange, type Snapshot, isSettled, ProblemError } from '../protocol/index.ts';
import { privateFile } from '../system/data-folder.ts';
import { damaged, explained } from '../system/problems.ts';
import { repositoryIn, upgradeChat, upgradeItem, upgradeProject, upgradeTurn } from './upgrade.ts';

export const DATABASE = 'puffin.db';
/** What is saved from a damaged database, until it takes its place. */
export const RESCUED = 'puffin-rescued.db';

/** How long the copy from before a change of version is kept, for someone who wants the older app back. */
const KEEP_BEFORE = 30 * 24 * 60 * 60 * 1000;
const BEFORE = /^puffin-before-v\d+-[\d-]+\.db$/;

/** How long a chat that was removed by itself can be brought back, at least. */
const KEEP_REMOVED = 24 * 60 * 60 * 1000;
export const isTooOld = ({ removedAt, wentWithProject }: Chat, now: number) => removedAt !== null && removedAt < now - (wentWithProject ? KEEP_WITH_PROJECT : KEEP_REMOVED);

/** How many changes are kept for a window that lost its connection. Past that it gets a snapshot. */
const KEPT_CHANGES = 10_000;

/** Each was made beside the other two, so data that one of them made alone lacks the rest, at the same number. That is why these steps make what is missing. */
const TEAMS = `
  create table if not exists picture (id text primary key, chatId text not null, data text not null) strict;
  create table if not exists task (id text primary key, body text not null, chatId text not null generated always as (body ->> 'chatId') stored) strict;
  create index if not exists taskOfChat on task (chatId);
  create table if not exists agentMessage (id text primary key, body text not null, chatId text not null generated always as (body ->> 'chatId') stored) strict;
  create index if not exists messageOfChat on agentMessage (chatId);
  create index if not exists workerOfChat on chat (body ->> '$.lead.chatId') where body ->> '$.lead.chatId' is not null;`;

// Each step brings the database one version further. Never edit a step that was released; add one.
// Records are JSON, checked by the schemas in the protocol, with columns only for what we search by.
const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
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
  // What identifies a process grew. Trust is remembered with what exactly was trusted. A prompt is
  // kept until the agent has it. Settings files were once shown in full and stored; those go.
  `
  drop table process;
  create table process (
    pid integer not null, "group" integer not null, started text not null, program text not null,
    primary key (pid, started)
  ) strict;
  create table trust (projectId text primary key, digest text not null) strict;
  create table prompt (chatId text primary key, text text not null) strict;
  alter table checkpoint add column projectId text;
  update checkpoint set projectId = (select chat.body ->> 'projectId' from chat where chat.id = checkpoint.chatId);
  update item set body = json_set(body, '$.detail', 'Not kept.')
    where body ->> 'kind' = 'approval' and body ->> 'title' = 'Trust this project’s Claude settings';
  delete from change;
  `,
  // The messages that a window gave a number of its own, so that sending one again does nothing.
  'create table received (id text primary key, chatId text not null) strict;',
  // What the user chose once for all new chats.
  'create table setting (name text primary key, value text not null) strict;',
  // For what a window gets before it opens a chat.
  `
  create index resultOfChat on item (chatId, number) where body ->> 'kind' = 'result';
  create index removedTurn on turn (chatId, number) where body ->> 'removedAt' is not null;
  `,
  splitProjects,
  // What the engine was changing in copies and in the user's folder, to finish or undo it after a crash.
  // And the agent's memory as it was before each turn, for a rewind.
  `
  create table job (id text primary key, body text not null) strict;
  create table sessionBefore (id text primary key, chatId text not null, session text) strict;
  alter table session add column isEarlier integer not null default 0;
  `,
  // Every new chat had a limit of $5, which nobody chose. Without it there is nothing left to answer.
  `
  update item set body = json_set(body, '$.state', 'answered')
    where body ->> 'kind' = 'limit' and body ->> 'state' = 'open' and chatId in (select id from chat where body ->> 'limit' = 5);
  update chat set body = json_set(body, '$.limit', null) where body ->> 'limit' = 5;
  delete from change;
  `,
  // By which a process can be found when what started it is gone.
  'alter table process add column mark text;',
  // Nothing is different in the tables. Records can hold what an older app does not know, such as a card of a watch, and with this it says so.
  '',
  // Of the browser. The records only have their ids, because those go to every window. The step is "if not exists", because data of a test version can have it.
  'create table if not exists picture (id text primary key, chatId text not null, data text not null) strict;',
  // Teams. A worker is a chat with a lead.
  TEAMS,
  // Plugins from outside, and of each the versions that the user agreed to.
  `${TEAMS}
  create table if not exists outsidePlugin (id text primary key, body text not null) strict;
  create table if not exists pluginVersion (pluginId text not null, hash text not null, body text not null, primary key (pluginId, hash)) strict;
  `,
  // Nothing is different in the tables. What a plugin says about itself has more in it, such as panels, settings and tools for agents.
  '',
  // Nothing is different in the tables. The changes that are kept can tell what an agent left running.
  '',
  // Files that the user gave to an agent. Without a chat until the message is sent.
  'create table if not exists file (id text primary key, chatId text, addedAt integer not null, body text not null) strict;',
  // Going back brings what the agent did not have yet too, as it was before the turn. And of that text it is known whether something of the user is in it.
  `
  alter table prompt add column isOfUser integer not null default 0;
  alter table sessionBefore add column prompt text;
  alter table sessionBefore add column isOfUser integer not null default 0;
  update sessionBefore set prompt = (select text from prompt where prompt.chatId = sessionBefore.id)
    where id in (select id from chat where body ->> 'rewoundAt' is not null);
  delete from prompt where chatId in (select id from chat where body ->> 'rewoundAt' is not null);
  `,
  // Nothing is different in the tables. A project can be removed, and an older app would show it again without its chats.
  '',
  // Nothing is different in the tables. The changes that are kept can tell what was put away in the Inbox.
  '',
  // Nothing is different in the tables. The changes that are kept can tell what is known of a key of a plugin.
  '',
  // Nothing is different in the tables. A round on a pull request can wait for a yes, and has a chat of its own.
  '',
  // What was done, for a month.
  `
  create table if not exists done (id text primary key, at integer not null, body text not null) strict;
  create index if not exists doneAt on done (at);
  `,
  // Nothing is different in the tables. A question can stay open after its turn, and an older app would let it expire, or show it as one that holds up the agent.
  '',
  // Specialists: what each run of one began with. And a chat can hold a look, which an older app does not know.
  `
  create table if not exists instructions (chatId text not null, at integer not null, text text not null) strict;
  create index if not exists instructionsOfChat on instructions (chatId);
  `,
  // Nothing is different in the tables. A message can be about several issues and pull requests, and an older app would forget all but the first.
  '',
  // Nothing is different in the tables. Workers of a team can ask as little as in Full access, and an older app does not know that word.
  '',
  // Nothing is different in the tables. A plugin can have the right to ask an agent, and the record of what was done says when it did.
  '',
  // Nothing is different in the tables. The record of what was done can tell that auto merge was turned on or off, and an older app does not know that word.
  '',
  // Nothing is different in the tables. The card of a team can keep how much its workers ask since the user chose it anew.
  '',
  // Puffin asks nothing of its own in Auto any more, and there is a mode with its safeguards. What the user allowed for
  // a chat was for Auto, with a model that judged. It would ask less than they chose under the safeguards, so it goes.
  `
  update repository set body = json_set(body, '$.allowed', json((select json_group_array(json(value)) from json_each(repository.body, '$.allowed') where value ->> 'chatId' is null)))
    where exists (select 1 from json_each(repository.body, '$.allowed') where value ->> 'chatId' is not null);
  `,
  // Nothing is different in the tables. The record of what was done can tell that a draft was marked ready or that a branch was updated, and an older app does not know those words.
  '',
  // Devices from which the user reaches this engine. Of what a device signs in with there is only a hash. The changes that are kept can tell of them.
  'create table if not exists device (id text primary key, hash text not null unique, signsWith text not null, body text not null) strict;',
];

/** An app with a lower one does not open the database. See "What an older version can read" in docs/development.md. */
export const DATA_VERSION = MIGRATIONS.length;

/** A project was one folder, and becomes one with one repository. Windows get a new snapshot. */
function splitProjects(db: DatabaseSync) {
  db.exec(`
    create table repository (id text primary key, body text not null) strict;
    alter table trust rename column projectId to repositoryId;
    create table checkpointIn (
      id text not null, chatId text not null, repositoryId text, repository text not null, body text not null,
      primary key (id, repository)
    ) strict;
    insert into checkpointIn select id, chatId, projectId, repository, body from checkpoint;
    drop table checkpoint;
    alter table checkpointIn rename to checkpoint;
    create index checkpointOfChat on checkpoint (chatId);
    drop index openItem;
    create index openItem on item (body ->> 'state') where body ->> 'state' in ('open', 'partly-accepted');
    delete from change;
  `);
  const each = (query: string, change: (body: Record<string, unknown>, projectId: unknown) => object, table: string) => {
    const save = db.prepare(`update ${table} set body = ? where id = ?`);
    for (const { id, body, projectId } of db.prepare(query).all()) save.run(JSON.stringify(change(JSON.parse(String(body)) as Record<string, unknown>, projectId)), id!);
  };
  const add = db.prepare('insert into repository (id, body) values (?, ?)');
  for (const { id, body } of db.prepare('select id, body from project order by rowid').all()) {
    const repository = repositoryIn(JSON.parse(String(body)) as Record<string, unknown>);
    if (repository) add.run(id!, JSON.stringify(repository));
  }
  each('select id, body from project', upgradeProject, 'project');
  each('select id, body from chat', upgradeChat, 'chat');
  const ofChat = (table: string) => `select ${table}.id, ${table}.body, chat.body ->> 'projectId' as projectId from ${table} join chat on chat.id = ${table}.chatId`;
  each(`${ofChat('turn')} where turn.body ->> 'checkpointGaps' <> '[]'`, upgradeTurn, 'turn');
  each(`${ofChat('item')} where item.body ->> 'kind' = 'result'`, upgradeItem, 'item');
}

/** Rewound turns stay stored for undoRewind, but nothing reads them otherwise. */
const NOT_REMOVED = `body ->> 'removedAt' is null`;
/** A chat that nobody can bring back any more. */
const IS_OLD = `body ->> 'removedAt' < case when body ->> 'wentWithProject' then ? else ? end`;
const NOT_REWOUND = `turnId not in (select id from turn where body ->> 'removedAt' is not null)`;
/** What waits for the user, and the last result of each chat. */
const LAST_ITEMS = `${NOT_REWOUND} and (body ->> 'state' in ('open', 'partly-accepted') or (chatId, number) in
  (select chatId, max(number) from item where body ->> 'kind' = 'result' and ${NOT_REWOUND} group by chatId))`;

/** Whether it is connected is only known while the engine works. */
export const StoredDevice = Device.omit({ isConnected: true });
export type StoredDevice = z.infer<typeof StoredDevice>;
/** A page by its cookie, and any other client by a token that it sends itself. */
export type SignsWith = 'cookie' | 'token';

type StoredKind = 'project' | 'repository' | 'chat' | 'turn' | 'item' | 'task' | 'agentMessage';
const BROKEN_TEAM = 'broken-team ';
const SAID = 'said ';
/** By chat, what its agent still has to hear: see round-facts.ts. */
export const OF_ROUNDS = 'round-facts ';
/** For a mark without words. */
const BROKEN: Problem = { code: 'agent-failed', message: 'The database was damaged, and a part of this team could not be read. So Puffin stopped it, and cannot tell what is not done. What was not handed in is still in the copies of its workers.', fix: 'This team cannot go on. Accept or throw away the result, or write to your agent what is still to do.' };
const IS_WORKER = `body ->> '$.lead.chatId'`;

/** The database. Every write also adds the numbered change that windows follow. */
export class Store {
  /** Called for each change, after it is safely stored. */
  onChange: (change: NumberedChange) => void = () => {};

  private readonly db: DatabaseSync;
  /** Where the database writes everything first. */
  private readonly log: string;
  /** The write that is going on has a job in it. */
  private hasJob = false;
  /** Changes of the write that is going on. */
  private pending: NumberedChange[] | null = null;

  /** Throws "data-damaged" when it cannot be trusted any more. */
  constructor(folder: string, name = DATABASE) {
    const path = join(folder, name);
    this.log = `${path}-wal`;
    if (name === DATABASE && !existsSync(path) && existsSync(join(folder, RESCUED))) renameSync(join(folder, RESCUED), path);
    this.db = new DatabaseSync(privateFile(path));
    try {
      this.db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma fullfsync = on; pragma secure_delete = on;');
      this.migrate(folder);
      if (this.db.prepare('pragma quick_check(1)').get()?.quick_check !== 'ok') throw damaged();
      this.checkRecords();
    } catch (error) {
      this.db.close();
      throw explained(error);
    }
  }

  /** What the engine cannot start without. */
  private checkRecords() {
    try {
      this.snapshot();
    } catch (error) {
      throw error instanceof Error && 'errcode' in error ? error : damaged(); // Or not what the schemas say.
    }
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
    this.db.exec('begin immediate'); // Can fail, and then nothing has begun.
    const changes: NumberedChange[] = [];
    this.pending = changes;
    let result: T;
    try {
      result = work();
      this.db.exec('commit');
      if (this.hasJob) this.flush();
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('rollback'); // After some errors it is already undone.
      throw error;
    } finally {
      this.pending = null;
      this.hasJob = false;
    }
    for (const change of changes) this.onChange(change);
    return result;
  }

  /** A commit does not wait for the disk. Before files of the user move, what is going on has to be on it, also when someone else is reading. */
  private flush() {
    const file = openSync(this.log, 'r');
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  }

  putProject(project: Project) {
    this.put('project', project, project.removedAt ? { type: 'project-removed', projectId: project.id } : { type: 'project', project });
  }

  putRepository(repository: Repository) {
    this.put('repository', repository, { type: 'repository', repository });
  }

  putChat(chat: Chat) {
    // The turn of a removed chat can still be ending. Windows would show the chat again.
    this.put('chat', chat, chat.removedAt !== null ? { type: 'chat-removed', chatId: chat.id } : { type: chat.lead ? 'worker' : 'chat', chat });
  }

  /** Stores the chat as removed, with its team. Windows drop it. */
  removeChat(chat: Chat) {
    this.write(() => {
      this.setRemoved(chat.id, chat.removedAt, chat.wentWithProject);
      this.put('chat', chat, { type: 'chat-removed', chatId: chat.id });
    });
  }

  restoreChat(chat: Chat) {
    this.write(() => {
      this.setRemoved(chat.id, null);
      const workers = this.workers(chat.id);
      const all = [chat, ...workers].map(({ id }) => id);
      this.put('chat', chat, { type: 'chat-restored', chat, turns: all.flatMap((id) => this.lastTurns(id)), items: all.flatMap((id) => this.lastItems(id)), workers, tasks: this.tasks(chat.id) });
    });
  }

  /** Of the workers in its teams. Windows need not hear it: they go by the lead. */
  private setRemoved(leadId: string, removedAt: number | null, wentWithProject = false) {
    this.db.prepare(`update chat set body = json_set(body, '$.removedAt', ?, '$.wentWithProject', json(?)) where ${IS_WORKER} = ?`).run(removedAt, String(wentWithProject), leadId);
  }

  /** The workers in all teams that this chat had, the oldest first. */
  workers(leadId: string): Chat[] {
    return this.read(Chat, `from chat where ${IS_WORKER} = ? order by rowid`, leadId);
  }

  allWorkers(): Chat[] {
    return this.read(Chat, `from chat where ${IS_WORKER} is not null and ${NOT_REMOVED} order by rowid`);
  }

  putTask(task: Task) {
    this.put('task', task, { type: 'task', task });
  }

  task(id: string): Task | undefined {
    return this.read(Task, `from task where id = ? and ${NOT_REMOVED}`, id)[0];
  }

  /** Of all teams that this chat had, in their order. */
  tasks(chatId: string): Task[] {
    return this.read(Task, `from task where chatId = ? and ${NOT_REMOVED} order by body ->> 'number'`, chatId);
  }

  /** Set when a part of what this team was at is lost with a damaged database, so that it can never be done. */
  brokenTeam(itemId: string): Problem | null {
    const text = this.setting(BROKEN_TEAM + itemId);
    return text === null ? null : text === '' ? BROKEN : Problem.parse(JSON.parse(text));
  }

  setTeamBroken(itemId: string, problem: Problem) {
    this.setSetting(BROKEN_TEAM + itemId, JSON.stringify(problem));
  }

  putMessage(message: AgentMessage) {
    this.put('agentMessage', message, { type: 'agent-message', message });
  }

  messages(chatId: string): AgentMessage[] {
    return this.read(AgentMessage, `from agentMessage where chatId = ? and ${NOT_REMOVED} order by body ->> 'number'`, chatId);
  }

  nextMessageNumber(chatId: string): number {
    return Number(this.db.prepare(`select coalesce(max(body ->> 'number'), 0) + 1 as next from agentMessage where chatId = ?`).get(chatId)!.next);
  }

  /** Takes away what a team did after this moment. */
  removeTeamWork(chatId: string, since: number, removedAt: number) {
    const isLater = (...times: (number | null)[]) => times.some((time) => time !== null && time > since);
    this.write(() => {
      for (const one of this.tasks(chatId)) if (isLater(one.createdAt, one.takenInAt)) this.putTask({ ...one, removedAt });
      for (const one of this.messages(chatId)) if (isLater(one.createdAt)) this.putMessage({ ...one, removedAt });
    });
  }

  restoreTeamWork(chatId: string, removedAt: number) {
    const isIt = `where chatId = ? and body ->> 'removedAt' = ?`;
    this.write(() => {
      for (const one of this.read(Task, `from task ${isIt}`, chatId, removedAt)) this.putTask({ ...one, removedAt: null });
      for (const one of this.read(AgentMessage, `from agentMessage ${isIt}`, chatId, removedAt)) this.putMessage({ ...one, removedAt: null });
    });
  }

  /** Takes the turns from this number on away, with everything in them. */
  removeTurns(chatId: string, from: number, removedAt: number) {
    this.write(() => {
      this.db.prepare(`update turn set body = json_set(body, '$.removedAt', ?) where chatId = ? and number >= ? and ${NOT_REMOVED}`).run(removedAt, chatId, from);
      this.announce({ type: 'turns-removed', chatId, from, turns: this.lastTurns(chatId), items: this.lastItems(chatId) });
    });
  }

  /** Brings back what was removed at this moment. */
  restoreTurns(chatId: string, removedAt: number) {
    this.write(() => {
      const turns = this.read(Turn, `from turn where chatId = ? and body ->> 'removedAt' = ? order by number`, chatId, removedAt).map((turn) => ({ ...turn, removedAt: null }));
      this.db.prepare(`update turn set body = json_set(body, '$.removedAt', null) where chatId = ? and body ->> 'removedAt' = ?`).run(chatId, removedAt);
      this.announce({ type: 'turns-restored', chatId, turns, items: turns.flatMap((turn) => this.itemsOfTurn(turn.id)) });
    });
  }

  putTurn(turn: Turn) {
    this.put('turn', turn, { type: 'turn', turn });
  }

  putItem(item: Item) {
    this.write(() => {
      this.put('item', item, { type: 'item', item });
      // Here, because plugins, results and chats all write these.
      const { unread, ...chat } = (isSettled(item) && this.chat(item.chatId)) || {};
      if (unread === item.turnId) this.putChat(chat as Chat);
    });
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
    return this.read(Project, `from project where id = ? and ${NOT_REMOVED}`, id)[0];
  }

  /** Without removed ones. */
  projects(): Project[] {
    return this.read(Project, `from project where ${NOT_REMOVED} order by rowid`);
  }

  allProjects(): Project[] {
    return this.read(Project, 'from project order by rowid');
  }

  /** The chats that were removed with this project, without those of workers. */
  chatsGoneWith(projectId: string): Chat[] {
    return this.read(Chat, `from chat where body ->> 'projectId' = ? and body ->> 'wentWithProject' and not ${NOT_REMOVED} and ${IS_WORKER} is null order by rowid`, projectId);
  }

  /**
   * Forgets a removed project once nothing of it is left. What the user allowed in its repositories goes too, unless something else uses
   * them. False when that has to wait: checkpoints are only deleted from a repository that the user trusts. Those in a folder that is gone
   * went with it, so they are only forgotten here: a new folder in that place must not get what the old one was allowed.
   */
  purgeProject({ id, repositories }: Project, isGone: (folder: string) => boolean): boolean {
    if (this.db.prepare(`select 1 from chat where body ->> 'projectId' = ? limit 1`).get(id)) return false;
    const isUsed = this.db.prepare(`select 1 from (select id, body from project union all select id, body from chat) as other, json_each(other.body, '$.repositories') as one where other.id <> ? and one.value ->> 'repositoryId' = ? limit 1`);
    const unused = repositories.filter(({ repositoryId }) => !isUsed.get(id, repositoryId));
    const places = (repositoryId: string) => this.db.prepare('select distinct repository from checkpoint where repositoryId = ?').all(repositoryId) as { repository: string }[];
    if (unused.some(({ repositoryId }) => !places(repositoryId).every(({ repository }) => isGone(repository)))) return false;
    this.write(() => {
      for (const { repositoryId } of unused) {
        const known = this.repository(repositoryId);
        if (known) this.putRepository({ ...known, trustedAt: null, addresses: [], allowed: [] });
        this.db.prepare('delete from trust where repositoryId = ?').run(repositoryId);
        this.db.prepare('delete from checkpoint where repositoryId = ?').run(repositoryId);
      }
      this.db.prepare('delete from project where id = ?').run(id);
    });
    return true;
  }

  repository(id: string): Repository | undefined {
    return this.read(Repository, 'from repository where id = ?', id)[0];
  }

  repositories(): Repository[] {
    return this.read(Repository, 'from repository order by rowid');
  }

  repositoryAt(folder: string): Repository | undefined {
    return this.read(Repository, `from repository where body ->> 'folder' = ?`, folder)[0];
  }

  chat(id: string): Chat | undefined {
    return this.read(Chat, 'from chat where id = ?', id)[0];
  }

  /** Those in which an Accept made a branch, also when their records do not say so yet. */
  chatsWithNewBranch(): string[] {
    return this.db.prepare(`select distinct chatId from item where body like '%"isNewBranch":true%'`).all().map(({ chatId }) => String(chatId));
  }

  /** Without removed ones. */
  chats(): Chat[] {
    return this.read(Chat, `from chat where body ->> 'removedAt' is null order by rowid`);
  }

  /**
   * Deletes chats that were removed too long ago to bring them back, with everything in them. The history of changes
   * holds their text too, so it goes as a whole; a window that was away gets a snapshot. Their
   * checkpoints stay listed until they are deleted from the repository.
   */
  purgeRemoved(now: number) {
    this.db.exec('delete from picture where chatId not in (select id from chat)'); // Of a chat that never came to be.
    this.db.prepare('delete from done where at <= ?').run(now - KEEP_DONE);
    const old = this.db.prepare(`select id from chat where ${IS_OLD}`).all(now - KEEP_WITH_PROJECT, now - KEEP_REMOVED);
    if (!old.length) return;
    this.write(() => {
      for (const { id } of old) {
        for (const table of ['task', 'agentMessage', 'item', 'turn', 'session', 'sessionBefore', 'prompt', 'received', 'picture', 'file', 'instructions']) this.db.prepare(`delete from ${table} where chatId = ?`).run(id!);
        this.removeSetting(OF_ROUNDS + String(id));
        this.db.prepare('delete from chat where id = ?').run(id!);
      }
      this.db.exec('delete from change');
    });
    this.db.exec('pragma wal_checkpoint(truncate)');
  }

  /** Checkpoints of deleted chats, but only in folders that the user trusts. `repository` is the top of the git repository. */
  oldCheckpoints(): { id: string; repository: string; commit: string }[] {
    return this.db
      .prepare(
        `select checkpoint.id, checkpoint.repository, checkpoint.body ->> 'commit' as "commit" from checkpoint
        join repository on repository.id = checkpoint.repositoryId and repository.body ->> 'trustedAt' is not null
        where chatId not in (select id from chat)`,
      )
      .all()
      .map(({ id, repository, commit }) => ({ id: String(id), repository: String(repository), commit: String(commit) }));
  }

  removeCheckpoint(id: string, repository: string) {
    this.db.prepare('delete from checkpoint where id = ? and repository = ?').run(id, repository);
  }

  /** What the settings in the folder were when the user trusted it. */
  trust(repositoryId: string): string | null {
    const row = this.db.prepare('select digest from trust where repositoryId = ?').get(repositoryId);
    return row ? String(row.digest) : null;
  }

  setTrust(repositoryId: string, digest: string) {
    this.db.prepare('insert or replace into trust (repositoryId, digest) values (?, ?)').run(repositoryId, digest);
  }

  /** What was sent and the agent does not have yet, because the turn broke off before it began. */
  prompt(chatId: string): string | null {
    const row = this.db.prepare('select text from prompt where chatId = ?').get(chatId);
    return row ? String(row.text) : null;
  }

  /** Whether something of the user is in it, so that the chat says that it is not sent. */
  isPromptOfUser(chatId: string): boolean {
    return this.db.prepare('select isOfUser from prompt where chatId = ?').get(chatId)?.isOfUser === 1;
  }

  setPrompt(chatId: string, text: string | null, isOfUser = false) {
    if (text === null) this.db.prepare('delete from prompt where chatId = ?').run(chatId);
    else this.db.prepare('insert or replace into prompt (chatId, text, isOfUser) values (?, ?, ?)').run(chatId, text, Number(isOfUser));
  }

  /** All of which the name starts with this, by name. */
  settings(start: string): { name: string; value: string }[] {
    return this.db.prepare('select name, value from setting where substr(name, 1, length(?)) = ? order by name').all(start, start) as { name: string; value: string }[];
  }

  removeSetting(name: string) {
    this.db.prepare('delete from setting where name = ?').run(name);
  }

  /** As a `data:` address. */
  picture(id: string): { chatId: string; data: string } | null {
    const row = this.db.prepare('select chatId, data from picture where id = ?').get(id);
    return row ? { chatId: String(row.chatId), data: String(row.data) } : null;
  }

  file(id: string): { file: Attachment; chatId: string | null } | undefined {
    const row = this.db.prepare('select chatId, body from file where id = ?').get(id);
    return row && { file: Attachment.parse(JSON.parse(String(row.body))), chatId: row.chatId === null ? null : String(row.chatId) };
  }

  putFile(file: Attachment, chatId: string | null) {
    this.db.prepare('insert into file (id, chatId, addedAt, body) values (?, ?, ?, ?) on conflict (id) do update set chatId = excluded.chatId, body = excluded.body').run(file.id, chatId, Date.now(), JSON.stringify(file));
  }

  removeFile(id: string) {
    this.db.prepare('delete from file where id = ?').run(id);
  }

  filesOf(chatId: string): Attachment[] {
    return this.db.prepare('select body from file where chatId = ?').all(chatId).map(({ body }) => Attachment.parse(JSON.parse(String(body))));
  }

  /** Whether something of the chat names a file: "undo" when only a message does that an undo can bring back. */
  fileUse(id: string, chatId: string): 'now' | 'undo' | null {
    const chat = this.chat(chatId);
    if (!chat) return null;
    const leadId = chat.lead?.chatId ?? chatId;
    const isIn = (from: string, ...values: (string | number)[]) => this.db.prepare(`select 1 from ${from} limit 1`).get(...values) !== undefined;
    const inBody = 'chatId = ? and instr(body, ?)';
    if (JSON.stringify(chat.waiting).includes(id) || this.prompt(chatId)?.includes(id) || isIn(`item where ${inBody} and ${NOT_REWOUND}`, chatId, id)) return 'now';
    if (['task', 'agentMessage'].some((table) => isIn(`${table} where ${inBody}`, leadId, id))) return 'now';
    return chat.rewoundAt !== null && isIn(`item where ${inBody} and turnId in (select id from turn where body ->> 'removedAt' = ?)`, chatId, id, chat.rewoundAt) ? 'undo' : null;
  }

  /** Also those of a chat that could not start. */
  unsentFiles(before: number): { id: string; chatId: string | null }[] {
    const rows = this.db.prepare('select id, chatId from file where addedAt < ? and (chatId is null or chatId not in (select id from chat))').all(before);
    return rows.map(({ id, chatId }) => ({ id: String(id), chatId: chatId === null ? null : String(chatId) }));
  }

  putPicture(id: string, chatId: string, data: string) {
    this.db.prepare('insert or replace into picture (id, chatId, data) values (?, ?, ?)').run(id, chatId, data);
  }

  outsidePlugins(): OutsidePlugin[] {
    return this.db.prepare('select body from outsidePlugin order by rowid').all().map(({ body }) => JSON.parse(String(body)) as OutsidePlugin);
  }

  putOutsidePlugin(plugin: OutsidePlugin) {
    this.db.prepare('insert into outsidePlugin (id, body) values (?, ?) on conflict (id) do update set body = excluded.body').run(plugin.id, JSON.stringify(plugin));
  }

  /** With all its versions. */
  removeOutsidePlugin(id: string) {
    this.db.prepare('delete from pluginVersion where pluginId = ?').run(id);
    this.db.prepare('delete from outsidePlugin where id = ?').run(id);
  }

  /** The one that was in use last comes first. */
  pluginVersions(pluginId: string): PluginVersion[] {
    return this.db
      .prepare(`select body from pluginVersion where pluginId = ? order by body ->> 'order' desc`)
      .all(pluginId)
      .map(({ body }) => PluginVersion.parse(JSON.parse(String(body)))); // The manifest with what was added to it since.
  }

  putPluginVersion(version: PluginVersion) {
    this.db.prepare('insert or replace into pluginVersion (pluginId, hash, body) values (?, ?, ?)').run(version.pluginId, version.hash, JSON.stringify(version));
  }

  removePluginVersion(pluginId: string, hash: string) {
    this.db.prepare('delete from pluginVersion where pluginId = ? and hash = ?').run(pluginId, hash);
  }

  /** The words with which a specialist in this chat began, when they differ from the last time. */
  addInstructions(chatId: string, text: string, at = Date.now()) {
    if (this.instructions(chatId).at(-1)?.text === text) return;
    this.db.prepare('insert into instructions (chatId, at, text) values (?, ?, ?)').run(chatId, at, text);
  }

  /** The oldest first. */
  instructions(chatId: string): { at: number; text: string }[] {
    return this.db.prepare('select at, text from instructions where chatId = ? order by rowid').all(chatId).map(({ at, text }) => ({ at: Number(at), text: String(text) }));
  }

  prompts(): Prompt[] {
    return Prompt.array().parse(JSON.parse(this.setting('prompts') ?? '[]'));
  }

  putPrompt(prompt: Prompt) {
    const all = this.prompts();
    const index = all.findIndex(({ id }) => id === prompt.id);
    this.write(() => {
      this.setSetting('prompts', JSON.stringify(index === -1 ? [...all, prompt] : all.with(index, prompt)));
      this.announce({ type: 'prompt', prompt });
    });
  }

  removePrompt(promptId: string) {
    this.write(() => {
      this.setSetting('prompts', JSON.stringify(this.prompts().filter(({ id }) => id !== promptId)));
      this.announce({ type: 'prompt-removed', promptId });
    });
  }

  later(): Later[] {
    return Later.array().parse(JSON.parse(this.setting('later') ?? '[]'));
  }

  /** What had its time is not kept. */
  putLater(all: Pick<Later, 'id' | 'version'>[], until: number | null) {
    const ids = new Set(all.map(({ id }) => id));
    const others = this.later().filter((one) => !ids.has(one.id) && one.until > Date.now());
    const later = [...others, ...(until === null ? [] : all.map((one) => ({ ...one, until })))];
    this.write(() => {
      this.setSetting('later', JSON.stringify(later));
      this.announce({ type: 'later', later });
    });
  }

  /** Writes down that something was done. A second time with the same id changes nothing unless it corrects the first, so it can be told again after a crash. */
  did({ id, what, by, projectId, chatId = null, source = null, about = null, url = null, commit = null, facts = [], corrects = false }: DidOne) {
    const project = projectId === null ? undefined : this.project(projectId);
    this.putDone({ id, at: Date.now(), what, by, project: project ? { id: project.id, name: project.name } : null, chatId, source, about, url, commit, facts }, corrects);
  }

  putDone(one: Done, corrects = false) {
    this.write(() => {
      const before = corrects ? this.read(Done, 'from done where id = ?', one.id)[0] : undefined;
      const done = before ? { ...one, at: before.at, project: before.project } : one;
      if (before) this.db.prepare('delete from done where id = ?').run(done.id);
      const { changes } = this.db.prepare('insert or ignore into done (id, at, body) values (?, ?, ?)').run(done.id, done.at, JSON.stringify(done));
      if (changes) this.announce({ type: 'done', done });
    });
  }

  /** The newest first. */
  done(): Done[] {
    return this.read(Done, 'from done where at > ? order by at desc, rowid desc', Date.now() - KEEP_DONE);
  }

  /** How much was done without the user in this time. */
  countDone(since: number, until = Infinity): number {
    return Number(this.db.prepare(`select count(*) as count from done where at >= ? and at < ? and body ->> 'by' = 'itself'`).get(since, Math.min(until, Number.MAX_SAFE_INTEGER))!.count);
  }

  setting(name: string): string | null {
    const row = this.db.prepare('select value from setting where name = ?').get(name);
    return row ? String(row.value) : null;
  }

  setSetting(name: string, value: string) {
    this.db.prepare('insert or replace into setting (name, value) values (?, ?)').run(name, value);
  }

  /** What others wrote, for the agent, with a message that it does not have yet. */
  keepSaid(messageId: string, text: string) {
    this.setSetting(SAID + messageId, text);
  }

  said(messageId: string): string | null {
    return this.setting(SAID + messageId);
  }

  forgetSaid(messageId: string) {
    this.db.prepare('delete from setting where name = ?').run(SAID + messageId);
  }

  /** What a crash left of messages that never came. */
  forgetLostSaid() {
    this.db.prepare(`delete from setting where substr(name, 1, ${SAID.length}) = '${SAID}' and substr(name, ${SAID.length + 1}) not in (select one.value ->> 'id' from chat, json_each(chat.body, '$.waiting') one)`).run();
  }

  /** The chat of a message that arrived before, or null when this is the first time. */
  received(id: string): string | null {
    const row = this.db.prepare('select chatId from received where id = ?').get(id);
    return row ? String(row.chatId) : null;
  }

  setReceived(id: string, chatId: string) {
    this.db.prepare('insert into received (id, chatId) values (?, ?)').run(id, chatId);
  }

  /**
   * Forgets the changes, and goes on with numbers that no window has seen: one that followed the
   * database before this one has to get a snapshot.
   */
  startNewHistory() {
    this.db.exec(`insert into change (body) values (''); delete from change;`); // The row with the last number is there now.
    this.db.prepare(`update sqlite_sequence set seq = ? where name = 'change'`).run(Date.now());
  }

  session(chatId: string): string | null {
    const row = this.db.prepare('select id from session where chatId = ?').get(chatId);
    return row ? String(row.id) : null;
  }

  setSession(chatId: string, id: string | null, isEarlier = false) {
    if (id === null) this.db.prepare('delete from session where chatId = ?').run(chatId);
    else this.db.prepare('insert or replace into session (chatId, id, isEarlier) values (?, ?, ?)').run(chatId, id, Number(isEarlier));
  }

  /** Another agent goes on, and cannot read any session of this chat, also not after going back. That of now is kept for when the first one comes back. */
  handOver(chatId: string, from: string, backTo: string | null) {
    const session = backTo === null ? null : (this.keptSession(`${chatId}/${backTo}`) ?? null);
    this.putKeptSession(`${chatId}/${from}`, chatId, this.session(chatId), null, false);
    this.db.prepare("update sessionBefore set session = null where chatId = ? and id not like '%/%'").run(chatId);
    this.setSession(chatId, session);
  }

  hasMemoryOf = (chatId: string, agentId: string) => typeof this.keptSession(`${chatId}/${agentId}`) === 'string';

  /** Those that go on by themselves at a time. */
  chatsThatGoOn(): Chat[] {
    return this.read(Chat, `from chat where body ->> 'goesOn' is not null and body ->> 'removedAt' is null order by rowid`);
  }

  /** True after a rewind, until the agent told its next session: the conversation went on after this one. */
  isEarlierSession(chatId: string): boolean {
    return this.db.prepare('select isEarlier from session where chatId = ?').get(chatId)?.isEarlier === 1;
  }

  /** Remembers the session of this moment, and what the agent does not have yet, under a name: a turn that begins, or the chat when it is rewound. */
  keepSession(name: string, chatId: string) {
    this.putKeptSession(name, chatId, this.session(chatId), this.prompt(chatId), this.isPromptOfUser(chatId));
  }

  putKeptSession(name: string, chatId: string, session: string | null, prompt: string | null, isOfUser: boolean) {
    this.db.prepare('insert or replace into sessionBefore (id, chatId, session, prompt, isOfUser) values (?, ?, ?, ?, ?)').run(name, chatId, session, prompt, Number(isOfUser));
  }

  /** What the agent did not have yet is that of then again. */
  bringPromptBack(name: string, chatId: string) {
    const row = this.db.prepare('select prompt, isOfUser from sessionBefore where id = ?').get(name);
    this.setPrompt(chatId, typeof row?.prompt === 'string' ? row.prompt : null, row?.isOfUser === 1);
  }

  /** Undefined when nothing was remembered, null when there was no session yet. */
  keptSession(name: string): string | null | undefined {
    const row = this.db.prepare('select session from sessionBefore where id = ?').get(name);
    return row && (row.session === null ? null : String(row.session));
  }

  jobs(): Job[] {
    return this.db.prepare('select body from job order by rowid').all().map(({ body }) => JSON.parse(String(body)) as Job);
  }

  putJob(job: Job) {
    this.onDisk(() => this.db.prepare('insert or replace into job (id, body) values (?, ?)').run(job.id, JSON.stringify(job)));
  }

  removeJob(id: string) {
    this.onDisk(() => this.db.prepare('delete from job where id = ?').run(id));
  }

  /** The engine changes files right after this, so it has to be on the disk itself, also after a power cut. */
  private onDisk(work: () => void) {
    this.write(() => {
      work();
      this.hasJob = true;
    });
  }

  /** One checkpoint has a commit in each repository of the chat. `repository` is the top of the git repository. */
  addCheckpoint(checkpoint: Checkpoint, repositoryId: string, repository: string) {
    this.db
      .prepare('insert into checkpoint (id, chatId, repositoryId, repository, body) values (?, ?, ?, ?, ?)')
      .run(checkpoint.id, checkpoint.chatId, repositoryId, repository, JSON.stringify(checkpoint));
  }

  /**
   * The commit of a checkpoint in one repository. Without an id it is the last one that the chat made there. What
   * the setup made comes after all others then: that is kept again when a copy is made again, and has no work in it.
   */
  checkpointIn(repositoryId: string, chatId: string, id?: string): { id: string; commit: string; repository: string; createdAt: number } | null {
    const row = this.db
      .prepare(`select id, repository, body ->> 'commit' as "commit", body ->> 'createdAt' as createdAt from checkpoint where repositoryId = ? and chatId = ? and (id = ? or ? is null) order by id in (?, ?), rowid desc limit 1`)
      .get(repositoryId, chatId, id ?? null, id ?? null, `began-${chatId}`, `setup-${chatId}`);
    return row ? { id: String(row.id), repository: String(row.repository), commit: String(row.commit), createdAt: Number(row.createdAt) } : null;
  }

  /** The checkpoints whose name begins like this, the newest first. */
  checkpointsNamed(repositoryId: string, chatId: string, begin: string): { id: string; commit: string }[] {
    return this.db
      .prepare(`select id, body ->> 'commit' as "commit" from checkpoint where repositoryId = ? and chatId = ? and substr(id, 1, ?) = ? order by rowid desc`)
      .all(repositoryId, chatId, begin.length, begin)
      .map((row) => ({ id: String(row.id), commit: String(row.commit) }));
  }

  /** Chats that were removed before this time. */
  /** Those that `purgeRemoved` would delete. */
  removedChats(now: number): Chat[] {
    return this.read(Chat, `from chat where ${IS_OLD}`, now - KEEP_WITH_PROJECT, now - KEEP_REMOVED);
  }

  processes = (): AgentProcess[] => this.readProcesses('');

  private readProcesses(which: string, ...values: (string | number)[]): AgentProcess[] {
    return this.db
      .prepare(`select * from process ${which}`)
      .all(...values)
      .map(({ pid, group, started, program, mark }) => ({ pid: Number(pid), group: Number(group), started: String(started), program: String(program), mark: mark === null ? null : String(mark) }));
  }

  /** The last one that was written down. */
  lastProcess(): number {
    return Number(this.db.prepare('select max(rowid) as last from process').get()!.last ?? 0);
  }

  /**
   * Forgets all processes up to `last`, but for those with a mark and those with one of these numbers. There can be millions: so what stays is taken out
   * and put back, because emptying a whole table takes SQLite no time.
   */
  forgetProcesses(last: number, pids: number[]) {
    this.write(() => {
      const count = Number(this.db.prepare('select count(*) as count from process').get()!.count);
      const stay = this.readProcesses('where mark is not null or rowid > ? or pid in (select value from json_each(?))', last, JSON.stringify(pids));
      if (stay.length === count) return;
      this.db.exec('delete from process');
      for (const one of stay) this.addProcess(one);
    });
  }

  addProcess({ pid, group, started, program, mark }: AgentProcess) {
    this.db.prepare('insert or replace into process (pid, "group", started, program, mark) values (?, ?, ?, ?, ?)').run(pid, group, started, program, mark ?? null);
  }

  removeProcess({ pid, started }: AgentProcess) {
    this.db.prepare('delete from process where pid = ? and started = ?').run(pid, started);
  }

  item(id: string): Item | undefined {
    return this.read(Item, 'from item where id = ?', id)[0];
  }

  turns(chatId: string): Turn[] {
    return this.read(Turn, `from turn where chatId = ? and ${NOT_REMOVED} order by number`, chatId);
  }

  lastTurn(chatId: string): Turn | undefined {
    return this.lastTurns(chatId)[0];
  }

  /** One at most. */
  private lastTurns(chatId: string): Turn[] {
    return this.read(Turn, `from turn where chatId = ? and ${NOT_REMOVED} order by number desc limit 1`, chatId);
  }

  /** Of the open chat only: what waits for the user, and the last result. */
  lastItems(chatId: string): Item[] {
    return this.read(Item, `from item where chatId = ? and ${LAST_ITEMS} order by number`, chatId);
  }

  /** Numbers of rewound turns are not used again. */
  nextTurnNumber(chatId: string): number {
    return Number(this.db.prepare('select coalesce(max(number), 0) + 1 as next from turn where chatId = ?').get(chatId)!.next);
  }

  /** The oldest first. */
  workingTurns(): Turn[] {
    return this.read(Turn, `from turn where body ->> 'state' = 'working' order by rowid`);
  }

  items(chatId: string): Item[] {
    return this.read(Item, `from item where chatId = ? and ${NOT_REWOUND} order by number`, chatId);
  }

  itemsOfTurn(turnId: string): Item[] {
    return this.read(Item, 'from item where turnId = ? order by number', turnId);
  }

  nextItemNumber(chatId: string): number {
    const row = this.db.prepare('select coalesce(max(number), 0) + 1 as next from item where chatId = ?').get(chatId);
    return Number(row!.next);
  }

  snapshot(): Omit<Snapshot, 'remote' | 'specialists' | 'withSpecialists' | 'workersMode' | 'safeguards' | 'agents' | 'plugins' | 'lowRoom' | 'programs' | 'summary'> {
    return {
      projects: this.projects(),
      repositories: this.repositories(),
      chats: this.read(Chat, `from chat where ${NOT_REMOVED} and ${IS_WORKER} is null order by rowid`),
      workers: this.allWorkers(),
      tasks: this.read(Task, `from task where body ->> 'droppedAt' is null and ${NOT_REMOVED} order by body ->> 'number'`),
      turns: this.read(Turn, `from turn where (chatId, number) in (select chatId, max(number) from turn where ${NOT_REMOVED} group by chatId)`),
      items: this.read(Item, `from item where ${LAST_ITEMS} order by number`),
      prompts: this.prompts(),
      later: this.later(),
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

  /** In the order in which they were paired. */
  devices(): StoredDevice[] {
    return this.db.prepare('select body from device order by rowid').all().map(({ body }) => StoredDevice.parse(JSON.parse(String(body))));
  }

  /** Whose this is. The hash is of a long random text, so nobody can find one by how long this takes. */
  deviceWith(hash: string): { id: string; signsWith: SignsWith } | undefined {
    const row = this.db.prepare('select id, signsWith from device where hash = ?').get(hash);
    return row && { id: String(row.id), signsWith: row.signsWith === 'cookie' ? 'cookie' : 'token' };
  }

  addDevice(device: StoredDevice, hash: string, signsWith: SignsWith) {
    this.db.prepare('insert or ignore into device (id, hash, signsWith, body) values (?, ?, ?, ?)').run(device.id, hash, signsWith, JSON.stringify(device));
  }

  changeDevice(device: StoredDevice) {
    this.db.prepare('update device set body = ? where id = ?').run(JSON.stringify(device), device.id);
  }

  removeDevice(id: string) {
    this.db.prepare('delete from device where id = ?').run(id);
  }

  private put(kind: StoredKind, record: { id: string }, change: Change) {
    this.write(() => {
      this.db
        .prepare(`insert into ${kind} (id, body) values (?, ?) on conflict (id) do update set body = excluded.body`)
        .run(record.id, JSON.stringify(record));
      this.announce(change);
    });
  }

  private read<T>(schema: { parse(value: unknown): T }, query: string, ...values: (string | number)[]): T[] {
    const rows = this.db.prepare(`select body ${query}`).all(...values);
    return rows.map((row) => schema.parse(JSON.parse(String(row.body))));
  }

  /** The whole database under another name, before it becomes one that an older app cannot read. */
  private keepBefore(folder: string) {
    const name = `puffin-before-v${MIGRATIONS.length}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.db`;
    const making = join(folder, `${name}.part`);
    rmSync(making, { force: true });
    this.db.prepare('vacuum into ?').run(privateFile(making)); // It takes an empty file too.
    renameSync(making, join(folder, name));
  }

  private migrate(folder: string) {
    for (const name of readdirSync(folder)) {
      if (BEFORE.test(name) && Date.now() - statSync(join(folder, name)).mtimeMs > KEEP_BEFORE) rmSync(join(folder, name), { force: true });
    }
    const version = Number(this.db.prepare('pragma user_version').get()!.user_version);
    if (version > MIGRATIONS.length) {
      throw new ProblemError('data-newer', `This data was made by a newer version of the app (data version ${version}).`);
    }
    if (version > 0 && version < MIGRATIONS.length) this.keepBefore(folder);
    for (const [index, step] of MIGRATIONS.entries()) {
      if (index < version) continue;
      this.db.exec('begin');
      if (typeof step === 'string') this.db.exec(step);
      else step(this.db);
      this.db.exec(`pragma user_version = ${index + 1}; commit;`);
    }
  }
}

/** In what is received: a message of a plugin that the user took back. */
export const tookBackKey = (messageId: string) => `took-back:${messageId}`;

export const newId = () => randomUUID();
