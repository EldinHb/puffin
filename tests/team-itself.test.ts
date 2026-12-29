import { expect, test } from 'vitest';
import type { Plan, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { taskStatus, type Params, type TeamItem } from '../src/protocol/index.ts';
import { agentThat, eventually, folder, naming, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';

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

// Where nobody is asked, the lead can only choose less than the settings say.

const levels = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
/** The everyday model has no medium, and its own default is high. */
const describe = async () => {
  const found = await new FakeAgent().describe();
  return { ...found, models: found.models.map((one) => (one.id === 'fake-small' ? { ...one, efforts: levels('low', 'high'), defaultEffortId: 'high' } : one)) };
};

/**
 * A lead that proposes the plans of its message one after the other, until one is not refused. With ASK the first worker asks it
 * something, and it then wants one more worker.
 */
async function scripted() {
  const refused: string[] = [];
  const heard = new Map<string, TurnInput>();
  let asked = false;
  stop();
  await start(0, agentThat(async (input, events) => {
    const text = withoutMarks(input.prompt ?? '');
    const team = input.team!;
    const [, plans] = /PLANS (\[.*\])/s.exec(text) ?? [];
    if (team.role === 'none' && plans) {
      for (const plan of JSON.parse(plans) as Plan[]) {
        const answer = await team.propose(plan).catch((error: Error) => void refused.push(error.message));
        if (answer !== undefined) break;
      }
    } else if (team.role === 'worker') {
      const name = /You are (.+?) in a team/.exec(text)![1]!;
      heard.set(name, input);
      if (text.includes('Do ASK.') && !asked) {
        asked = true;
        team.askLead('Who tries it?');
      } else team.handIn('Done.');
    } else if (team.role === 'reviewer') team.review([]);
    else if (team.role === 'lead' && text.includes('asks')) {
      await team.propose({ reason: 'To try it.', tasks: [{ title: 'Try it', text: 'Try it.', worker: 'Tester', after: [] }], fit: [{ who: 'Tester', model: 'strong', why: 'many cases' }] });
    }
    events.text('answer', 'Fine.');
  }, describe), undefined, () => new ScriptedCopies(0));
  const client = await online();
  const designer = client.state.specialists.find(({ id }) => id === 'designer')!;
  const { name, line, text, mayChange, agent, model, projectId } = designer;
  await client.ask('saveSpecialist', { id: 'designer', specialist: { name, line, text, mayChange, agent, model, projectId, effortId: 'medium' } });
  return { client, refused, heard };
}

type Wish = NonNullable<Plan['fit']>[number];
const planned = (...fit: Wish[]): Plan => ({ reason: 'Two things.', tasks: [{ title: 'Screen', text: 'Do Screen.', worker: 'Designer', after: [] }, { title: 'Server', text: 'Do Server.', worker: 'Frontend', after: [] }], fit });
const withPlans = (...plans: Plan[]) => `For a team. PLANS ${JSON.stringify(plans)}`;
const why = 'it is small';

test('a team that starts by itself only gets less, and the lead hears what the most is', async () => {
  const { client, refused, heard } = await scripted();
  const id = await begin(client, withPlans(
    planned({ who: 'Frontend', model: 'strong', why }),
    planned({ who: 'Designer', effort: 'high', why }),
    planned({ who: 'Designer', model: 'everyday', why }),
    planned({ who: 'Designer', model: 'everyday', effort: 'low', why }),
  ));
  await isDone(client, id);
  expect(refused).toEqual([
    'Nobody is asked here, so Frontend can only go lower, and Fake Small is the most it gets. Leave model out.',
    'Nobody is asked here, so Designer can only go lower, and medium effort is the most it gets. Ask for the effort low or medium, or leave effort out.',
    // The everyday model has no medium, and its default would be more than the setting.
    'Nobody is asked here, so Designer can only go lower, and medium effort is the most it gets. Fake Small would give it high without a word from you. Ask for the effort low, or leave model out.',
  ]);
  expect(cards(client, id)).toMatchObject([{ isByItself: true, workers: [{ name: 'Designer', modelId: 'fake-small', effortId: 'low', fit: { why, usual: { modelId: 'fake-large', effortId: 'medium' } } }, { name: 'Frontend' }, { name: 'Reviewer' }] }]);
  expect(heard.get('Designer')).toMatchObject({ modelId: 'fake-small', effortId: 'low' });
});

test('with a card the same chat can have more: in Plan mode, and for more workers', async () => {
  const { client, refused } = await scripted();
  const inPlan = await begin(client, withPlans(planned({ who: 'Frontend', model: 'strong', why })), { modeId: 'plan' });
  await eventually(() => expect(cards(client, inPlan)).toMatchObject([{ state: 'open', workers: [{ name: 'Designer' }, { name: 'Frontend', modelId: 'fake-large', fit: { why } }, { name: 'Reviewer' }] }]));

  const asks = planned();
  asks.tasks[1]!.text = 'Do ASK.';
  const id = await begin(client, withPlans(asks));
  await eventually(() => expect(cards(client, id)).toMatchObject([{ isByItself: true }, { isMore: true, state: 'open', workers: [{ name: 'Tester', modelId: 'fake-large', fit: { why: 'many cases', usual: { modelId: 'fake-small' } } }] }]));
  expect(refused).toEqual([]);
});
