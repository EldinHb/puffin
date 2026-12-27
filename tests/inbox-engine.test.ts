import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Store } from '../src/engine/store.ts';
import { inboxOf, type Item } from '../src/protocol/index.ts';
import { aChat, aProject, aRepository, aTurn } from './records.ts';
import { eventually, folder, online, openTrusted, start, startChat, stop, until, type TestClient } from './engine-client.ts';

const HOUR = 3600_000;
const garden = () => {
  const path = join(folder, 'garden');
  mkdirSync(path, { recursive: true });
  return path;
};
const chatIn = async (client: TestClient, projectId: string, text = 'long') => (await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text })).chatId;
const now = (client: TestClient, time = Date.now()) => inboxOf(client.state, time).now.flatMap(({ all }) => all);
const later = (client: TestClient, time = Date.now()) => inboxOf(client.state, time).later.flatMap(({ all }) => all);

test('an answer waits until it was seen, also over a restart, and a new turn is a new one', async () => {
  let client = await online();
  const chatId = await chatIn(client, await openTrusted(client, garden()));
  await eventually(() => expect(now(client)).toMatchObject([{ kind: 'answer', chatId }]));
  const [first] = now(client);
  client.close();
  stop();
  await start();
  client = await online();
  expect(now(client)).toMatchObject([{ id: first!.id, version: first!.version }]);

  await client.ask('sendMessage', { chatId, text: 'long' });
  await eventually(() => expect(now(client)[0]?.version).not.toBe(first!.version));
  await until(client, chatId, 'Done');
  // What was seen was the one before.
  await client.ask('seeChat', { chatId, turnId: first!.version });
  await eventually(() => expect(now(client)).toHaveLength(1));
  await client.ask('seeChat', { chatId, turnId: now(client)[0]!.version });
  expect(now(client)).toEqual([]);
});

test('a turn that failed waits until the user leaves it', async () => {
  const client = await online();
  const failed = await chatIn(client, await openTrusted(client, garden()), 'error');
  await eventually(() => expect(now(client)).toMatchObject([{ kind: 'failed', chatId: failed }]));
  await client.ask('seeChat', { chatId: failed, turnId: now(client)[0]!.version });
  expect(now(client)).toEqual([]);
});

test('a turn that the user stopped does not wait', async () => {
  const client = await online();
  const chatId = await chatIn(client, await openTrusted(client, garden()), 'approval');
  await until(client, chatId, 'Asks for approval');
  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  expect(now(client)).toEqual([]);
});

test('a turn that Puffin itself cut off waits, also in the middle of a question, until the user goes on or leaves it', async () => {
  let client = await online();
  const projectId = await openTrusted(client, garden());
  const asks = await chatIn(client, projectId, 'approval');
  const writes = await chatIn(client, projectId, 'long');
  await until(client, asks, 'Asks for approval');
  await until(client, writes, 'Working');
  client.close();
  stop();
  await start();
  client = await online();
  expect(now(client).map(({ kind, chatId }) => [kind, chatId]).sort()).toEqual([['cut', asks], ['cut', writes]].sort());
  await client.ask('seeChat', { chatId: writes, turnId: now(client).find(({ chatId }) => chatId === writes)!.version });
  expect(now(client)).toMatchObject([{ kind: 'cut', chatId: asks }]);
  await client.ask('continueChat', { chatId: asks });
  await until(client, asks, 'Done');
  expect(now(client)).toMatchObject([{ kind: 'answer', chatId: asks }]);
});

test('who decided about what a turn left behind has seen that turn, also for a window that opens later', () => {
  const path = join(folder, 'settled');
  mkdirSync(path);
  const store = new Store(path);
  store.putRepository(aRepository('p', { folder: path }));
  store.putProject(aProject('p'));
  const left = { result: 'thrown-away', limit: 'answered', 'pull-request': 'dropped', review: 'dropped' };
  const put = (kind: string, state: string) => store.putItem({ id: `${kind}-i`, chatId: kind, turnId: `${kind}-t`, number: 1, createdAt: 1, kind, state } as unknown as Item);
  for (const kind of Object.keys(left)) {
    store.putChat(aChat(kind, 'p', { unread: `${kind}-t` }));
    store.putTurn(aTurn(`${kind}-t`, kind, { state: 'done', endedAt: 2 }));
    put(kind, 'open');
  }
  store.putChat({ ...store.chat('review')!, unread: 'another' });
  expect(Object.keys(left).map((kind) => store.chat(kind)!.unread)).toEqual(['result-t', 'limit-t', 'pull-request-t', 'another']);
  for (const [kind, state] of Object.entries(left)) put(kind, state);
  expect(Object.keys(left).map((kind) => store.chat(kind)!.unread)).toEqual([undefined, undefined, undefined, 'another']);
  store.close();
});

test('Later is kept over a restart, comes back by itself, and Undo brings it back at once', async () => {
  let client = await online();
  const chatId = await chatIn(client, await openTrusted(client, garden()));
  await eventually(() => expect(now(client)).toHaveLength(1));
  const { id, version } = now(client)[0]!;
  await client.ask('putLater', { all: [{ id, version }], until: Date.now() + HOUR });
  expect([now(client).length, later(client).length]).toEqual([0, 1]);
  client.close();
  stop();
  await start();
  client = await online();
  expect([now(client).length, later(client).length]).toEqual([0, 1]);
  expect(now(client, Date.now() + 2 * HOUR)).toMatchObject([{ chatId }]);
  await client.ask('putLater', { all: [{ id, version }], until: null });
  expect([now(client).length, later(client).length]).toEqual([1, 0]);
});

test('an answer to something that was settled in the meantime is refused', async () => {
  const client = await online();
  const chatId = await chatIn(client, await openTrusted(client, garden()), 'approval');
  await until(client, chatId, 'Asks for approval');
  const [one] = now(client);
  const give = () => client.request('answerApproval', { chatId, turnId: one!.item!.turnId, itemId: one!.id, allowed: true });
  expect(await give()).toMatchObject({ ok: true });
  expect(await give()).toMatchObject({ ok: false });
});

test('an agent at its limit waits until the limit is over, also over a restart, and then for the user', async () => {
  stop();
  await start(0);
  const before = await online();
  const chatId = await startChat(before, 'use up the limit');
  await until(before, chatId, 'The agent is at its limit');
  const { problem, id } = before.chat(chatId).turns[0]!;
  expect(problem).toMatchObject({ code: 'agent-at-limit', until: expect.any(Number) as number });
  await before.ask('seeChat', { chatId, turnId: id });
  stop();
  await start(0);
  const client = await online();
  const at = (now: number) => inboxOf(client.state, now).now.map(({ id }) => id);
  expect(at(Date.now())).toEqual(['limit:fake']);
  expect(at(problem!.until!)).toEqual(['limit-over:fake']);
});
