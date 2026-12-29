import { beforeEach, expect, test } from 'vitest';
import type { Plan, TeamCalls, TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { modesTurnedOffByOrganisation } from '../src/engine/agents/claude.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { TEAM_FULL_ACCESS, TeamItem, type Params, type WorkerMode } from '../src/protocol/index.ts';
import { agentThat, eventually, folder, naming, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';

// How much the workers of a team ask. Auto and Full access only by the choice of the user.

interface Turn {
  text: string;
  team: TeamCalls;
  input: TurnInput;
  events: TurnEvents;
}
/** What each does in a turn, by its name. Without a word here it hands in, or finds nothing. */
let plays: Record<string, (turn: Turn) => unknown> = {};
let inputs: { name: string; input: TurnInput }[] = [];
/** What an agent at work was told to change to. */
let told: [string, string][] = [];
/** For workers that are at work until a test lets them go. */
let release: () => void = () => {};
let held: Promise<void>;

const FROM_ORGANISATION = 'Your organisation turned this off for Claude Code.';
const kinds = (['fake', 'codex', 'antigravity'] as const).map((id) => new FakeAgent(0, id));
const agents = kinds.map((kind, index) =>
  Object.assign(agentThat(async (input, events) => {
    const text = withoutMarks(input.prompt ?? '');
    const team = input.team!;
    const [, plan] = /PLAN (\{.*\})/s.exec(text) ?? [];
    if (team?.role === 'none' && plan) return events.text('answer', await team.propose(JSON.parse(plan) as Plan));
    // The memory is the name: after Continue no text says who this is.
    const name = !team || team.role === 'none' || team.role === 'lead' ? 'Lead' : (/You are (.+?) in a team/.exec(text)?.[1] ?? input.session!);
    events.session(name);
    inputs.push({ name, input });
    events.onMode((mode) => (told.push([name, mode]), Promise.resolve()));
    if (plays[name]) await plays[name]({ text, team, input, events });
    else if (team?.role === 'worker') team.handIn(`${name} is done.`);
    else if (team?.role === 'reviewer') team.review([]);
    events.text('answer', 'Fine.');
  }, async () => {
    const found = await kind.describe();
    if (index) return found;
    return { ...found, models: found.models.map((one) => (one.id === 'fake-mini-2' ? { ...one, withoutModes: [{ modeId: 'full', reason: FROM_ORGANISATION }] } : one)) };
    // As Codex, of which a turn that began in Auto only fully asks again in the next.
  }), { onlyLooks: true, keepsAutoToTurnEnd: index === 2 }));

beforeEach(async () => {
  [plays, inputs, told] = [{}, [], []];
  held = new Promise((resolve) => (release = resolve));
  stop();
  await start(0, agents, undefined, () => new ScriptedCopies(0));
});

const task = (worker: string, after: string[] = []) => ({ title: worker, text: `Do ${worker}.`, worker, after, why: `it is for ${worker}` });
const THREE = [task('Designer'), task('Backend'), task('Tester')];
const cards = (client: TestClient, id: string) => client.chat(id).items.filter((item): item is TeamItem => item.kind === 'team');
const team = (client: TestClient, id: string) => client.chat(id).chat.team;
const workers = (client: TestClient, id: string) => Object.fromEntries((client.chat(id).team?.workers ?? []).map(({ chat }) => [chat.title, chat.modeId]));
const workerOf = (client: TestClient, id: string, name: string) => client.chat(id).team!.workers.find(({ chat }) => chat.title === name)!;
const heardBy = (name: string) => inputs.filter((one) => one.name === name);
const isDone = (client: TestClient, id: string) => eventually(() => expect([team(client, id)?.state, team(client, id)?.problem]).toEqual(['done', null]));

async function say(client: TestClient, tasks = THREE, more: Partial<Params<'startChat'>> = {}) {
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: `For a team. PLAN ${JSON.stringify({ reason: 'Why.', tasks })}`, ...more });
  return chatId;
}
async function propose(client: TestClient, tasks = THREE, more: Partial<Params<'startChat'>> = {}) {
  const id = await say(client, tasks, more);
  await eventually(() => expect(cards(client, id)).toHaveLength(1));
  return { id, card: cards(client, id)[0]! };
}
/** Who does it: by name, the agent and model in place of the proposed ones. */
const ON: Record<string, { agentId: string; modelId: string }> = { Backend: { agentId: 'codex', modelId: 'fake-codex' }, Tester: { agentId: 'antigravity', modelId: 'fake-gemini' } };
const yes = (card: TeamItem, mode: WorkerMode, on: Partial<typeof ON> = ON, agrees = mode === 'full'): Params<'answerTeam'> => ({
  ...naming(card), text: null,
  answer: { workers: card.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId, ...on[name], ...(on[name] && { effortId: null }) })), mode, withReview: true, ...(agrees && { agreesToFull: true as const }) },
});

test('the card starts careful, whatever the lead is in', async () => {
  const client = await online();
  for (const [modeId, wanted] of [['full', 'edits'], ['auto', 'edits'], ['edits', 'edits'], ['ask', 'ask'], ['plan', 'edits']] as const) {
    const { id, card } = await propose(client, THREE, { modeId });
    expect([modeId, card.mode]).toEqual([modeId, wanted]);
    await client.ask('stopTurn', { chatId: id });
  }
});

test('Full access takes a yes of its own, and without it nothing starts', async () => {
  const client = await online();
  const { id, card } = await propose(client);
  await expect(client.ask('answerTeam', yes(card, 'full', ON, false))).rejects.toThrow(TEAM_FULL_ACCESS);
  expect(cards(client, id)).toMatchObject([{ state: 'open', answer: null }]);
  expect(team(client, id)).toBeUndefined();
});

test.each([
  ['ask', { Designer: 'ask', Backend: 'read-only', Tester: 'ask' }, 'read-only'],
  ['edits', { Designer: 'edits', Backend: 'workspace', Tester: 'edits' }, 'workspace'],
  ['auto', { Designer: 'auto', Backend: 'workspace', Tester: 'auto' }, 'workspace'],
  ['full', { Designer: 'full', Backend: 'full', Tester: 'full' }, 'workspace'],
] as const)('%s reaches who builds on each agent, and who reviews only reads', async (mode, wanted, reviewer) => {
  const client = await online();
  const { id, card } = await propose(client);
  await client.ask('answerTeam', yes(card, mode));
  await isDone(client, id);
  expect(Object.fromEntries(Object.keys(wanted).map((name) => [name, heardBy(name)[0]!.input.modeId]))).toEqual(wanted);
  expect(heardBy('Reviewer')[0]!.input).toMatchObject({ modeId: reviewer, isLook: true, isAlone: true, repositories: [{ access: 'read', sandbox: true, allowRules: [] }] });
  expect(cards(client, id)[0]!.answer).toEqual({ isStarted: true, text: null, mode });
  // Who got something else is named in the plan, with why. Codex has no Auto.
  expect(cards(client, id)[0]!.workers.flatMap(({ name, otherMode }) => (otherMode ? [[name, otherMode]] : []))).toEqual(mode === 'auto' ? [['Backend', { mode: 'edits', why: 'Fake Codex does not have Auto.' }]] : []);
  expect(client.chat(id).chat.modeId).toBe('edits'); // The lead keeps its own.
  // Where nothing asks, this is advice and no more.
  expect(heardBy('Designer')[0]!.input.prompt).toContain('Do not push or post');
});

test('who cannot have it asks more, and Full access never becomes Auto', async () => {
  const client = await online();
  // Designer on a model of which Full access is off, Frontend on one that has no Auto.
  for (const [mode, name, on, why] of [
    ['full', 'Designer', { agentId: 'fake', modelId: 'fake-mini-2' }, FROM_ORGANISATION],
    ['auto', 'Frontend', { agentId: 'fake', modelId: 'fake-small' }, 'Fake Small cannot judge by itself what is safe.'],
  ] as const) {
    const { id, card } = await propose(client, [task('Designer'), task('Frontend')]);
    await client.ask('answerTeam', yes(card, mode, { [name]: on }));
    await isDone(client, id);
    expect(heardBy(name).at(-1)!.input.modeId).toBe('edits');
    expect(cards(client, id)[0]!.workers.find((one) => one.name === name)!.otherMode).toEqual({ mode: 'edits', why });
  }
});

test('with “By itself” the user chooses beforehand, and Full access with a yes', async () => {
  const client = await online();
  await expect(client.ask('setWorkersMode', { workersMode: 'edits' })).rejects.toThrow('only chosen beforehand with “By itself”');
  await client.ask('setWithSpecialists', { withSpecialists: 'itself' });
  await expect(client.ask('setWorkersMode', { workersMode: 'full' })).rejects.toThrow(TEAM_FULL_ACCESS);
  await client.ask('setWorkersMode', { workersMode: 'full', agreesToFull: true });
  await client.ask('setWorkersMode', { workersMode: 'full' }); // Said before.
  await eventually(() => expect(client.state.workersMode).toBe('full'));

  const id = await say(client);
  await isDone(client, id);
  expect(client.chat(id).chat.workersMode).toBe('full');
  expect(cards(client, id)).toMatchObject([{ isByItself: true, mode: 'edits', answer: { isStarted: true, mode: 'full' } }]);
  expect(heardBy('Designer')[0]!.input.modeId).toBe('full');
  expect(heardBy('Reviewer')[0]!.input).toMatchObject({ isLook: true, modeId: 'workspace' });

  // Not chosen for this chat is not the same as Accept edits: then a chat in Ask gives workers that ask.
  const asking = await say(client, THREE, { workersMode: null, modeId: 'ask' });
  await isDone(client, asking);
  expect(client.chat(asking).chat.workersMode).toBeUndefined();
  expect(cards(client, asking)[0]!.answer).toMatchObject({ mode: 'ask' });
  const chosen = await say(client, THREE, { workersMode: 'edits', modeId: 'ask' });
  await isDone(client, chosen);
  expect(cards(client, chosen)[0]!.answer).toMatchObject({ mode: 'edits' });

  await expect(client.ask('updateChat', { chatId: asking, workersMode: 'full' })).rejects.toThrow(TEAM_FULL_ACCESS);
  await client.ask('updateChat', { chatId: asking, workersMode: 'full', agreesToFull: true });
  expect(client.chat(asking).chat.workersMode).toBe('full');
});

test('leaving “By itself” forgets the choice, and it does not come back', async () => {
  const client = await online();
  await client.ask('setWithSpecialists', { withSpecialists: 'itself' });
  await client.ask('setWorkersMode', { workersMode: 'auto' });
  const id = await say(client);
  await isDone(client, id);
  await client.ask('updateChat', { chatId: id, withSpecialists: 'ask' });
  expect(client.chat(id).chat.workersMode).toBeUndefined();
  await client.ask('updateChat', { chatId: id, withSpecialists: 'itself' });
  expect(client.chat(id).chat.workersMode).toBeUndefined();
  await expect(client.ask('updateChat', { chatId: id, withSpecialists: 'alone', workersMode: 'edits' })).rejects.toThrow('By itself');

  await client.ask('setWithSpecialists', { withSpecialists: 'alone' });
  await client.ask('setWithSpecialists', { withSpecialists: 'itself' });
  await eventually(() => expect(client.state.workersMode ?? null).toBeNull());
  await expect(say(client, THREE, { withSpecialists: 'ask', workersMode: 'auto' })).rejects.toThrow('By itself');
});

/** A team of which all who build are at work until `release`. */
async function atWork(client: TestClient, mode: WorkerMode, tasks = THREE) {
  for (const name of ['Designer', 'Backend', 'Tester']) plays[name] ??= async ({ team }) => (await held, team.role === 'worker' && team.handIn('Done.'));
  const { id, card } = await propose(client, tasks);
  await client.ask('answerTeam', yes(card, mode));
  await eventually(() => expect(inputs.filter(({ name }) => name !== 'Lead')).toHaveLength(tasks.filter(({ after }) => !after.length).length));
  return id;
}

test('“Let them ask” brings everyone down to Accept edits at once, and says for whom that counts later', async () => {
  const client = await online();
  const id = await atWork(client, 'auto');
  expect(workers(client, id)).toMatchObject({ Designer: 'auto', Backend: 'workspace', Tester: 'auto', Reviewer: 'workspace' });
  expect(await client.ask('letTeamAsk', { chatId: id })).toEqual({ later: ['Tester'] });
  await eventually(() => expect(workers(client, id)).toEqual({ Designer: 'edits', Backend: 'workspace', Tester: 'edits', Reviewer: 'workspace' }));
  expect(told.sort()).toEqual([['Designer', 'edits'], ['Tester', 'edits']]);
  expect(cards(client, id)[0]!.answer).toMatchObject({ mode: 'auto' }); // What was chosen stays in the plan.
  release();
  await isDone(client, id);
  await expect(client.ask('letTeamAsk', { chatId: id })).rejects.toThrow('not at work any more');
});

test('after “Let them ask” no task that begins later is wider, and it makes nobody ask less', async () => {
  const client = await online();
  const id = await atWork(client, 'full', [task('Backend'), task('Designer', ['Backend'])]);
  expect(await client.ask('letTeamAsk', { chatId: id })).toEqual({ later: [] });
  release();
  await isDone(client, id);
  expect(heardBy('Designer')[0]!.input.modeId).toBe('edits');

  held = new Promise((resolve) => (release = resolve));
  inputs = [];
  const careful = await atWork(client, 'ask');
  expect(await client.ask('letTeamAsk', { chatId: careful })).toEqual({ later: [] });
  expect(workers(client, careful)).toMatchObject({ Designer: 'ask', Backend: 'read-only', Tester: 'ask' });
  release();
  await isDone(client, careful);
});

test('“Let them ask” works after Stop, and counts after Continue', async () => {
  const client = await online();
  const id = await atWork(client, 'full');
  await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(team(client, id)?.state).toBe('stopped'));
  release();
  await eventually(() => expect(client.chat(id).team!.workers.every(({ turns }) => turns.at(-1)?.state !== 'working')).toBe(true));
  expect(await client.ask('letTeamAsk', { chatId: id })).toEqual({ later: [] });
  inputs = [];
  plays = {};
  await client.ask('continueChat', { chatId: id });
  await isDone(client, id);
  expect(heardBy('Designer')[0]!.input.modeId).toBe('edits');
  expect(heardBy('Backend')[0]!.input.modeId).toBe('workspace');
});

test('who joins later starts careful, and nobody who is there changes', async () => {
  const client = await online();
  let asked = false;
  plays = {
    Designer: async ({ team }) => {
      if (team.role !== 'worker') return;
      if (!asked) return void ((asked = true), team.askLead('More hands?'));
      await held;
      team.handIn('Done.');
    },
    Lead: async ({ team, text }) => {
      if (team.role === 'lead' && text.includes('More hands?')) await team.propose({ reason: 'More.', tasks: [task('Tester')] });
    },
  };
  const { id, card } = await propose(client, [task('Designer'), task('Backend')]);
  await client.ask('answerTeam', yes(card, 'full'));
  await eventually(() => expect(cards(client, id)).toMatchObject([{}, { isMore: true, state: 'open', mode: 'edits' }]));
  const more = cards(client, id)[1]!;
  await expect(client.ask('answerTeam', yes(more, 'full', {}, false))).rejects.toThrow(TEAM_FULL_ACCESS);
  await client.ask('answerTeam', yes(more, 'edits', {}));
  await eventually(() => expect(workers(client, id)).toMatchObject({ Designer: 'full', Backend: 'full', Tester: 'edits' }));
  release();
  await client.ask('stopTurn', { chatId: id });
});

test('a worker is a chat that only the engine changes', async () => {
  const client = await online();
  const id = await atWork(client, 'edits');
  const { chat } = workerOf(client, id, 'Designer');
  await expect(client.ask('updateChat', { chatId: chat.id, modeId: 'full' })).rejects.toThrow('only your agent speaks with you');
  await expect(client.ask('updateChat', { chatId: chat.id, workersMode: null })).rejects.toThrow('only your agent speaks with you');
  release();
  await isDone(client, id);
});

test('a plan from before this can still be read', () => {
  const old = { id: 'i', chatId: 'c', turnId: 't', number: 1, createdAt: 1, kind: 'team', note: '', tasks: [], withoutAgents: [], suggestedLimit: 10, state: 'answered' };
  const worker = { name: 'Backend', agentId: 'codex', modelId: 'm', effortId: null, isReviewer: false };
  expect(TeamItem.parse({ ...old, workers: [worker], mode: 'auto', answer: { isStarted: true, text: null } }).answer).toEqual({ isStarted: true, text: null });
});

test('what an organisation turned off for Claude Code is seen', async () => {
  expect(await modesTurnedOffByOrganisation(folder, {})).toEqual([]);
  expect(await modesTurnedOffByOrganisation(folder, { permissions: { disableBypassPermissionsMode: 'disable' } })).toEqual(['full']);
  expect(await modesTurnedOffByOrganisation(folder, { disableAutoMode: 'disable' })).toEqual(['auto']);
  expect(await modesTurnedOffByOrganisation(folder, { permissions: { disableAutoMode: 'disable', disableBypassPermissionsMode: 'disable' } })).toEqual(['auto', 'full']);
});
