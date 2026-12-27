import { expect, test } from 'vitest';
import { ProblemError } from '../src/protocol/index.ts';
import { agentThat, eventually, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';
import { copiesOf, project } from './worktree-client.ts';

// Going back over a turn that carried something along which the agent did not have before. With real copies, or there is
// no way back.

const ended = (client: TestClient, chatId: string, turns: number) => eventually(() => {
  expect(client.chat(chatId).turns).toHaveLength(turns);
  expect(client.chat(chatId).turns.at(-1)!.state).not.toBe('working');
});
const notices = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item) => item.kind === 'step' && item.title === 'Your last message is not sent yet');

/** An agent that gives no sign at all in its second turn. */
async function chatWith() {
  const prompts: (string | null)[] = [];
  stop();
  await start(0, agentThat(({ prompt, signal }, events) => {
    prompts.push(prompt);
    if (prompt === 'In blue' && prompts.length === 2) return new Promise((_, fail) => signal.addEventListener('abort', () => fail(new ProblemError('agent-failed', 'Stopped.', null))));
    events.session('talk');
    events.text(`answer-${prompts.length}`, 'ok');
    return Promise.resolve();
  }), undefined, (store, queue) => copiesOf(store, queue), []);
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, project);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Add a button' });
  return { client, chatId, prompts };
}

/** Turn 2 is stopped before the agent has "In blue", and turn 3 carries that along. */
async function carried() {
  const all = await chatWith();
  const { client, chatId, prompts } = all;
  await ended(client, chatId, 1);
  await client.ask('sendMessage', { chatId, text: 'In blue' });
  await eventually(() => expect(prompts).toHaveLength(2));
  await client.ask('stopTurn', { chatId });
  await ended(client, chatId, 2);
  // Also for the first message of a turn the chat says it.
  expect(notices(client, chatId)).toHaveLength(1);
  await client.ask('sendMessage', { chatId, text: 'And round' });
  await ended(client, chatId, 3);
  expect(prompts.splice(0)).toEqual(['Add a button', 'In blue', 'In blue\n\nAnd round']);
  return { ...all, back: (index: number) => client.ask('rewind', { chatId, turnId: client.chat(chatId).turns[index]!.id }) };
}
const says = async (client: TestClient, chatId: string, text: string | null, prompts: unknown[]) => {
  const before = prompts.length;
  await (text === null ? client.ask('continueChat', { chatId }) : client.ask('sendMessage', { chatId, text }));
  await eventually(() => expect(prompts).toHaveLength(before + 1));
  await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('done'));
};

test.each(['And square', null])('what a turn carried along goes with the next one after going back over it: %s', async (text) => {
  const { client, chatId, prompts, back } = await carried();
  await back(2);
  await says(client, chatId, text, prompts);
  await says(client, chatId, 'Thanks', prompts);
  expect(prompts).toEqual([text === null ? 'In blue' : 'In blue\n\nAnd square', 'Thanks']);
});

test('the undo of going back brings back what the agent had then, also after going back twice', async () => {
  const { client, chatId, prompts, back } = await carried();
  await back(2);
  await client.ask('undoRewind', { chatId });
  await says(client, chatId, 'Thanks', prompts);
  await back(3);
  await back(2);
  await back(1);
  await client.ask('undoRewind', { chatId }); // Of the last way back, so "In blue" is there and was not sent.
  await says(client, chatId, 'Once more', prompts);
  await back(1);
  await says(client, chatId, 'In green', prompts);
  expect(prompts).toEqual(['Thanks', 'In blue\n\nOnce more', 'In green']);
});
