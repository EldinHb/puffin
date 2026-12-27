import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { testsOf, type LimitItem, type Params, type ResultItem } from '../src/protocol/index.ts';
import { eventually, firstOf, folder, naming, online, openTrusted, start, stop, TestClient, until } from './engine-client.ts';
import { needsYou } from './records.ts';

// A job from the first message to Accept: the records and what a window sees. The copies are scripted.

const results = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is ResultItem => item.kind === 'result');
const states = (client: TestClient, chatId: string) => results(client, chatId).map(({ state }) => state);
const last = (client: TestClient, chatId: string) => results(client, chatId).at(-1)!;
const need = (client: TestClient) => needsYou(client.state).map(({ item }) => item.kind);

async function begin(text: string, { commands = {}, ...chat }: { commands?: Partial<Params<'updateRepository'>> } & Partial<Params<'startChat'>> = {}) {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  const projectId = await openTrusted(client, folder);
  const repositoryId = firstOf(client, projectId).id;
  await client.ask('updateRepository', { repositoryId, ...commands });
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text, ...chat });
  return { client, chatId, projectId, repositoryId, say: (more: string) => client.ask('sendMessage', { chatId, text: more }) };
}

test('a job is set up in its own copy, tested, shown and accepted', async () => {
  stop();
  await start(1);
  const { client, chatId, repositoryId } = await begin('A job', { commands: { setup: 'npm ci', test: 'npm test' } });
  await until(client, chatId, 'Running the tests');
  expect(need(client)).toEqual([]);
  expect(client.chat(chatId).chat.repositories[0]!.worktree).toMatchObject({ target: 'main', uncommitted: 2, isReady: true });
  expect(client.chat(chatId).items.filter((item) => item.kind === 'step').slice(0, 2)).toMatchObject([
    { title: 'Make a copy to work in', state: 'done' },
    { title: 'Set up the copy', detail: 'npm ci', state: 'done' },
  ]);
  await until(client, chatId, 'Ready to accept');
  expect(need(client)).toEqual(['result']);
  const result = last(client, chatId);
  expect(result).toMatchObject({
    state: 'open',
    repositories: [{ repositoryId, files: [{ path: 'src/frost/warning.ts', change: 'changed' }], tests: { command: 'npm test', state: 'passed', output: '43 passed in 1.8 s' } }],
  });
  const diff = await client.ask('loadDiff', { ...naming(result), repositoryId, path: 'src/frost/warning.ts' });
  expect([diff.before, diff.after].map((text) => text?.includes('dayIn'))).toEqual([false, true]);
  expect(await client.request('loadDiff', { ...naming(result), repositoryId, path: '../secret' })).toMatchObject({ problem: { code: 'not-found' } });

  await client.ask('acceptResult', naming(result));
  expect(last(client, chatId)).toMatchObject({ state: 'accepted', problem: null, repositories: [{ accepted: { branch: 'main' } }] });
  expect(client.status(chatId)).toBe('Accepted');
  expect(need(client)).toEqual([]);
  expect(await client.request('acceptResult', naming(result))).toMatchObject({ problem: { code: 'already-answered' } });
  // A window that comes later sees the same without opening the chat.
  expect((await online()).status(chatId)).toBe('Accepted');
});

test('a later result holds everything, and a turn that changes nothing leaves the open one', async () => {
  const { client, chatId, say } = await begin('A job');
  await until(client, chatId, 'Ready to accept');
  const first = last(client, chatId);
  await say('Tell me why');
  await until(client, chatId, 'Ready to accept');
  expect(last(client, chatId)).toBe(first);
  await say('More');
  await eventually(() => expect(states(client, chatId)).toEqual(['replaced', 'open']));
  expect(last(client, chatId).repositories[0]!.files).toHaveLength(2);
  expect(await client.request('acceptResult', naming(first))).toMatchObject({ problem: { code: 'already-answered' } });
});

test('failed tests are said, and tests that a message cuts short run again later', async () => {
  const { client, chatId, repositoryId, say } = await begin('A job', { commands: { test: 'fail' } });
  await until(client, chatId, 'Tests failed');
  expect(need(client)).toEqual(['result']);
  stop();
  await start(1);
  await online(new TestClient({}, client));
  const again = await online();
  await again.ask('updateRepository', { repositoryId, test: 'npm test' });
  await again.ask('loadChat', { chatId });
  await eventually(() => expect(again.state.agents).toHaveLength(3));
  await again.ask('sendMessage', { chatId, text: 'More' });
  await until(again, chatId, 'Running the tests');
  await again.ask('sendMessage', { chatId, text: 'Tell me why' });
  expect(testsOf(last(again, chatId))).toBe('stopped');
  await until(again, chatId, 'Ready to accept');
  expect(testsOf(last(again, chatId))).toBe('passed');
  expect(say).toBeDefined();
});

test('Accept that is not possible changes nothing, and the agent can solve what clashes', async () => {
  const editing = await begin('A job in a file I am editing');
  await until(editing.client, editing.chatId, 'Ready to accept');
  const result = naming(last(editing.client, editing.chatId));
  expect(await editing.client.request('acceptResult', result)).toMatchObject({ problem: { code: 'cannot-accept', message: expect.stringContaining('src/frost/warning.ts') as unknown } });
  expect(editing.client.status(editing.chatId)).toBe('Cannot be accepted yet');
  // A window that comes later sees it too.
  expect((await online()).status(editing.chatId)).toBe('Cannot be accepted yet');
  await editing.client.ask('acceptResult', result);
  expect(last(editing.client, editing.chatId)).toMatchObject({ state: 'accepted', problem: null });

  const { client, chatId } = await begin('A job that will clash');
  await until(client, chatId, 'Ready to accept');
  expect(await client.request('acceptResult', naming(last(client, chatId)))).toMatchObject({ problem: { code: 'conflict' } });
  await client.ask('throwAwayResult', naming(last(client, chatId)));
  await client.ask('bringBackResult', naming(last(client, chatId)));
  expect(client.status(chatId)).toBe('Ready to accept');
  await client.ask('solveConflict', naming(last(client, chatId)));
  expect(client.status(chatId)).toBe('Working');
  await eventually(() => expect(states(client, chatId)).toEqual(['replaced', 'open']));
  await until(client, chatId, 'Ready to accept');
  await client.ask('acceptResult', naming(last(client, chatId)));
});

test('what is thrown away comes back until work goes on', async () => {
  const { client, chatId, say } = await begin('A job');
  await until(client, chatId, 'Ready to accept');
  const result = naming(last(client, chatId));
  await client.ask('throwAwayResult', result);
  expect(client.status(chatId)).toBe('Thrown away');
  await client.ask('bringBackResult', result);
  expect(client.status(chatId)).toBe('Ready to accept');
  await client.ask('throwAwayResult', result);
  await say('Tell me why');
  expect(last(client, chatId).canBringBack).toBe(false);
  await until(client, chatId, 'Done');
  expect(await client.request('bringBackResult', result)).toMatchObject({ problem: { code: 'too-late' } });
});

test('rewind takes turns and their work away, and undo brings them back until the next message', async () => {
  const { client, chatId, say } = await begin('A job');
  await until(client, chatId, 'Ready to accept');
  await say('More');
  await eventually(() => expect(states(client, chatId)).toEqual(['replaced', 'open']));
  await until(client, chatId, 'Ready to accept');
  const before = client.chat(chatId);
  const second = before.turns[1]!;
  expect(await client.ask('rewind', { chatId, turnId: second.id })).toEqual({ text: 'More' });
  expect(client.chat(chatId).turns).toHaveLength(1);
  expect(states(client, chatId)).toEqual(['open']);
  expect(client.chat(chatId).items.some((item) => item.turnId === second.id)).toBe(false);
  // The same for a window that comes later, before and after it opens the chat.
  const other = await online();
  expect([other.status(chatId), other.chat(chatId).turns.length]).toEqual(['Ready to accept', 1]);
  await other.ask('loadChat', { chatId });
  expect(other.texts(chatId)).toEqual(client.texts(chatId));

  await client.ask('undoRewind', { chatId });
  expect(client.chat(chatId)).toEqual(before);
  expect(await client.request('undoRewind', { chatId })).toMatchObject({ problem: { code: 'too-late' } });

  await client.ask('rewind', { chatId, turnId: before.turns[0]!.id });
  expect(client.status(chatId)).toBe('New');
  await say('Other work');
  await until(client, chatId, 'Ready to accept');
  expect(client.chat(chatId).turns.map(({ number }) => number)).toEqual([3]);
  expect(last(client, chatId).repositories[0]!.files).toHaveLength(1);
  expect(client.chat(chatId).chat).toMatchObject({ rewoundAt: null, used: { dollars: expect.closeTo(0.036, 2) as unknown } });
});

test('at the limit the work stops, and goes on when the user allows more', async () => {
  const { client, chatId, say } = await begin('An expensive job', { limit: 3 });
  await until(client, chatId, 'Stopped at its limit');
  const { turns, items } = client.chat(chatId);
  expect(turns[0]).toMatchObject({ state: 'stopped', stoppedBy: 'limit' });
  const card = items.find((item): item is LimitItem => item.kind === 'limit')!;
  expect(card).toMatchObject({ limit: 3, used: expect.closeTo(4, 0) as unknown, state: 'open' });
  expect(need(client)).toEqual(['limit']);
  expect(await client.request('answerLimit', { ...naming(card), limit: 4 })).toMatchObject({ problem: { code: 'invalid' } });
  await client.ask('answerLimit', { ...naming(card), limit: null });
  expect(client.status(chatId)).toBe('Stopped');

  // A message waits until there is room again, also after a restart.
  await say('Go on');
  expect(client.status(chatId)).toBe('Stopped at its limit');
  stop();
  await start();
  const again = await online();
  await eventually(() => expect(again.state.agents).toHaveLength(3));
  expect(again.chat(chatId).chat.waiting).toMatchObject([{ text: 'Go on' }]);
  const second = needsYou(again.state)[0]!.item;
  await again.ask('answerLimit', { ...naming(second), limit: 10 });
  await until(again, chatId, 'Ready to accept');
  expect(again.chat(chatId).chat).toMatchObject({ limit: 10, waiting: [] });
});

test('at the limit the user can go on without one, and take it away while the agent works', async () => {
  const { client, chatId } = await begin('An expensive job', { limit: 3 });
  await until(client, chatId, 'Stopped at its limit');
  const card = () => client.chat(chatId).items.find((item): item is LimitItem => item.kind === 'limit')!;
  await client.ask('answerLimit', { ...naming(card()), limit: 'none' });
  expect(card()).toMatchObject({ state: 'answered', raisedTo: 'none' });
  await until(client, chatId, 'Ready to accept');
  expect(client.chat(chatId).chat.limit).toBeNull();

  const other = await begin('An expensive job', { limit: 5 });
  await until(other.client, other.chatId, 'Working');
  await other.client.ask('updateChat', { chatId: other.chatId, limit: null });
  await until(other.client, other.chatId, 'Ready to accept');
});

test('another limit in the chat counts at once, and answers the open question', async () => {
  const { client, chatId } = await begin('An expensive job', { limit: 3 });
  await until(client, chatId, 'Stopped at its limit');
  await client.ask('updateChat', { chatId, limit: 20 });
  expect(client.status(chatId)).toBe('Stopped');
  await client.ask('continueChat', { chatId });
  await until(client, chatId, 'Ready to accept');
});

test('a setup that fails stops the work before the agent has the message', async () => {
  const { client, chatId, repositoryId } = await begin('A job', { commands: { setup: 'fail' } });
  await until(client, chatId, 'Failed');
  expect(client.chat(chatId).turns[0]!.problem).toMatchObject({ code: 'setup-failed' });
  expect(client.chat(chatId).chat.repositories[0]!.worktree).toMatchObject({ isReady: false });
  await client.ask('updateRepository', { repositoryId, setup: null });
  await client.ask('continueChat', { chatId });
  await until(client, chatId, 'Ready to accept');
  expect(client.texts(chatId).join('\n')).toContain('You asked: “A job”');
});

test('a chat in the folder itself has no Accept and no rewind', async () => {
  const { client, chatId } = await begin('Hello');
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).chat.repositories[0]!.worktree).toBeNull();
  expect(last(client, chatId).state).toBe('shown');
  expect(need(client)).toEqual([]);
  expect(await client.request('acceptResult', naming(last(client, chatId)))).toMatchObject({ problem: { code: 'invalid' } });
  expect(await client.request('rewind', { chatId, turnId: client.chat(chatId).turns[0]!.id })).toMatchObject({ problem: { code: 'invalid' } });
});

test('agents differ: one takes no messages while it works, and one has no known price', async () => {
  stop();
  await start(5);
  const { client, chatId, say } = await begin('A job', { agentId: 'antigravity', modelId: 'fake-gemini' });
  const agent = client.state.agents.find(({ id }) => id === 'antigravity')!;
  expect(agent).toMatchObject({ takesMessages: false, warnings: [expect.any(String), expect.any(String)] as unknown[] });
  await say('Tell me why');
  await eventually(() => expect(client.chat(chatId).turns).toHaveLength(2));
  expect(client.texts(chatId).join('\n')).not.toContain('You also wrote');

  const codex = await begin('An expensive job', { agentId: 'codex', modelId: 'fake-codex', limit: 1 });
  await until(codex.client, codex.chatId, 'Ready to accept');
  expect(codex.client.chat(codex.chatId).chat.used).toMatchObject({ dollars: null, outputTokens: expect.any(Number) as unknown });
});

test('a removed chat comes back with its open result', async () => {
  const { client, chatId } = await begin('A job');
  await until(client, chatId, 'Ready to accept');
  await client.ask('removeChat', { chatId });
  expect(need(client)).toEqual([]);
  await client.ask('restoreChat', { chatId });
  expect(client.status(chatId)).toBe('Ready to accept');
});

test('a repository keeps its commands, and only files inside it can be copied', async () => {
  const client = await online();
  const inner = join(folder, 'inner');
  mkdirSync(inner);
  const projectId = await openTrusted(client, inner);
  const one = () => firstOf(client, projectId);
  const repositoryId = one().id;
  expect(one()).toMatchObject({ setup: null, test: null, copies: [], noWorktrees: { code: 'no-git' } });
  await client.ask('updateRepository', { repositoryId, setup: 'npm ci', copies: ['.env', './.env', 'config/local.json'] });
  await client.ask('updateRepository', { repositoryId, test: 'npm test' });
  expect(one()).toMatchObject({ setup: 'npm ci', test: 'npm test', copies: ['.env', 'config/local.json'] });
  for (const path of ['../.env', '/etc/passwd', 'a/../../b', '.git/config', '.']) {
    expect(await client.request('updateRepository', { repositoryId, copies: [path] })).toMatchObject({ problem: { code: 'invalid' } });
  }
  await client.ask('updateRepository', { repositoryId, setup: null });
  expect(one().setup).toBeNull();
});
