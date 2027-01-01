import type { CallParams, CallResult, Contract, TopicParams, TopicValue } from '../src/plugin-api/index.ts';
import type { EnginePlugin } from '../src/plugin-api/index.ts';
import { fakeFetch } from '../src/plugins/fake-outside.ts';
import { fakePlugins } from '../src/plugins/fakes.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import type { AgentAdapter } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { startEngine, type EngineOptions } from '../src/engine/engine.ts';
import type { Copies } from '../src/engine/copies.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import type { FetchPlugin } from '../src/engine/plugin-git.ts';
import type { Queue } from '../src/engine/queue.ts';
import type { Store } from '../src/engine/store.ts';
import {
  chatStatus,
  emptyState,
  nextState,
  PROTOCOL_VERSION,
  readLines,
  repositoriesOf,
  type ClientState,
  type EngineMessage,
  type Hello,
  type Item,
  type Manifest,
  type Method,
  type Params,
  type Reply,
  type From,
} from '../src/protocol/index.ts';

// A real engine for each test, and a client that does what the preload and the window do.

/** The data folder of this test. */
export let folder: string;
let engine: Awaited<ReturnType<typeof startEngine>>;
export let replaced: ReturnType<typeof vi.fn<() => void>>;
const clients: TestClient[] = [];
export const KEY = 'k'.repeat(64);

/** Does what the preload and the window do, without a window. */
export class TestClient {
  state: ClientState = emptyState;
  seq: number | null = null;
  readonly messages: EngineMessage[] = [];
  isClosed = false;
  private readonly socket: Socket;
  private readonly watched = new Map<string, (value: unknown) => void>();
  /** Why each thing that was followed ended by itself. */
  readonly ended = new Map<string, string>();
  private readonly replies = new Map<number, (reply: Reply<never>) => void>();

  constructor(hello: Partial<Hello> = {}, from?: TestClient, key = KEY) {
    if (from) this.state = from.state;
    this.seq = from?.seq ?? null;
    this.socket = connect(join(folder, 'engine.sock'));
    this.socket.setEncoding('utf8');
    this.socket.on('data', readLines((line) => this.receive(JSON.parse(line) as EngineMessage), 1e9, () => {}));
    this.socket.on('error', () => {});
    this.socket.on('close', () => (this.isClosed = true));
    this.socket.write(`${key}\n`);
    this.write({ type: 'hello', protocol: PROTOCOL_VERSION, build: 'test', since: this.seq, ...hello });
    clients.push(this);
  }

  write(message: unknown) {
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  writeRaw(text: string) {
    this.socket.write(text);
  }

  close() {
    this.socket.destroy();
  }

  /** Does what the window half of a plugin does. */
  async call<C extends Contract, K extends keyof C['calls'] & string>({ manifest }: { manifest: Manifest; contract: C }, name: K, params: CallParams<C, K>) {
    return (await this.ask('callPlugin', { pluginId: manifest.id, name, params })).value as CallResult<C, K>;
  }

  lastWatch = '';

  /** The values that came, in order; more are added. */
  async watch<C extends Contract, K extends keyof C['topics'] & string>({ manifest }: { manifest: Manifest; contract: C }, topic: K, params: TopicParams<C, K>, watchId = `${topic}-${this.replies.size}`, from?: From) {
    const values: TopicValue<C, K>[] = [];
    this.lastWatch = watchId;
    this.watched.set(watchId, (value) => values.push(value as TopicValue<C, K>));
    await this.ask('watchPlugin', { watchId, pluginId: manifest.id, topic, params, ...(from && { from }) });
    return values;
  }

  request<M extends Method>(method: M, params: Params<M>): Promise<Reply<M>> {
    return new Promise((resolve) => {
      const id = this.replies.size;
      this.replies.set(id, resolve);
      this.write({ type: 'request', id, method, params });
    });
  }

  async ask<M extends Method>(method: M, params: Params<M>) {
    const reply = await this.request(method, params);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  chat(id: string) {
    return this.state.chats.get(id)!;
  }

  status(id: string) {
    return chatStatus(this.chat(id)).text;
  }

  texts(id: string) {
    return this.chat(id).items.flatMap((item) => (item.kind === 'text' ? [item.text] : []));
  }

  private receive(message: EngineMessage) {
    this.messages.push(message);
    if (message.type === 'reply') return this.replies.get(message.id)!(message.reply as Reply<never>);
    if (message.type === 'pong') return;
    if (message.type === 'plugin-ended') this.ended.set(message.watchId, message.problem.message);
    if (message.type === 'plugin') return void this.watched.get(message.watchId)?.(message.value);
    if (message.type === 'change' || (message.type === 'welcome' && message.snapshot)) this.seq = message.seq;
    this.state = nextState(this.state, message);
  }
}

export async function start(pace = 0, agent?: AgentAdapter | AgentAdapter[], idleTime?: number, real?: (store: Store, queue: Queue) => Copies, plugins: EnginePlugin[] = agent ? [] : fakePlugins(pace), fetchPlugin: FetchPlugin = fakeFetch(pace), more: Partial<EngineOptions> = {}) {
  const copies = new ScriptedCopies(pace);
  const agents = agent ? [agent].flat() : (['fake', 'codex', 'antigravity'] as const).map((id) => new FakeAgent(pace, id, copies));
  engine = await startEngine({ folder, socketPath: join(folder, 'engine.sock'), key: KEY, build: 'test', agents, hasStage: !agent, plugins, fetchPlugin, copies: real ?? copies, idleTime, onDone: replaced, ...more });
  isOn = true;
}
/** Whether one runs that nobody stopped. */
export let isOn = false;

/** As when the user quits Puffin. */
export const quit = () => engine.endPrograms();

export const stop = () => {
  isOn = false;
  return engine.close();
};

/** An agent of which a test writes the turn itself. */
export function agentThat(run: AgentAdapter['run'], describe = () => new FakeAgent().describe()): AgentAdapter {
  return { run, describe, onlyLooks: true };
}

/**
 * For what has to happen but is not measured: only the time limit of the test itself ends the wait, with the reason.
 *
 * A check can be dear, such as one that asks git and waits for it. The engine runs in the same process and
 * stands still meanwhile, so such a check rests four times as long as it took, and the engine has the rest.
 */
export function eventually(check: () => unknown, timeout = 25_000) {
  let next = 0;
  let failure: unknown;
  return vi.waitFor(() => {
    const began = performance.now();
    if (began < next) throw failure;
    const failed = (error: unknown) => {
      next = performance.now() + 4 * (performance.now() - began);
      failure = error;
      throw error;
    };
    try {
      const outcome = check();
      return outcome instanceof Promise ? outcome.catch(failed) : outcome;
    } catch (error) {
      return failed(error);
    }
  }, { timeout, interval: 5 });
}

export async function online(client = new TestClient()) {
  await eventually(() => expect(client.state.connection).toBe('online'));
  return client;
}

export async function openTrusted(client: TestClient, folder: string) {
  const { projectId } = await client.ask('addProject', { folder });
  const { id, brings, trustedAt } = firstOf(client, projectId);
  if (trustedAt === null) await client.ask('trustRepository', { repositoryId: id, brings });
  return projectId;
}

/** The repository in which the agents of a project start. */
export const firstOf = (client: TestClient, projectId = client.state.projects[0]!.id) =>
  repositoriesOf(client.state, client.state.projects.find((one) => one.id === projectId)!)[0]!;

export const naming = ({ chatId, turnId, id }: Item) => ({ chatId, turnId, itemId: id });

export async function startChat(client: TestClient, text: string) {
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text });
  return chatId;
}

/** Specialists with these names, for a team in which a test says what each does. */
export async function hire(client: TestClient, names: string[]) {
  for (const name of names) {
    if (client.state.specialists.some((one) => one.name === name)) continue;
    await client.ask('saveSpecialist', { specialist: { name, line: 'does what the test says', text: `You are ${name}.`, mayChange: true, agent: 'like-chat', model: 'strong', effortId: null, projectId: null } });
  }
}

export const until = (client: TestClient, chatId: string, status: string) =>
  eventually(() => expect(client.status(chatId)).toBe(status));

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-'));
  replaced = vi.fn();
  await start();
});
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  engine.close();
  rmSync(`${folder}-files`, { recursive: true, force: true });
  rmSync(folder, { recursive: true, maxRetries: 5 }); // Something that was still going on can write a last file.
});
