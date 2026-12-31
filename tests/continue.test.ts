import { expect, test } from 'vitest';
import type { AgentAdapter } from '../src/engine/agents/agent.ts';
import { GO_ON_EARLIER } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { unfinishedTurn, type ResultItem, type TeamItem } from '../src/protocol/index.ts';
import { agentThat, eventually, naming, online, start, startChat, stop, TestClient, until } from './engine-client.ts';

// Continue after the chat was stopped or failed, and the user asked something in between. The scripted copies are
// for chats with "job" or "team" in the first message, and in those a message with "why" changes no files.

const last = (client: TestClient, id: string) => client.chat(id).turns.at(-1)!;
const goesOnWith = (client: TestClient, id: string) => unfinishedTurn(client.chat(id))?.id ?? null;
const resultOf = (client: TestClient, id: string) => client.chat(id).items.findLast((item): item is ResultItem => item.kind === 'result')!;
const done = (client: TestClient, id: string, turns: number) =>
  eventually(() => {
    expect(client.chat(id).turns).toHaveLength(turns);
    expect(last(client, id).state).toBe('done');
  });
const say = async (client: TestClient, id: string, text: string, turns: number) => {
  await client.ask('sendMessage', { chatId: id, text });
  await done(client, id, turns);
};

/** The fake agent, which keeps what it was given each time. A message with "breaks" fails before it has it. */
async function listening() {
  stop();
  const copies = new ScriptedCopies(0);
  const fake = new FakeAgent(0, 'fake', copies);
  const given: (string | null)[] = [];
  let breaks = 0;
  const run: AgentAdapter['run'] = (input, events) => {
    given.push(input.prompt);
    if (breaks > 0 && breaks--) throw new Error('It did not start.');
    return fake.run(input, events);
  };
  await start(0, agentThat(run), undefined, () => copies);
  return { client: await online(), given, breakNext: () => void (breaks = 1) };
}

test('Continue goes on with a failed turn after a question, and the agent hears which of the two', async () => {
  const { client, given } = await listening();
  const id = await startChat(client, 'A job: error');
  await until(client, id, 'Failed');
  const [failed] = client.chat(id).turns;
  await say(client, id, 'why?', 2);
  expect(goesOnWith(client, id)).toBe(failed!.id);

  await client.ask('continueChat', { chatId: id });
  await done(client, id, 3);
  expect(given.at(-1)).toBe(GO_ON_EARLIER);
  expect(last(client, id).continues).toBe(failed!.id);
  expect(client.texts(id).at(-1)).toContain('I go on with what was stopped earlier');
  expect(goesOnWith(client, id)).toBeNull();
  expect(await client.request('continueChat', { chatId: id })).toMatchObject({ problem: { code: 'nothing-to-continue', message: 'The agent already finished.' } });
});

test('Continue of the last turn is as it was', async () => {
  const { client, given } = await listening();
  const id = await startChat(client, 'A job: error');
  await until(client, id, 'Failed');
  await client.ask('continueChat', { chatId: id });
  await done(client, id, 2);
  expect([given.at(-1), last(client, id).continues]).toEqual([null, client.chat(id).turns[0]!.id]);
});

test('a Continue that did not reach the agent goes to it again, and a message takes its place', async () => {
  const { client, given, breakNext } = await listening();
  const id = await startChat(client, 'A job: error');
  await until(client, id, 'Failed');
  const [first] = client.chat(id).turns;
  await say(client, id, 'why?', 2);
  breakNext();
  await client.ask('continueChat', { chatId: id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(3));
  await until(client, id, 'Failed');

  // Continue of that one, which is the last now: what it did not get goes along.
  breakNext();
  await client.ask('continueChat', { chatId: id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(4));
  await until(client, id, 'Failed');
  expect(given.at(-1)).toBe(GO_ON_EARLIER);
  expect(last(client, id).continues).toBe(first!.id); // The one with the words.

  // A message does not take it along, and Continue is still there after it.
  await say(client, id, 'why though?', 5);
  expect(given.at(-1)).not.toContain('Continue');
  await client.ask('continueChat', { chatId: id });
  await done(client, id, 6);
  expect(given.at(-1)).toBe(GO_ON_EARLIER);
});

test('a stopped turn goes on after a question too, and also after a restart', async () => {
  const before = await online();
  const id = await startChat(before, 'A job: approval');
  await until(before, id, 'Asks for approval');
  await before.ask('stopTurn', { chatId: id });
  await until(before, id, 'Stopped');
  await say(before, id, 'why?', 2);
  stop();
  await start();
  const client = await online(new TestClient());
  await client.ask('loadChat', { chatId: id });
  await eventually(() => expect(client.chat(id).loaded).toBe(true));
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  expect(goesOnWith(client, id)).toBe(client.chat(id).turns[0]!.id);
  await client.ask('continueChat', { chatId: id });
  await done(client, id, 3);
});

test('dismissed, it is gone in every window and after a restart, until another turn stops', async () => {
  const before = await online();
  const other = await online(new TestClient());
  const id = await startChat(before, 'A job: error');
  await until(before, id, 'Failed');
  const [failed] = before.chat(id).turns;
  await say(before, id, 'why?', 2);
  const refusal = { ok: false, problem: { code: 'nothing-to-continue' } };
  expect(await before.request('dismissContinue', { chatId: id, turnId: last(before, id).id })).toMatchObject(refusal);
  expect(await before.request('dismissContinue', { chatId: id, turnId: 'gone' })).toMatchObject(refusal);
  await before.ask('dismissContinue', { chatId: id, turnId: failed!.id });
  await before.ask('dismissContinue', { chatId: id, turnId: failed!.id }); // A second window.
  await eventually(() => expect(other.chat(id).turns[0]).toMatchObject({ id: failed!.id, continueDismissed: true }));
  expect(await before.request('continueChat', { chatId: id })).toMatchObject({ problem: { code: 'nothing-to-continue' } });
  stop();
  await start();
  const client = await online(new TestClient());
  await client.ask('loadChat', { chatId: id });
  await eventually(() => expect(client.chat(id).loaded).toBe(true));
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  expect(goesOnWith(client, id)).toBeNull();

  await client.ask('sendMessage', { chatId: id, text: 'error' });
  await until(client, id, 'Failed');
  expect(goesOnWith(client, id)).toBe(last(client, id).id);
  // The last turn can be dismissed too, and then Continue says so.
  await client.ask('dismissContinue', { chatId: id, turnId: last(client, id).id });
  expect(await client.request('continueChat', { chatId: id })).toMatchObject({ problem: { message: 'You dismissed going on with this.' } });
});

test('each dismissal holds, also when a rewind makes that turn the newest one again', async () => {
  const client = await online();
  const id = await startChat(client, 'A job: error');
  await until(client, id, 'Failed');
  const dismiss = () => client.ask('dismissContinue', { chatId: id, turnId: goesOnWith(client, id)! });
  await dismiss();
  await say(client, id, 'why?', 2);
  await client.ask('sendMessage', { chatId: id, text: 'error' });
  await until(client, id, 'Failed');
  await dismiss();

  await client.ask('rewind', { chatId: id, turnId: last(client, id).id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(2));
  expect(goesOnWith(client, id)).toBeNull();
  await client.ask('undoRewind', { chatId: id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(3));
  expect(goesOnWith(client, id)).toBeNull();
  expect(await client.request('continueChat', { chatId: id })).toMatchObject({ problem: { message: 'You dismissed going on with this.' } });
});

test('nothing to dismiss while the agent works', async () => {
  const client = await online();
  const id = await startChat(client, 'A job: approval');
  await until(client, id, 'Asks for approval');
  expect(await client.request('dismissContinue', { chatId: id, turnId: last(client, id).id })).toMatchObject({ ok: false, problem: { code: 'nothing-to-continue' } });
  expect(await client.request('continueChat', { chatId: id })).toMatchObject({ problem: { code: 'busy' } });
});

test('a rewind brings the stopped turn back to the end, and its undo takes what came after back', async () => {
  const client = await online();
  const id = await startChat(client, 'A job: error');
  await until(client, id, 'Failed');
  const [failed] = client.chat(id).turns;
  await say(client, id, 'why?', 2);
  await client.ask('continueChat', { chatId: id });
  await done(client, id, 3);
  expect(goesOnWith(client, id)).toBeNull();

  await client.ask('rewind', { chatId: id, turnId: client.chat(id).turns[1]!.id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(1));
  expect(goesOnWith(client, id)).toBe(failed!.id);
  await client.ask('undoRewind', { chatId: id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(3));
  expect(goesOnWith(client, id)).toBeNull();

  await client.ask('rewind', { chatId: id, turnId: client.chat(id).turns[1]!.id });
  await eventually(() => expect(client.chat(id).turns).toHaveLength(1));
  await client.ask('continueChat', { chatId: id });
  await eventually(() => expect(last(client, id).state).toBe('done'));
});

test('at the spending limit, a higher one goes on with what Continue was for', async () => {
  const { client, given } = await listening();
  const id = await startChat(client, 'A job: error');
  await until(client, id, 'Failed');
  await say(client, id, 'why is that so expensive?', 2); // It costs $8, and the turn ends.
  await client.ask('updateChat', { chatId: id, limit: 5 });
  await client.ask('continueChat', { chatId: id });
  const card = () => client.chat(id).items.findLast((item) => item.kind === 'limit')!;
  await eventually(() => expect(card()).toMatchObject({ state: 'open', isForContinue: true }));
  expect(goesOnWith(client, id)).toBeNull();
  await client.ask('answerLimit', { ...naming(card()), limit: 100 });
  await done(client, id, 3);
  expect(given.at(-1)).toBe(GO_ON_EARLIER);
});

test('a question leaves the open result as it is, to be accepted', async () => {
  const client = await online();
  const id = await startChat(client, 'A job');
  await until(client, id, 'Ready to accept');
  const before = resultOf(client, id);
  await say(client, id, 'why?', 2);
  expect(resultOf(client, id)).toEqual(before);
  await client.ask('acceptResult', { ...naming(before) });
  expect(resultOf(client, id)).toMatchObject({ id: before.id, state: 'accepted' });
});

// A team.

const teamOf = (client: TestClient, id: string) => client.chat(id).chat.team;
const running = (client: TestClient, id: string) => client.chat(id).team!.workers.filter(({ turns }) => turns.at(-1)?.state === 'working');
const isDone = (client: TestClient, id: string) => eventually(() => expect(teamOf(client, id)?.state).toBe('done'));

async function stoppedTeam() {
  stop();
  await start(5);
  const client = await online();
  const id = await startChat(client, 'Share a garden, with a team: slow');
  await until(client, id, 'Proposes a team');
  const card = client.chat(id).items.find((item): item is TeamItem => item.kind === 'team')!;
  await client.ask('answerTeam', { ...naming(card), answer: { workers: card.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: card.mode, withReview: true }, text: null });
  await eventually(() => expect(running(client, id)).toHaveLength(2));
  await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(teamOf(client, id)?.state).toBe('stopped'));
  await eventually(() => expect(running(client, id)).toHaveLength(0));
  await eventually(() => expect(last(client, id).state).not.toBe('working'));
  return { client, id };
}

test('a stopped team goes on after the user asked the lead something, and the finished result outlives a question', async () => {
  const { client, id } = await stoppedTeam();
  const turns = client.chat(id).turns.length;
  await say(client, id, 'why?', turns + 1);
  await say(client, id, 'why is that?', turns + 2);
  expect(teamOf(client, id)).toMatchObject({ state: 'stopped', problem: null });
  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
  await until(client, id, 'Ready to accept');

  const before = resultOf(client, id);
  const count = client.chat(id).turns.length;
  await say(client, id, 'why does it work?', count + 1);
  expect(resultOf(client, id)).toEqual(before);
  await client.ask('acceptResult', { ...naming(before) });
  expect(resultOf(client, id)).toMatchObject({ id: before.id, state: 'accepted' });
});
