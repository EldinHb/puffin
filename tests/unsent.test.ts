import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { ProblemError } from '../src/protocol/index.ts';
import type { TurnEvents } from '../src/engine/agents/agent.ts';
import { Files } from '../src/engine/files.ts';
import { agentThat, eventually, folder, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';

// What the agent never got goes along with what is sent next, whatever the chat shows by then.

const step = { action: 'other' as const, title: 'Check that X 9.9.9 asks before it acts', detail: null, output: null };
const checks = (events: TurnEvents) => {
  events.ownStep('hook-check', { ...step, state: 'working' });
  events.ownStep('hook-check', { ...step, state: 'done' });
};

/** An agent that does this in its tries, and works after them. Resolves to a chat with it. */
async function chatWith(...tries: ((events: TurnEvents, signal: AbortSignal) => Promise<void>)[]) {
  const prompts: (string | null)[] = [];
  stop();
  const agent = agentThat(({ prompt, signal }, events) => {
    prompts.push(prompt);
    const now = tries.shift();
    if (now) return now(events, signal);
    events.session('talk');
    events.text('a', 'ok');
    return Promise.resolve();
  });
  await start(0, agent);
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Add a button' });
  return { client, chatId, prompts, agent };
}
const ended = (client: TestClient, chatId: string, number: number) => eventually(() => {
  expect(client.chat(chatId).turns.at(-1)!.number).toBe(number);
  expect(client.chat(chatId).turns.at(-1)!.state).not.toBe('working');
});
const notices = (client: TestClient, chatId: string) => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' && item.title === 'Your last message is not sent yet' ? [item.about] : []));

test('a step of Puffin itself does not count as the agent having the message: Continue sends it', async () => {
  const { client, chatId, prompts } = await chatWith((events) => {
    checks(events);
    return Promise.reject(new ProblemError('agent-failed', 'It ended without looking at your message.', 'Choose Continue to try again.'));
  });
  await ended(client, chatId, 1);
  await client.ask('continueChat', { chatId });
  await ended(client, chatId, 2);
  expect(prompts).toEqual(['Add a button', 'Add a button']);
  expect(client.chat(chatId).items.filter((item) => item.kind === 'step')).toMatchObject([{ title: step.title, state: 'done' }]);
});

test('after such a step, a refusal about signing in is tried again with the message', async () => {
  const { client, chatId, prompts } = await chatWith((events) => {
    checks(events);
    return Promise.reject(new ProblemError('agent-not-signed-in', 'Nobody is signed in.', null));
  });
  await ended(client, chatId, 1);
  expect(prompts).toEqual(['Add a button', 'Add a button']);
}, 20_000);

test.each(['Continue', 'a new message'])('a message that Stop came before is shown as not sent, and goes along with %s, once', async (how) => {
  const { client, chatId, prompts } = await chatWith(async (events, signal) => {
    events.session('talk');
    const given: string[] = [];
    await eventually(() => expect(given.push(...events.takeMessages())).toBe(2));
    events.got(given[0]!);
    events.text('b', 'I took it.');
    await new Promise((done) => signal.addEventListener('abort', done));
    throw new ProblemError('agent-failed', 'Stopped.', null);
  });
  // Twice the same: only one of them reached it.
  await client.ask('sendMessage', { chatId, text: 'In blue' });
  await client.ask('sendMessage', { chatId, text: 'In blue' });
  await eventually(() => expect(client.chat(chatId).items.some((item) => item.kind === 'text' && item.text === 'I took it.')).toBe(true));
  await client.ask('stopTurn', { chatId });
  await ended(client, chatId, 1);
  expect(notices(client, chatId)).toEqual([expect.stringContaining('It goes along when you choose Continue')]);
  await (how === 'Continue' ? client.ask('continueChat', { chatId }) : client.ask('sendMessage', { chatId, text: 'And round' }));
  await ended(client, chatId, 2);
  await client.ask('sendMessage', { chatId, text: 'Thanks' });
  await ended(client, chatId, 3);
  expect(prompts).toEqual(['Add a button', how === 'Continue' ? 'In blue' : 'In blue\n\nAnd round', 'Thanks']);
  expect(notices(client, chatId)).toHaveLength(1);
});

const untilStop = (signal: AbortSignal) => new Promise<never>((_, fail) => signal.addEventListener('abort', () => fail(new ProblemError('agent-failed', 'Stopped.', null))));
const tookIt = (client: TestClient, chatId: string) => eventually(() => expect(client.chat(chatId).chat.waiting).toHaveLength(0));

test('when it read neither the first message nor the one during the turn, Continue sends each once', async () => {
  const { client, chatId, prompts } = await chatWith(async (events, signal) => {
    await eventually(() => expect(events.takeMessages()).toHaveLength(1));
    await untilStop(signal);
  });
  await client.ask('sendMessage', { chatId, text: 'In blue' });
  await tookIt(client, chatId);
  await client.ask('stopTurn', { chatId });
  await ended(client, chatId, 1);
  await client.ask('continueChat', { chatId });
  await ended(client, chatId, 2);
  expect(prompts).toEqual(['Add a button', 'Add a button\n\nIn blue']);
});

test.each([null, 'But in blue'])('a yes to a plan is not for another turn, and what the user wrote with it is: %s', async (text) => {
  const { client, chatId, prompts } = await chatWith(async (events, signal) => {
    events.session('talk');
    await events.plan({ text: 'I add a button.' });
    events.text('b', 'I took it.');
    await untilStop(signal);
  });
  const plan = () => client.chat(chatId).items.find((item) => item.kind === 'plan')!;
  await eventually(() => expect(plan()).toBeDefined());
  await client.ask('answerPlan', { chatId, turnId: client.chat(chatId).turns[0]!.id, itemId: plan().id, modeId: 'edits', text });
  await eventually(() => expect(client.chat(chatId).items.some((item) => item.kind === 'text' && item.text === 'I took it.')).toBe(true));
  await client.ask('stopTurn', { chatId });
  await ended(client, chatId, 1);
  expect(notices(client, chatId)).toHaveLength(text ? 1 : 0);
  await client.ask('sendMessage', { chatId, text: 'Do not do it' });
  await ended(client, chatId, 2);
  expect(prompts[1]).toBe(text ? `${text}\n\nDo not do it` : 'Do not do it');
});

test.each([false, true])('the engine goes away after the agent took a message, which it showed to have read: %s', async (isRead) => {
  const { client: first, chatId, prompts, agent } = await chatWith(async (events, signal) => {
    events.session('talk');
    const given: string[] = [];
    await eventually(() => expect(given.push(...events.takeMessages())).toBe(1));
    if (isRead) events.got(given[0]!);
    events.text('b', 'I took it.');
    await untilStop(signal);
  });
  await first.ask('sendMessage', { chatId, text: 'In blue' });
  await eventually(() => expect(first.chat(chatId).items.some((item) => item.kind === 'text' && item.text === 'I took it.')).toBe(true));
  stop();
  await start(0, agent);
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  await client.ask('loadChat', { chatId });
  await eventually(() => expect(client.chat(chatId).loaded).toBe(true));
  expect(client.chat(chatId).turns.at(-1)).toMatchObject({ state: 'stopped', stoppedBy: 'engine' });
  expect(notices(client, chatId)).toHaveLength(isRead ? 0 : 1);
  await client.ask('continueChat', { chatId });
  await ended(client, chatId, 2);
  await client.ask('sendMessage', { chatId, text: 'Thanks' });
  await ended(client, chatId, 3);
  expect(prompts).toEqual(['Add a button', isRead ? null : 'In blue', 'Thanks']);
});

test('after a crash, a text of others in which the words of the user occur is not a message that was not sent', async () => {
  const { client: first, chatId, agent } = await chatWith((_, signal) => untilStop(signal));
  await eventually(() => expect(first.chat(chatId).turns).toHaveLength(1));
  // As after messages of a team, which are not of the user.
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.prepare('update prompt set text = ?, isOfUser = 0 where chatId = ?').run('“Backend” says: Add a button is done', chatId);
  db.close();
  stop();
  await start(0, agent);
  const client = await online();
  await client.ask('loadChat', { chatId });
  await eventually(() => expect(client.chat(chatId).loaded).toBe(true));
  expect(notices(client, chatId)).toHaveLength(0);
});

test('a first message that changes while its files come is one that the agent can say to have', async () => {
  // As when a file of another agent could not be copied.
  const arrive = vi.spyOn(Files.prototype, 'arrive').mockImplementation((text) => Promise.resolve(`${text}, without its picture`));
  try {
    const { client, chatId, prompts, agent } = await chatWith(() => Promise.reject(new ProblemError('agent-failed', 'It broke off.', null)), (events) => {
      events.got('Add a button, without its picture, without its picture');
      return Promise.reject(new ProblemError('agent-failed', 'It broke off.', null));
    });
    await ended(client, chatId, 1);
    Object.assign(agent, { saysWhatItRead: true });
    await client.ask('continueChat', { chatId });
    await ended(client, chatId, 2);
    await client.ask('continueChat', { chatId });
    await ended(client, chatId, 3);
    expect(prompts).toEqual(['Add a button, without its picture', 'Add a button, without its picture, without its picture', null]);
  } finally {
    arrive.mockRestore();
  }
});
