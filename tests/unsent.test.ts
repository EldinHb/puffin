import { expect, test } from 'vitest';
import { ProblemError } from '../src/protocol/index.ts';
import type { TurnEvents } from '../src/engine/agents/agent.ts';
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
  await start(0, agentThat(({ prompt, signal }, events) => {
    prompts.push(prompt);
    const now = tries.shift();
    if (now) return now(events, signal);
    events.session('talk');
    events.text('a', 'ok');
    return Promise.resolve();
  }));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Add a button' });
  return { client, chatId, prompts };
}
const ended = (client: TestClient, chatId: string, number: number) => eventually(() => {
  expect(client.chat(chatId).turns.at(-1)!.number).toBe(number);
  expect(client.chat(chatId).turns.at(-1)!.state).not.toBe('working');
});
const notices = (client: TestClient, chatId: string) => client.chat(chatId).items.flatMap((item) => (item.kind === 'step' && item.title === 'Your last message is not sent yet' ? [item.about] : []));

test('a step of Puffin itself does not count as the agent having the message: Continue sends it', async () => {
  const { client, chatId, prompts } = await chatWith((events) => {
    checks(events);
    events.unsent('Add a button'); // It is still here, so there is nothing to add.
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
    let given: string[] = [];
    await eventually(() => expect((given = events.takeMessages())).toHaveLength(1));
    events.text('b', 'I took it.');
    await new Promise((done) => signal.addEventListener('abort', done));
    for (const text of [given[0]!, 'I agree']) events.unsent(text);
    throw new ProblemError('agent-failed', 'Stopped.', null);
  });
  await client.ask('sendMessage', { chatId, text: 'In blue' });
  await eventually(() => expect(client.chat(chatId).items.some((item) => item.kind === 'text' && item.text === 'I took it.')).toBe(true));
  await client.ask('stopTurn', { chatId });
  await ended(client, chatId, 1);
  expect(notices(client, chatId)).toEqual([expect.stringContaining('It goes along when you choose Continue')]);
  await (how === 'Continue' ? client.ask('continueChat', { chatId }) : client.ask('sendMessage', { chatId, text: 'And round' }));
  await ended(client, chatId, 2);
  await client.ask('sendMessage', { chatId, text: 'Thanks' });
  await ended(client, chatId, 3);
  expect(prompts).toEqual(['Add a button', how === 'Continue' ? 'In blue\n\nI agree' : 'In blue\n\nI agree\n\nAnd round', 'Thanks']);
  expect(notices(client, chatId)).toHaveLength(1);
});
