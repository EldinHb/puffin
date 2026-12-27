import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { LONG_REPLY } from '../src/engine/agents/fake.ts';
import { type Method } from '../src/protocol/index.ts';
import { eventually, folder, naming, online, openTrusted, start, startChat, stop, TestClient, until } from './engine-client.ts';
import { needsYou } from './records.ts';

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
  stop();
  await start(1);
  const follower = await online();
  const leaver = await online();
  const chatId = await startChat(follower, 'Give me a long reply');
  await eventually(() => expect(leaver.texts(chatId)[1]?.length).toBeGreaterThan(100));
  leaver.close();
  const missed = leaver.texts(chatId)[1]!.length;
  await until(follower, chatId, 'Done');

  const returned = await online(new TestClient({}, leaver));
  await eventually(() => expect(returned.seq).toBe(follower.seq));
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
  const pieces = client.messages.flatMap((message) => {
    if (message.type !== 'change') return [];
    if (message.change.type === 'text') return [message.change.text];
    const item = message.change.type === 'item' ? message.change.item : null;
    return item?.kind === 'text' && item.from === 'agent' ? [item.text] : [];
  });
  expect(pieces.length).toBeGreaterThan(2);
  expect(pieces.join('')).toBe(LONG_REPLY); // Each character went over the line once, however busy the computer is.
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
  stop();
  await start(3);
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
  stop();
  await start(1);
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

test('model and effort can change, and a model without that effort gets its own default', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  await client.ask('updateChat', { chatId, modelId: 'fake-small', title: 'New title' });
  expect(client.chat(chatId).chat).toMatchObject({ modelId: 'fake-small', effortId: null, title: 'New title' });
  await client.ask('updateChat', { chatId, modelId: 'fake-large' });
  expect(client.chat(chatId).chat).toMatchObject({ modelId: 'fake-large', effortId: 'medium' });
  expect(await client.request('updateChat', { chatId, modelId: 'other' })).toMatchObject({ problem: { code: 'invalid' } });
  // One that the user chose is not changed for another without a word.
  expect(await client.request('updateChat', { chatId, modelId: 'fake-small', effortId: 'high' })).toMatchObject({ problem: { code: 'invalid' } });
  expect(await client.request('updateChat', { chatId, effortId: 'other' })).toMatchObject({ problem: { code: 'invalid' } });
  expect(client.chat(chatId).chat).toMatchObject({ modelId: 'fake-large', effortId: 'medium' });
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
  expect(await client.request('toString' as Method, {})).toMatchObject({ problem: { code: 'invalid' } });
  expect(client.state.chats.size).toBe(0);
});

test('only this user can open the socket', () => {
  expect(statSync(folder).mode & 0o077).toBe(0);
});

test('a connection that says nothing is closed after five seconds', async () => {
  const silent = connect(join(folder, 'engine.sock'));
  const start = Date.now();
  await new Promise((resolve) => silent.once('close', resolve));
  expect(Date.now() - start).toBeGreaterThan(4000);
}, 8000);

test('the steps of a helper agent carry its name', async () => {
  const client = await online();
  const chatId = await startChat(client, 'helper');
  await until(client, chatId, 'Done');
  const steps = client.chat(chatId).items.flatMap((item) => (item.kind === 'step' ? [[item.title, item.helper, item.state]] : []));
  expect(steps).toEqual([
    ['Ask the helper agent Explore', null, 'done'],
    ['Search the code', 'Explore', 'done'],
    ['Read a file', 'Explore', 'done'],
  ]);
});
