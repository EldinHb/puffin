import { expect, test } from 'vitest';
import { taskStatus, type Params, type TeamItem } from '../src/protocol/index.ts';
import { eventually, folder, naming, online, openTrusted, type TestClient } from './engine-client.ts';

// “By itself”: a yes to the start of a team, and to nothing else.

const PLAN = 'Share a garden, with a team';
const cards = (client: TestClient, id: string) => client.chat(id).items.filter((item): item is TeamItem => item.kind === 'team');
const team = (client: TestClient, id: string) => client.chat(id).chat.team;
const isDone = (client: TestClient, id: string) => eventually(() => expect(team(client, id)?.state).toBe('done'));

async function begin(client: TestClient, text: string, more: Partial<Params<'startChat'>> = {}) {
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', withSpecialists: 'itself', text, ...more });
  return chatId;
}

test('the team starts without a question, and nobody has to do anything for it', async () => {
  const client = await online();
  await client.ask('setWithSpecialists', { withSpecialists: 'itself' });
  const id = await begin(client, PLAN, { withSpecialists: undefined });
  const seen = new Set<string>();
  await eventually(() => {
    seen.add(client.status(id));
    expect(team(client, id)?.state).toBe('done');
  });
  expect([...seen]).not.toContain('Proposes a team');
  expect(cards(client, id)).toMatchObject([{ isByItself: true, state: 'answered', answer: { isStarted: true, text: null }, mode: 'edits' }]);
  expect(cards(client, id)[0]!.workers.map(({ name }) => name)).toEqual(['Backend', 'Frontend', 'Reviewer']);
  expect(client.chat(id).chat.limit).toBeNull(); // The user did not choose one.
  // Accept is still for the user.
  await eventually(() => expect(client.chat(id).items.findLast((item) => item.kind === 'result')).toMatchObject({ state: 'open' }));
});

test('the workers ask as much as the lead does, and edit without asking at most', async () => {
  const client = await online();
  const modes: [string, string][] = [['full', 'edits'], ['auto', 'edits'], ['edits', 'edits'], ['ask', 'ask']];
  for (const [modeId, wanted] of modes) {
    const id = await begin(client, PLAN, { modeId });
    await eventually(() => expect(cards(client, id)[0]).toMatchObject({ isByItself: true, mode: wanted }));
    for (const { chat } of client.chat(id).team!.workers) expect([modeId, chat.modeId]).toEqual([modeId, chat.agentId === 'fake' ? wanted : expect.any(String)]);
    await client.ask('stopTurn', { chatId: id });
  }
});

test('an approval of a worker still waits for the user', async () => {
  const client = await online();
  const id = await begin(client, `${PLAN}: approval`);
  await eventually(() => expect(client.chat(id).team!.workers.flatMap(({ items }) => items.filter((item) => item.kind === 'approval' && item.state === 'open'))).toHaveLength(1));
  expect(client.chat(id).team!.tasks.map((task) => taskStatus(client.chat(id), task).text)).toContain('Asks for approval');
});

test('with “Ask me first” the user sees the plan', async () => {
  const client = await online();
  for (const withSpecialists of ['ask', undefined] as const) {
    const id = await begin(client, PLAN, { withSpecialists });
    await eventually(() => expect(cards(client, id)).toMatchObject([{ state: 'open' }]));
    expect(cards(client, id)[0]!.isByItself).toBeUndefined();
    expect(team(client, id)).toBeUndefined();
  }
});

test('Stop ends everybody, and more workers are asked for', async () => {
  const client = await online();
  const id = await begin(client, `${PLAN}: slow`);
  await eventually(() => expect(client.chat(id).team?.workers.some(({ turns }) => turns.at(-1)?.state === 'working')).toBe(true));
  await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(team(client, id)?.state).toBe('stopped'));
  await eventually(() => expect(client.chat(id).team!.workers.every(({ turns }) => turns.at(-1)?.state !== 'working')).toBe(true));

  const other = await begin(client, `${PLAN}: more hands`);
  await eventually(() => expect(cards(client, other)).toMatchObject([{ isByItself: true }, { isMore: true, state: 'open' }]));
  await client.ask('answerTeam', { ...naming(cards(client, other)[1]!), answer: null, text: null });
  await isDone(client, other);
});
