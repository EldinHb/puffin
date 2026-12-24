import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { AgentAdapter, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent, LONG_REPLY } from '../src/engine/agents/fake.ts';
import { startEngine } from '../src/engine/engine.ts';
import { identify } from '../src/engine/leftovers.ts';
import { Store } from '../src/engine/store.ts';
import {
  chatStatus,
  emptyState,
  needsYou,
  nextState,
  PROTOCOL_VERSION,
  readLines,
  type Agent,
  type ClientState,
  type EngineMessage,
  type Hello,
  type Item,
  type Method,
  type Params,
  type Reply,
} from '../src/protocol/index.ts';

let folder: string;
let engine: Awaited<ReturnType<typeof startEngine>>;
let replaced: ReturnType<typeof vi.fn<() => void>>;
const clients: TestClient[] = [];

/** Does what the preload and the window do, without a window. */
class TestClient {
  state: ClientState = emptyState;
  seq: number | null = null;
  readonly messages: EngineMessage[] = [];
  private readonly socket: Socket;
  private readonly replies = new Map<number, (reply: Reply<never>) => void>();

  constructor(hello: Partial<Hello> = {}, from?: TestClient) {
    if (from) this.state = from.state;
    this.seq = from?.seq ?? null;
    this.socket = connect(join(folder, 'engine.sock'));
    this.socket.setEncoding('utf8');
    this.socket.on('data', readLines((line) => this.receive(JSON.parse(line) as EngineMessage)));
    this.write({ type: 'hello', protocol: PROTOCOL_VERSION, build: 'test', since: this.seq, ...hello });
    clients.push(this);
  }

  write(message: unknown) {
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  close() {
    this.socket.destroy();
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
    if (message.type === 'change' || (message.type === 'welcome' && message.snapshot)) this.seq = message.seq;
    this.state = nextState(this.state, message);
  }
}

const start = (pace = 0, agent: AgentAdapter = new FakeAgent(pace), idleTime?: number) =>
  startEngine({ folder, socketPath: join(folder, 'engine.sock'), build: 'test', agents: [agent], idleTime, onDone: replaced });

/** An agent of which a test writes the turn itself. */
function agentThat(run: AgentAdapter['run'], describe = () => new FakeAgent().describe()): AgentAdapter {
  return { run, describe };
}

async function online(client = new TestClient()) {
  await vi.waitFor(() => expect(client.state.connection).toBe('online'));
  return client;
}

async function openTrusted(client: TestClient, folder: string) {
  const { projectId } = await client.ask('addProject', { folder });
  const { brings, trustedAt } = client.state.projects.find((one) => one.id === projectId)!;
  if (trustedAt === null) await client.ask('trustProject', { projectId, brings });
  return projectId;
}

const naming = ({ chatId, turnId, id }: Item) => ({ chatId, turnId, itemId: id });

async function startChat(client: TestClient, text: string) {
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text });
  return chatId;
}

const until = (client: TestClient, chatId: string, status: string) =>
  vi.waitFor(() => expect(client.status(chatId)).toBe(status), { timeout: 4000, interval: 5 });

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-'));
  replaced = vi.fn();
  engine = await start();
});
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  engine.close();
  rmSync(folder, { recursive: true });
});

test('a message gets a streamed reply with steps and a result', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Fix the frost warning\nplease');
  expect(client.chat(chatId).chat).toMatchObject({ title: 'Fix the frost warning', effortId: 'high' });
  await until(client, chatId, 'Done');
  const { items, turns } = client.chat(chatId);
  expect(items.map((item) => item.kind)).toEqual(['text', 'text', 'step', 'step', 'step', 'step', 'text', 'result']);
  expect(items.every((item) => item.kind !== 'step' || item.state === 'done')).toBe(true);
  expect(turns).toMatchObject([{ number: 1, state: 'done', problem: null }]);
  expect(turns[0]!.endedAt).toBeGreaterThanOrEqual(turns[0]!.startedAt);
});

test('a client that followed, one that reconnected and a new one all have the same chat', async () => {
  engine.close();
  engine = await start(1);
  const follower = await online();
  const leaver = await online();
  const chatId = await startChat(follower, 'Give me a long reply');
  await vi.waitFor(() => expect(leaver.texts(chatId)[1]?.length).toBeGreaterThan(100));
  leaver.close();
  const missed = leaver.texts(chatId)[1]!.length;
  await until(follower, chatId, 'Done');

  const returned = await online(new TestClient({}, leaver));
  await vi.waitFor(() => expect(returned.seq).toBe(follower.seq));
  expect(returned.messages[0]).toMatchObject({ type: 'welcome', snapshot: null });
  const fresh = await online();
  expect(fresh.chat(chatId).loaded).toBe(false);
  await fresh.ask('loadChat', { chatId });

  expect(missed).toBeLessThan(LONG_REPLY.length);
  expect(follower.texts(chatId)[1]).toBe(LONG_REPLY);
  expect(returned.chat(chatId)).toEqual(follower.chat(chatId));
  expect(fresh.chat(chatId)).toEqual(follower.chat(chatId));
});

test('streaming sends pieces, not the whole text again', async () => {
  const client = await online();
  const chatId = await startChat(client, 'long');
  await until(client, chatId, 'Done');
  const bytes = JSON.stringify(client.messages).length;
  expect(client.messages.filter((message) => message.type === 'change' && message.change.type === 'text').length).toBeGreaterThan(1);
  expect(bytes).toBeLessThan(LONG_REPLY.length * 4);
});

test.each([
  [true, 'Installed. You can use it now.'],
  [false, 'Then I leave it out. Nothing was installed.'],
])('an approval waits for the user: %s', async (allowed, ending) => {
  const client = await online();
  const chatId = await startChat(client, 'needs approval');
  await until(client, chatId, 'Asks for approval');
  const [{ item }] = needsYou(client.state) as [ReturnType<typeof needsYou>[number]];
  await client.ask('answerApproval', { ...naming(item), allowed });
  await until(client, chatId, 'Done');
  expect(client.texts(chatId).at(-1)).toBe(ending);
  expect(client.chat(chatId).items.find((one) => one.id === item.id)).toMatchObject({ state: 'answered', allowed });
  expect(await client.request('answerApproval', { ...naming(item), allowed })).toMatchObject({ problem: { code: 'already-answered' } });
});

test('an answer counts only for the chat, turn and item it names, and unknown fields are refused', async () => {
  const client = await online();
  const [first, second] = [await startChat(client, 'approval one'), await startChat(client, 'approval two')];
  await until(client, first, 'Asks for approval');
  await until(client, second, 'Asks for approval');
  const [one, two] = needsYou(client.state).map(({ item }) => naming(item)) as [ReturnType<typeof naming>, ReturnType<typeof naming>];
  for (const wrong of [{ ...one, chatId: two.chatId }, { ...one, turnId: two.turnId }]) {
    expect(await client.request('answerApproval', { ...wrong, allowed: true })).toMatchObject({ problem: { code: 'not-found' } });
  }
  expect(await client.request('answerApproval', { ...one, allowed: true, always: true } as never)).toMatchObject({ problem: { code: 'invalid' } });
  expect(needsYou(client.state)).toHaveLength(2);
});

test('nothing runs in a folder before it is trusted, and trust is only for what was shown', async () => {
  const project = join(folder, 'project');
  mkdirSync(join(project, '.claude'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: project });
  writeFileSync(join(project, '.git/hooks/pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
  execFileSync('git', ['config', 'core.fsmonitor', './watch.sh'], { cwd: project });
  execFileSync('git', ['config', 'filter.x.clean', './clean.sh'], { cwd: project });
  const client = await online();
  const { projectId } = await client.ask('addProject', { folder: project });
  const shown = () => client.state.projects.find((one) => one.id === projectId)!;
  expect(shown().trustedAt).toBeNull();
  expect(shown().brings.map(({ kind, name }) => `${kind} ${name}`)).toEqual([
    'git-hook pre-commit',
    'git-fsmonitor core.fsmonitor',
    'git-filter filter.x.clean',
  ]);
  const chat = { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Hi' };
  expect(await client.request('startChat', chat)).toMatchObject({ problem: { code: 'not-trusted' } });
  expect(client.state.chats.size).toBe(0);

  const { brings } = shown();
  writeFileSync(join(project, '.claude/settings.json'), '{}');
  expect(await client.request('trustProject', { projectId, brings })).toMatchObject({ problem: { code: 'folder-changed' } });
  expect(shown()).toMatchObject({ trustedAt: null, brings: [{ kind: 'claude-settings', name: '.claude/settings.json' }, {}, {}, {}] });
  await client.ask('trustProject', { projectId, brings: shown().brings });
  expect((await client.request('startChat', chat)).ok).toBe(true);
});

test('a question takes only answers that fit', async () => {
  const client = await online();
  const chatId = await startChat(client, 'question');
  await until(client, chatId, 'Has a question');
  const ask = naming(needsYou(client.state)[0]!.item);
  const answer = (choices: string[], text: string | null = null) => client.request('answerQuestion', { ...ask, choices, text });
  for (const wrong of [answer([]), answer(['Never']), answer(['Tonight', 'The whole week'])]) {
    expect(await wrong).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  }
  expect(await answer(['Tonight'], 'and tomorrow')).toMatchObject({ ok: true });
  await until(client, chatId, 'Done');
  expect(client.texts(chatId).at(-1)).toContain('Tonight, and tomorrow');
});

test('a failed turn says why, and the chat can go on', async () => {
  const client = await online();
  const chatId = await startChat(client, 'error');
  await until(client, chatId, 'Failed');
  expect(client.chat(chatId).turns[0]!.problem).toMatchObject({ code: 'agent-failed' });
  await client.ask('continueChat', { chatId });
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).turns).toHaveLength(2);
  expect(await client.request('continueChat', { chatId })).toMatchObject({ problem: { code: 'nothing-to-continue' } });
});

test('stopping ends the turn and closes what was open', async () => {
  const client = await online();
  const chatId = await startChat(client, 'approval');
  await until(client, chatId, 'Asks for approval');
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  expect(client.chat(chatId).turns[0]).toMatchObject({ stoppedBy: 'user', problem: null });
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ kind: 'approval', state: 'expired', allowed: null });
  await client.ask('sendMessage', { chatId, text: 'question' });
  await until(client, chatId, 'Has a question');
});

test('a message during a turn goes to the agent when it can take it', async () => {
  engine.close();
  engine = await start(3);
  const client = await online();
  const chatId = await startChat(client, 'Fix it');
  await client.ask('sendMessage', { chatId, text: 'And the docs' });
  expect(client.chat(chatId).chat.waiting).toMatchObject([{ text: 'And the docs' }]);
  await until(client, chatId, 'Done');
  const chat = client.chat(chatId);
  expect(chat.chat.waiting).toEqual([]);
  expect(chat.turns).toHaveLength(1);
  const place = client.texts(chatId).indexOf('And the docs');
  expect(client.texts(chatId)[place + 1]).toContain('You also wrote: “And the docs”');
  expect(chat.turns[0]!.usage).toMatchObject({ cachedTokens: 10_000, dollars: expect.any(Number) as number });
});

test('a message the agent cannot take waits for the end of the turn, or can be taken back', async () => {
  engine.close();
  engine = await start(1);
  const client = await online();
  const chatId = await startChat(client, 'long');
  await client.ask('sendMessage', { chatId, text: 'Never mind' });
  await client.ask('sendMessage', { chatId, text: 'question' });
  const messageId = client.chat(chatId).chat.waiting[0]!.id;
  expect(await client.ask('takeBackMessage', { chatId, messageId })).toEqual({ text: 'Never mind' });
  expect(await client.request('takeBackMessage', { chatId, messageId })).toMatchObject({ problem: { code: 'already-delivered' } });
  await until(client, chatId, 'Has a question');
  expect(client.chat(chatId).turns.map((turn) => turn.state)).toEqual(['done', 'working']);
  expect(client.texts(chatId)).toEqual(['long', LONG_REPLY, 'question']);
});

test('after stop a message keeps waiting, also through a restart, until the user acts', async () => {
  const client = await online();
  const chatId = await startChat(client, 'approval');
  await until(client, chatId, 'Asks for approval');
  await client.ask('sendMessage', { chatId, text: 'First' });
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  client.close();
  engine.close();
  engine = await start();
  const back = await online();
  expect(back.chat(chatId).chat.waiting).toMatchObject([{ text: 'First' }]);
  expect(back.status(chatId)).toBe('Stopped');
  await back.ask('sendWaiting', { chatId });
  await until(back, chatId, 'Done');
  expect(back.chat(chatId).chat.waiting).toEqual([]);
  expect(back.texts(chatId)[0]).toBe('First');
  expect(await back.request('sendWaiting', { chatId })).toMatchObject({ ok: false });
});

test('a removed chat stops, disappears everywhere, and can be brought back', async () => {
  const client = await online();
  const chatId = await startChat(client, 'question');
  await until(client, chatId, 'Has a question');
  await client.ask('removeChat', { chatId });
  expect(client.state.chats.size).toBe(0);
  expect(needsYou(client.state)).toEqual([]);
  expect(await client.request('sendMessage', { chatId, text: 'Hi' })).toMatchObject({ problem: { code: 'not-found' } });
  expect((await online()).state.chats.size).toBe(0);

  await client.ask('restoreChat', { chatId });
  await until(client, chatId, 'Stopped');
  expect(client.chat(chatId).loaded).toBe(false);
  await client.ask('loadChat', { chatId });
  expect(client.texts(chatId)).toEqual(['question']);
});

test('after a crash the turn is stopped, its question expires and the chat can continue', async () => {
  engine.close();
  const store = new Store(folder);
  store.putProject({ id: 'p', name: 'p', folder, createdAt: 1, noCheckpoints: null, trustedAt: 1, brings: [] });
  store.putChat({ id: 'c', projectId: 'p', title: 'c', agentId: 'fake', modelId: 'fake-small', effortId: null, createdAt: 1, updatedAt: 1, waiting: [], removedAt: null });
  store.putTurn({ id: 't', chatId: 'c', number: 1, state: 'working', stoppedBy: null, problem: null, startedAt: 1, endedAt: null, checkpointId: null, checkpointGaps: [], usage: null });
  const item = { chatId: 'c', turnId: 't', createdAt: 1 };
  store.putItem({ ...item, id: 's', number: 1, kind: 'step', action: 'command', title: 'x', detail: null, note: null, output: null, state: 'working' });
  store.putItem({ ...item, id: 'a', number: 2, kind: 'approval', title: 'x', detail: 'x', note: null, reason: null, state: 'open', allowed: null });
  store.close();

  engine = await start();
  const client = await online();
  await client.ask('loadChat', { chatId: 'c' });
  expect(client.chat('c').turns).toMatchObject([{ state: 'stopped', stoppedBy: 'engine' }]);
  expect(client.chat('c').items).toMatchObject([{ state: 'stopped' }, { state: 'expired' }]);
  await client.ask('continueChat', { chatId: 'c' });
  await until(client, 'c', 'Done');
});

test('model and effort can change, and a model without that effort gets its own default', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  await client.ask('updateChat', { chatId, modelId: 'fake-small', title: 'New title' });
  expect(client.chat(chatId).chat).toMatchObject({ modelId: 'fake-small', effortId: null, title: 'New title' });
  await client.ask('updateChat', { chatId, modelId: 'fake-large' });
  expect(client.chat(chatId).chat).toMatchObject({ modelId: 'fake-large', effortId: 'medium' });
  expect(await client.request('updateChat', { chatId, modelId: 'other' })).toMatchObject({ problem: { code: 'invalid' } });
});

test('requests that make no sense are refused with a reason', async () => {
  const client = await online();
  const file = join(folder, 'file');
  writeFileSync(file, '');
  mkdirSync(join(folder, 'project'));
  const { projectId } = await client.ask('addProject', { folder: join(folder, 'project') });
  expect(await client.ask('addProject', { folder: join(folder, 'project', '.') })).toEqual({ projectId });
  for (const wrong of [file, join(folder, 'missing'), '.']) {
    expect(await client.request('addProject', { folder: wrong })).toMatchObject({ problem: { code: 'folder-missing' } });
  }
  await openTrusted(client, join(folder, 'project'));
  const chat = { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null };
  expect(await client.request('startChat', { ...chat, text: '  ' })).toMatchObject({ problem: { message: 'Write a message first.' } });
  expect(await client.request('startChat', { ...chat, agentId: 'x', text: 'Hi' })).toMatchObject({ problem: { code: 'agent-unavailable' } });
  expect(await client.request('stopTurn', { chatId: '' })).toMatchObject({ problem: { code: 'invalid' } });
  expect(await client.request('sendMessage', { chatId: 'x', text: 'Hi' })).toMatchObject({ problem: { code: 'not-found' } });
  expect(await client.request('toString' as Method, {} as never)).toMatchObject({ problem: { code: 'invalid' } });
  expect(client.state.chats.size).toBe(0);
});

test('an engine of another version refuses, finishes its turns and makes room', async () => {
  engine.close();
  engine = await start(1);
  const client = await online();
  const working = await startChat(client, 'long');
  const waiting = await startChat(client, 'question');
  await until(client, waiting, 'Has a question');

  const newer = new TestClient({ build: 'newer' });
  await vi.waitFor(() => expect(newer.messages).toMatchObject([{ type: 'refused', problem: { code: 'engine-replaced' } }]));
  expect(client.status(working)).toBe('Working');
  expect(replaced).not.toHaveBeenCalled();
  await until(client, working, 'Done');
  await vi.waitFor(() => expect(replaced).toHaveBeenCalledOnce());
});

test('a turn gets a checkpoint first, and its result shows only what the turn changed', async () => {
  engine.close();
  const project = join(folder, 'project');
  mkdirSync(project);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
  git('init', '-q');
  writeFileSync(join(project, 'mine.txt'), 'work of the user\n');
  engine = await start(0, agentThat(({ folder, prompt }) => {
    writeFileSync(join(folder, 'agent.txt'), 'one\ntwo\n');
    return prompt === 'fail' ? Promise.reject(new Error('expected in this test')) : Promise.resolve();
  }));
  const client = await online();
  const projectId = await openTrusted(client, project);
  const chat = { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null };
  const { chatId } = await client.ask('startChat', { ...chat, text: 'fail' });
  await until(client, chatId, 'Failed');
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ kind: 'result', files: [{ path: 'agent.txt', added: 2, removed: 0 }] });
  const id = client.chat(chatId).turns[0]!.checkpointId;
  expect(git('ls-tree', '--name-only', `refs/puffin/checkpoints/${id}`)).toBe('mine.txt\n');
  expect(client.state.projects[0]!.noCheckpoints).toBeNull();

  // The same content again is no change, so there is no second result.
  await client.ask('sendMessage', { chatId, text: 'again' });
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).items.filter((item) => item.kind === 'result')).toHaveLength(1);
});

test('without git the turn works and the project says why there is no checkpoint', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  expect(client.state.projects[0]!.noCheckpoints).toMatchObject({ code: 'no-git' });
  expect(client.chat(chatId).turns[0]!.checkpointId).toBeNull();
});

test('the agent gets its session back in the next turn, also after a restart', async () => {
  engine.close();
  const sessions: TurnInput['session'][] = [];
  const agent = agentThat(({ session }, events) => {
    sessions.push(session);
    events.session('session-1');
    return Promise.resolve();
  });
  engine = await start(0, agent);
  let client = await online();
  const chatId = await startChat(client, 'one');
  await until(client, chatId, 'Done');
  client.close();
  engine.close();
  engine = await start(0, agent);
  client = await online();
  await client.ask('sendMessage', { chatId, text: 'two' });
  await vi.waitFor(() => expect(sessions).toEqual([null, 'session-1']));
  await until(client, chatId, 'Done');
});

test('a process that outlived a crash is ended before anything else, and no other one', async () => {
  engine.close();
  const sleeper = () => spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  const [leftover, other] = [sleeper(), sleeper()];
  try {
    const store = new Store(folder);
    store.addProcess(identify(leftover.pid!)!);
    store.addProcess({ pid: other.pid!, started: 'another time' });
    store.close();
    engine = await start();
    await vi.waitFor(() => expect(leftover.signalCode).toBe('SIGTERM'));
    expect(other.signalCode).toBeNull();
  } finally {
    leftover.kill();
    other.kill();
  }
});

test('it stops when no window is open and nothing runs, not before', async () => {
  engine.close();
  engine = await start(0, new FakeAgent(), 300);
  const client = await online();
  const chatId = await startChat(client, 'question');
  await until(client, chatId, 'Has a question');
  await new Promise((resolve) => setTimeout(resolve, 800));
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 800));
  expect(replaced).not.toHaveBeenCalled(); // The question keeps it alive.
  const back = await online();
  await back.ask('stopTurn', { chatId });
  await until(back, chatId, 'Stopped');
  back.close();
  await vi.waitFor(() => expect(replaced).toHaveBeenCalledOnce(), { timeout: 3000 });
});

test('an agent with a problem is noticed again when the problem is gone', async () => {
  engine.close();
  let problem: Agent['problem'] = { code: 'agent-not-installed', message: 'Not there.', fix: null };
  const ready = await new FakeAgent().describe();
  engine = await start(0, agentThat(() => Promise.resolve(), () => Promise.resolve({ ...ready, problem })));
  const client = await online();
  await vi.waitFor(() => expect(client.state.agents[0]?.problem).toMatchObject({ code: 'agent-not-installed' }));
  await expect(startChat(client, 'Hello')).rejects.toThrow('Not there.');
  problem = null;
  await vi.waitFor(() => expect(client.state.agents[0]?.problem).toBeNull(), { timeout: 7000, interval: 100 });
}, 10_000);

test('only this user can open the socket', () => {
  expect(statSync(folder).mode & 0o077).toBe(0);
});
