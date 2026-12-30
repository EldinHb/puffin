import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { holdupOf } from '../src/protocol/index.ts';
import { eventually, folder, online, openTrusted, start, startChat, stop, until, type TestClient } from './engine-client.ts';
import { needsYou } from './records.ts';

// A message that is sent while the agent works: why it waits, and getting it there without waiting. With the fake agent, which
// plays a long step for each case: a command that writes, one that only waits, a thought without tools, and a helper agent.

/** A long step lasts `pace` times 500 milliseconds. */
async function working(text: string, pace = 20, agentId = 'fake') {
  stop();
  await start(pace);
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const modelId = agentId === 'fake' ? 'fake-large' : agentId === 'codex' ? 'fake-codex' : 'fake-gemini';
  const { chatId } = await client.ask('startChat', { projectId, agentId, modelId, effortId: null, text });
  return { client, chatId };
}

const atWork = (client: TestClient, chatId: string, detail: string) =>
  eventually(() => expect(client.chat(chatId).items).toContainEqual(expect.objectContaining({ kind: 'step', state: 'working', detail })));

const holdup = (client: TestClient, chatId: string) => holdupOf(client.state, chatId);

/** Sends one that waits, and returns its id. */
async function add(client: TestClient, chatId: string, text: string) {
  await client.ask('sendMessage', { chatId, text });
  return client.chat(chatId).chat.waiting.at(-1)!.id;
}

const sendNow = (client: TestClient, chatId: string, messageId: string) => client.request('sendWaitingNow', { chatId, messageId });

/** What the fake agent says it heard, in the order in which it did. */
const heard = (client: TestClient, chatId: string) => client.texts(chatId).flatMap((text) => /^You also wrote: “([^]*)”\. I take that along\.$/.exec(text)?.[1] ?? []);

test('a command that only waits is ended for it, and the agent goes on in the same turn', async () => {
  const { client, chatId } = await working('long wait');
  await atWork(client, chatId, 'sleep 600');
  const messageId = await add(client, chatId, 'Also the docs');
  await eventually(() => expect(holdup(client, chatId)).toEqual({ chatId, why: 'step', canSendNow: true, stops: 'command' }));

  expect(await sendNow(client, chatId, messageId)).toMatchObject({ ok: true });
  await until(client, chatId, 'Done');
  expect(heard(client, chatId)).toEqual(['Also the docs']);
  expect(client.chat(chatId).items).toContainEqual(expect.objectContaining({ kind: 'step', detail: 'sleep 600', state: 'failed', output: 'Ended to give the agent your message.' }));
  expect(client.chat(chatId).turns).toMatchObject([{ state: 'done', problem: null }]); // Not stopped, and no second turn.
  expect(client.texts(chatId).at(-1)).toBe('That command is over.');
  expect(client.chat(chatId).chat.waiting).toEqual([]);
  expect(holdup(client, chatId)).toBeUndefined();
});

test('a command that writes is never ended: the message goes when it is done', async () => {
  const { client, chatId } = await working('long build', 8);
  await atWork(client, chatId, 'npm run build');
  const messageId = await add(client, chatId, 'And the docs');
  await eventually(() => expect(holdup(client, chatId)).toEqual({ chatId, why: 'step', canSendNow: false, stops: null }));

  expect(await sendNow(client, chatId, messageId)).toMatchObject({ ok: false, problem: { code: 'busy', message: expect.stringContaining('cannot be ended halfway') as string } });
  expect(client.chat(chatId).chat.waiting).toMatchObject([{ text: 'And the docs' }]);
  await until(client, chatId, 'Done');
  expect(heard(client, chatId)).toEqual(['And the docs']);
  expect(client.chat(chatId).items).toContainEqual(expect.objectContaining({ kind: 'step', detail: 'npm run build', state: 'done' }));
});

test('a thought without tools is cut for it', async () => {
  const { client, chatId } = await working('long thought', 60);
  await eventually(() => expect(client.status(chatId)).toBe('Working'));
  const messageId = await add(client, chatId, 'Think of Tokyo too');
  await eventually(() => expect(holdup(client, chatId)).toEqual({ chatId, why: 'step', canSendNow: true, stops: null }));
  await sendNow(client, chatId, messageId);
  await eventually(() => expect(heard(client, chatId)).toEqual(['Think of Tokyo too']), 15_000); // Long before the thought would end.
});

test('several messages go in their order, whichever of them the user sends now', async () => {
  const { client, chatId } = await working('long wait');
  await atWork(client, chatId, 'sleep 600');
  await add(client, chatId, 'One');
  const second = await add(client, chatId, 'Two');
  await add(client, chatId, 'Three');
  await sendNow(client, chatId, second);
  await until(client, chatId, 'Done');
  expect(heard(client, chatId)).toEqual(['One', 'Two', 'Three']);
});

const POINTED = {
  address: 'http://localhost:3000/garden', title: 'Garden', window: { width: 800, height: 600 }, role: 'button', name: 'Share', tag: 'button', selector: 'button.share', text: 'OK', html: '<button>OK</button>',
  size: { width: 80, height: 30 }, color: 'black', background: 'white', font: 'sans-serif', component: null, source: null, picture: null,
};

test('what a message brings goes with it: files, and what it points at', async () => {
  const { client, chatId } = await working('long wait');
  await atWork(client, chatId, 'sleep 600');
  writeFileSync(join(folder, 'notes.txt'), 'frost on the tenth');
  const { file } = await client.ask('addFile', { file: { from: join(folder, 'notes.txt') } });
  await client.ask('sendMessage', { chatId, text: 'Look here', files: [file.id], pointed: POINTED });
  const messageId = client.chat(chatId).chat.waiting[0]!.id;
  await sendNow(client, chatId, messageId);
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).items).toContainEqual(expect.objectContaining({ kind: 'text', from: 'user', text: 'Look here', files: [expect.objectContaining({ id: file.id })], pointed: expect.objectContaining({ selector: 'button.share' }) as unknown }));
  const [given] = heard(client, chatId);
  expect(given).toContain('button.share');
  expect(given).toContain('notes.txt');
});

test('taking it back in the same moment either works or is refused, and never both', async () => {
  const { client, chatId } = await working('long wait');
  await atWork(client, chatId, 'sleep 600');
  const messageId = await add(client, chatId, 'Never mind');
  const [sent, back] = await Promise.all([sendNow(client, chatId, messageId), client.request('takeBackMessage', { chatId, messageId })]);
  expect(sent).toMatchObject({ ok: true });
  await until(client, chatId, 'Done');
  expect(heard(client, chatId)).toEqual(back.ok ? [] : ['Never mind']);
  expect(client.texts(chatId).includes('Never mind')).toBe(!back.ok);
});

test('one that the agent has already, or that was taken back, cannot be sent now; asking twice does no harm', async () => {
  const { client, chatId } = await working('long wait');
  await atWork(client, chatId, 'sleep 600');
  const taken = await add(client, chatId, 'Never mind');
  await client.ask('takeBackMessage', { chatId, messageId: taken });
  expect(await sendNow(client, chatId, taken)).toMatchObject({ problem: { code: 'already-delivered' } });

  const messageId = await add(client, chatId, 'Once');
  const both = await Promise.all([sendNow(client, chatId, messageId), sendNow(client, chatId, messageId)]);
  expect(both[0]).toMatchObject({ ok: true });
  await until(client, chatId, 'Done');
  expect(heard(client, chatId)).toEqual(['Once']);
  expect(await sendNow(client, chatId, messageId)).toMatchObject({ problem: { code: 'already-delivered' } });
});

test('a question that waits comes first: the message goes after the answer', async () => {
  const { client, chatId } = await working('question', 1);
  await until(client, chatId, 'Has a question');
  const messageId = await add(client, chatId, 'By the way');
  await eventually(() => expect(holdup(client, chatId)).toMatchObject({ why: 'answer', canSendNow: false }));
  expect(await sendNow(client, chatId, messageId)).toMatchObject({ problem: { code: 'busy', message: 'The agent waits for your answer first.' } });
  const { item } = needsYou(client.state)[0]!;
  await client.ask('answerQuestion', { chatId, turnId: item.turnId, itemId: item.id, choices: ['Tonight'], text: null });
  await until(client, chatId, 'Done');
  expect(client.texts(chatId)).toContain('By the way');
});

test('an agent that takes no messages while it works says so', async () => {
  const { client, chatId } = await working('long wait', 4, 'antigravity');
  await atWork(client, chatId, 'sleep 600');
  const messageId = await add(client, chatId, 'Later then');
  await eventually(() => expect(holdup(client, chatId)).toEqual({ chatId, why: 'done', canSendNow: false, stops: null }));
  expect(await sendNow(client, chatId, messageId)).toMatchObject({ problem: { code: 'busy' } });
  await eventually(() => expect(client.chat(chatId).turns).toHaveLength(2)); // With the next turn.
  expect(client.texts(chatId)).toContain('Later then');
});

test.each([
  ['fake', { why: 'step', canSendNow: true, stops: 'helper' }],
  ['codex', { why: 'step', canSendNow: false, stops: null }],
])('a helper agent at work, with %s', async (agentId, expected) => {
  const { client, chatId } = await working('long helper', 8, agentId);
  await atWork(client, chatId, 'Read every file.');
  const messageId = await add(client, chatId, 'Enough');
  await eventually(() => expect(holdup(client, chatId)).toEqual({ chatId, ...expected }));
  expect(await sendNow(client, chatId, messageId)).toMatchObject({ ok: expected.canSendNow });
  await until(client, chatId, 'Done');
  expect(heard(client, chatId)).toEqual(['Enough']);
  expect(client.chat(chatId).items).toContainEqual(expect.objectContaining({ title: 'Ask the helper agent Explore', state: expected.canSendNow ? 'failed' : 'done' }));
});

test('a window that connects later has what holds a message back, and it goes away with the turn', async () => {
  const { client, chatId } = await working('long wait', 100);
  await atWork(client, chatId, 'sleep 600');
  await add(client, chatId, 'Still here');
  await eventually(() => expect(holdup(client, chatId)).toBeDefined());
  const later = await online();
  await eventually(() => expect(holdup(later, chatId)).toEqual(holdup(client, chatId)));

  await client.ask('stopTurn', { chatId });
  await until(client, chatId, 'Stopped');
  await eventually(() => expect(holdup(client, chatId)).toBeUndefined()); // It waits for `sendWaiting` now.
  expect(client.chat(chatId).chat.waiting).toMatchObject([{ text: 'Still here' }]);
});

test('a message that was sent now is still there after a crash of the engine before the agent had it', async () => {
  const { client, chatId } = await working('long wait', 100);
  await atWork(client, chatId, 'sleep 600');
  await add(client, chatId, 'Do not lose me');
  stop(); // Before anything took it.
  await start(1);
  const next = await online();
  await next.ask('loadChat', { chatId });
  expect(next.chat(chatId).chat.waiting).toMatchObject([{ text: 'Do not lose me' }]);
  await next.ask('sendWaiting', { chatId });
  await until(next, chatId, 'Done');
  expect(next.texts(chatId)).toContain('Do not lose me');
});

/** One that takes what is given to it, and never shows that it has it: as a program that hangs right there. */
class Mute extends FakeAgent {
  readonly prompts: (string | null)[] = [];
  override run(input: TurnInput, events: TurnEvents) {
    this.prompts.push(input.prompt);
    return super.run(input, { ...events, got: () => {} });
  }
}

test('one that the agent took and never showed to have goes along again after a crash, and is not shown twice', async () => {
  const agent = new Mute(20);
  stop();
  await start(20, agent);
  const client = await online();
  const chatId = await startChat(client, 'long wait');
  await atWork(client, chatId, 'sleep 600');
  const messageId = await add(client, chatId, 'Do not lose me');
  await sendNow(client, chatId, messageId);
  const shown = (by: TestClient) => by.chat(chatId).items.filter((item) => item.kind === 'text' && item.from === 'user' && item.text === 'Do not lose me');
  await eventually(() => expect(shown(client)).toHaveLength(1));
  stop(); // Taken, and nothing says that it arrived.

  await start(1, agent);
  const next = await online();
  await next.ask('loadChat', { chatId });
  expect(next.chat(chatId).chat.waiting).toEqual([]); // It is in the conversation, not waiting for a second time.
  await next.ask('sendMessage', { chatId, text: 'And now?' });
  await until(next, chatId, 'Done');
  expect(agent.prompts.at(-1)).toContain('Do not lose me');
  expect(agent.prompts.at(-1)).toContain('And now?');
  expect(shown(next)).toHaveLength(1);
});

test('a chat without a message that waits has nothing that holds one back', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  expect(client.state.holdups).toEqual([]);
});
