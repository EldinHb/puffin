import { beforeEach, expect, test } from 'vitest';
import { z } from 'zod';
import type { Plan, TeamCalls, TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { atLimit } from '../src/engine/agents/subscription.ts';
import { fitted, isAbove, isWithin, takeOver } from '../src/engine/fit.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { taskStatus, type AgentModel, type Params, type TeamItem } from '../src/protocol/index.ts';
import { agentThat, eventually, folder, naming, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';

// Who is in a plan, in which order, and what each of them begins with.

interface Turn {
  text: string;
  team: TeamCalls;
  input: TurnInput;
  events: TurnEvents;
}
/** What each does in a turn, by its name. Without a word here it hands in, or finds nothing. */
let plays: Record<string, (turn: Turn) => unknown> = {};
let inputs: { name: string; text: string; input: TurnInput }[] = [];
let refused: string[] = [];
/** In dollars, by Backend in a turn. */
let spent: number | null = 0;

const kinds = (['fake', 'codex', 'antigravity'] as const).map((id) => new FakeAgent(0, id));
const agents = kinds.map((kind) =>
  Object.assign(agentThat(async (input, events) => {
    const text = withoutMarks(input.prompt ?? '');
    const team = input.team!;
    events.session('talk');
    const [, plan] = /PLAN (\{.*\})/s.exec(text) ?? [];
    if (team?.role === 'none' && plan) {
      const { userWords, ...rest } = JSON.parse(plan) as Plan;
      const answer = await team.propose({ ...rest, ...(userWords && { userWords: turned(userWords) }) }).catch((error: Error) => (refused.push(error.message), error.message));
      return events.text('answer', answer);
    }
    const name = !team || team.role === 'none' || team.role === 'lead' ? 'Lead' : /You are (.+?) in a team/.exec(text)![1]!;
    inputs.push({ name, text, input });
    if (name === 'Backend') events.usage({ inputTokens: 1, cachedTokens: 0, outputTokens: 1, dollars: spent });
    if (plays[name]) await plays[name]({ text, team, input, events });
    else if (team?.role === 'worker') team.handIn(`${name} is done.`);
    else if (team?.role === 'reviewer') team.review([]);
    events.text('answer', 'Fine.');
  }, () => kind.describe()), { onlyLooks: true }));

beforeEach(async () => {
  [plays, inputs, refused, spent] = [{}, [], [], 0];
  stop();
  await start(0, agents, undefined, () => new ScriptedCopies(0));
});

/** Else the user would have written them, because the plan is in the message. */
const turned = (words: string) => [...words].reverse().join('');
const task = (worker: string, title = worker, after: string[] = [], why = `it is for ${worker}`) => ({ title, text: `Do ${title}.`, worker, after, why });
const cards = (client: TestClient, id: string) => client.chat(id).items.filter((item): item is TeamItem => item.kind === 'team');

/** The scripted copies are only for chats with that word. */
async function say(client: TestClient, plan: Partial<Plan>, words = '', more: Partial<Params<'startChat'>> = {}) {
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: `For a team. ${words} PLAN ${JSON.stringify({ reason: 'Why.', tasks: [], ...plan, ...(plan.userWords && { userWords: turned(plan.userWords) }) })}`, ...more });
  return chatId;
}
async function propose(client: TestClient, plan: Partial<Plan>, words?: string, more?: Partial<Params<'startChat'>>) {
  const id = await say(client, plan, words, more);
  await eventually(() => expect([cards(client, id).length, refused]).toEqual([1, []]));
  return { id, card: cards(client, id)[0]! };
}
async function no(client: TestClient, plan: Partial<Plan>, words?: string, more?: Partial<Params<'startChat'>>) {
  const id = await say(client, plan, words, more);
  await eventually(() => expect(client.chat(id).turns.at(-1)!.state).toBe('done'));
  expect(cards(client, id)).toEqual([]);
  return refused.pop();
}
type Choice = Partial<NonNullable<Params<'answerTeam'>['answer']>['workers'][number]>;
const yes = (card: TeamItem, change: Record<string, Choice | null> = {}, withReview = true): Params<'answerTeam'> => ({
  ...naming(card), text: null,
  answer: { workers: card.workers.flatMap(({ name, agentId, modelId, effortId }) => (change[name] === null ? [] : [{ name, agentId, modelId, effortId, ...change[name] }])), mode: card.mode, withReview },
});
const isDone = (client: TestClient, id: string) => eventually(() => expect([client.chat(id).chat.team?.state, client.chat(id).chat.team?.problem]).toEqual(['done', null]));
const heardBy = (name: string) => inputs.filter((one) => one.name === name);

test('a line of different specialists is a plan, with who, why and which model', async () => {
  const client = await online();
  const { card } = await propose(client, { tasks: [task('Designer'), task('frontend', 'Screen', ['Designer']), task('Tester', 'Test', ['Screen'])], reviewers: [{ specialist: 'Reviewer' }, { specialist: 'Security', why: 'others get a link' }] });
  expect(card.workers).toMatchObject([
    { name: 'Designer', specialistId: 'designer', agentId: 'fake', modelId: 'fake-large', isReviewer: false },
    { name: 'Frontend', specialistId: 'frontend', agentId: 'fake', modelId: 'fake-small', isReviewer: false },
    { name: 'Tester', specialistId: 'tester', isReviewer: false },
    { name: 'Reviewer', specialistId: 'reviewer', agentId: 'codex', isReviewer: true },
    { name: 'Security', specialistId: 'security', agentId: 'codex', isReviewer: true, why: 'others get a link' },
  ]);
  expect(card.tasks.map(({ worker, why }) => [worker, why])).toEqual([['Designer', 'it is for Designer'], ['Frontend', 'it is for frontend'], ['Tester', 'it is for Tester']]);
  expect(card.past).toBeUndefined();
});

test('two of the same kind are two members', async () => {
  const client = await online();
  const { card } = await propose(client, { tasks: [task('Frontend 2', 'A'), task('Frontend', 'B'), task('Frontend 2', 'C')] });
  expect(card.workers.map(({ name, specialistId }) => [name, specialistId])).toEqual([['Frontend', 'frontend'], ['Frontend 2', 'frontend'], ['Reviewer', 'reviewer']]);
  expect(card.tasks.map(({ worker }) => worker)).toEqual(['Frontend', 'Frontend 2', 'Frontend']);
});

test('what makes no sense is refused, with what to do', async () => {
  const client = await online();
  expect(await no(client, { tasks: [task('Poet')] })).toBe('There is no specialist “Poet”. There are: Designer, Frontend, Backend, Tester, Reviewer, Security.');
  expect(await no(client, { tasks: [task('Security')] })).toContain('Security only reads, so it cannot do a task.');
  expect(await no(client, { tasks: [task('Backend', 'A'), task('Backend', 'B', ['A'])] })).toContain('Backend would do all of this');
  expect(await no(client, { tasks: [task('Designer'), task('Frontend')], reviewers: ['Reviewer', 'Security', 'Tester'].map((specialist) => ({ specialist })) })).toContain('3 reviewers, and 2 is the most');
  expect(await no(client, { tasks: [task('Designer'), task('Frontend')], reviewers: ['Security', 'security'].map((specialist) => ({ specialist })) })).toBe('Name each reviewer once.');
  await client.ask('switchSpecialist', { id: 'reviewer', isOn: false });
  expect(await no(client, {})).toContain('There is nobody to review it.');
  const { card } = await propose(client, { tasks: [task('Designer'), task('Frontend')] });
  expect(card.workers.map(({ name }) => name)).toEqual(['Designer', 'Frontend']); // The user turned the usual one off.
});

test('the words of the user count, and only when they are theirs', async () => {
  const client = await online();
  const chain = { tasks: [task('Backend', 'A'), task('Backend', 'B', ['A'])] };
  expect(await no(client, { ...chain, userWords: 'make a team' })).toContain('The user did not write “make a team”');
  await propose(client, { ...chain, userWords: 'werk met een team' }, 'Werk met een team!');
  const alone = { withSpecialists: 'alone' as const };
  expect(await no(client, { tasks: [task('Designer'), task('Frontend')] }, '', alone)).toContain('only when the user asks for one');
  await propose(client, { tasks: [task('Designer'), task('Frontend')], userWords: 'with a team' }, 'Do it with a team.', alone);
});

test('without any specialist there is no team to propose', async () => {
  const client = await online();
  for (const { id } of client.state.specialists) await client.ask('switchSpecialist', { id, isOn: false });
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'Hello' });
  await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('done'));
  const names = inputs[0]!.input.tools!.map(({ name }) => name);
  expect(names).not.toContain('propose_team');
  expect(names).not.toContain('ask_specialist');
});

test('each begins with its own instructions, and keeps those when they change', async () => {
  const client = await online();
  let turns = 0;
  plays = { Designer: async ({ team }) => {
    if (turns++) return team.handIn('Done.');
    const designer = client.state.specialists.find(({ id }) => id === 'designer')!;
    const { name, line, mayChange, agent, model, effortId, projectId } = designer;
    await client.ask('saveSpecialist', { id: 'designer', specialist: { name, line, mayChange, agent, model, effortId, projectId, text: 'NEW WORDS' } });
    team.askLead('Which one?');
  }, Lead: ({ team, text }) => void (text.includes('asks') && team.message({ to: ['Designer'], text: 'The first.', needsAnswer: true })) };
  const { id, card } = await propose(client, { tasks: [task('Designer'), task('Backend')] });
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  expect(heardBy('Designer')).toHaveLength(2);
  for (const { input } of heardBy('Designer')) expect(input.about).toContain('# How you work\n\nYou design for the person');
  expect(heardBy('Backend')[0]!.input.about).toContain('# How you work\n\n');
  expect(heardBy('Backend')[0]!.input.about).not.toContain('You design for the person');
  expect(heardBy('Lead')[0]!.input.about).not.toContain('# How you work');
  // Held by the system itself, as a look: tests/real/looks.spec.ts has what that means for each agent.
  expect(heardBy('Reviewer')[0]!.input).toMatchObject({ isLook: true, isAlone: true, nobodyAnswers: true, repositories: [{ access: 'read', sandbox: true, servers: [], allowRules: [] }] });
  expect(heardBy('Backend')[0]!.input.isLook).toBeUndefined();
  const designer = client.chat(id).team!.workers.find(({ chat }) => chat.title === 'Designer')!.chat;
  expect((await client.ask('loadInstructions', { chatId: designer.id })).all).toMatchObject([{ text: expect.stringContaining('You design for the person') as string }]);
});

test('the user puts another specialist in the place of one, and leaves a reviewer out', async () => {
  const client = await online();
  const { id, card } = await propose(client, { tasks: [task('Designer'), task('Frontend', 'Screen', ['Designer'])], reviewers: [{ specialist: 'Reviewer' }, { specialist: 'Security' }] });
  await expect(client.ask('answerTeam', yes(card, { Designer: { specialistId: 'reviewer' } }))).rejects.toThrow('Reviewer only reads, so it cannot do this.');
  await expect(client.ask('answerTeam', yes(card, { Designer: { specialistId: 'gone' } }))).rejects.toThrow('The specialist for Designer does not exist any more.');
  await expect(client.ask('answerTeam', yes(card, { Designer: null }))).rejects.toThrow('Choose one agent for Designer.');
  await client.ask('answerTeam', yes(card, { Designer: { specialistId: 'frontend' }, Reviewer: null, Security: { specialistId: 'tester' } }));
  await isDone(client, id);
  const members = client.chat(id).team!.workers.map(({ chat }) => [chat.title, chat.lead!.specialistId, chat.lead!.isReviewer]);
  expect(members).toEqual([['Frontend 2', 'frontend', false], ['Frontend', 'frontend', false], ['Tester', 'tester', true]]);
  // The card has who does it too, without the reason for who was proposed.
  const agreed = client.chat(id).items.find((item): item is TeamItem => item.kind === 'team')!;
  expect(agreed.workers.map((one) => [one.name, one.specialistId, one.isReviewer])).toEqual(members);
  expect(agreed.tasks.map(({ worker, why }) => [worker, why !== undefined])).toEqual([['Frontend 2', false], ['Frontend', true]]);
  expect(client.chat(id).team!.tasks.filter(({ isReview }) => !isReview).map(({ why }) => why !== undefined)).toEqual([false, true]);
  expect(heardBy('Frontend 2')[0]!.text).toContain('Your task: Designer');
  // Whatever its own setting says, who reviews only reads.
  expect(heardBy('Tester')[0]!.input.repositories[0].access).toBe('read');
});

test('a design is handed in as a whole, and one that is too long comes back', async () => {
  const client = await online();
  const design = `${'x'.repeat(7990)} THE END.`;
  plays = { Designer: ({ team }) => {
    expect(() => team.handIn('x'.repeat(8001))).toThrow('That are 8001 characters, and 8000 is the most.');
    expect(() => team.message({ to: ['Lead'], text: 'x'.repeat(5001), needsAnswer: false })).toThrow('5000 is the most');
    team.handIn(design);
  } };
  const { id, card } = await propose(client, { tasks: [task('Designer'), task('Frontend', 'Screen', ['Designer'])] });
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  expect(heardBy('Frontend')[0]!.text).toContain(design);
  await client.ask('loadMessages', { chatId: id });
  await eventually(() => expect(client.chat(id).team!.messages!.some(({ text }) => text === design)).toBe(true));
});

test('what two reviewers find goes back once, and then both look again', async () => {
  const client = await online();
  const rounds: string[] = [];
  let letGo = () => {};
  const slow = new Promise<void>((done) => (letGo = done));
  const review = (name: string, finds: string[]) => ({ team, text }: Turn) => {
    rounds.push(`${name} ${/This is round (\d)/.exec(text)![1]}`);
    const found = finds.shift();
    team.review(found ? [{ task: 'Backend', text: found }] : []);
  };
  const reviewer = review('Reviewer', ['It fails for nobody.']);
  const security = review('Security', ['Anyone can read it.']);
  plays = {
    Reviewer: reviewer,
    Security: async (turn) => {
      await slow;
      security(turn);
    },
  };
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')], reviewers: [{ specialist: 'Reviewer' }, { specialist: 'Security' }] });
  await client.ask('answerTeam', yes(card));
  const tasks = () => client.chat(id).team!.tasks;
  await eventually(() => expect(tasks().find(({ title }) => title === 'Review the work: Reviewer')!.takenInAt).not.toBeNull());
  // The other one still looks, so nobody works on it yet.
  expect(tasks()[0]).toMatchObject({ findings: [{ text: 'It fails for nobody.', round: 1, isSolved: false }], reviewedAt: null });
  expect(tasks()[0]!.takenInAt).not.toBeNull();
  letGo();
  await isDone(client, id);
  expect(heardBy('Backend')).toHaveLength(2);
  for (const found of ['Reviewer says about “Backend”: - It fails for nobody.', 'Security says about “Backend”: - Anyone can read it.']) expect(heardBy('Backend')[1]!.text).toContain(found);
  expect(rounds.sort()).toEqual(['Reviewer 1', 'Reviewer 2', 'Security 1', 'Security 2']);
  expect(heardBy('Frontend')).toHaveLength(1);
  expect(tasks().filter(({ isReview }) => !isReview).every(({ reviewedAt, findings }) => reviewedAt !== null && findings.every(({ isSolved }) => isSolved))).toBe(true);
  const { workers } = client.chat(id).team!;
  expect(tasks()[0]!.findings.map(({ by }) => workers.find(({ chat }) => chat.id === by)!.chat.title)).toEqual(['Reviewer', 'Security']);
});

test('a yes for the chat is only for who the user talks to there, and a reviewer gets no yes at all', async () => {
  let isAllowed: boolean | undefined;
  const asks = { title: 'Run a command', detail: 'gh pr create', reason: null };
  plays = {
    Reviewer: async ({ team, events }) => {
      isAllowed = await events.approve(asks);
      team.review([]);
    },
  };
  const client = await online();
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')], reviewers: [{ specialist: 'Reviewer' }] });
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  expect(isAllowed).toBe(false);
  const repositoriesOf = (name: string) => heardBy(name)[0]!.input.repositories;
  expect(repositoriesOf('Lead')).toMatchObject([{ chatRules: [] }]);
  for (const name of ['Backend', 'Reviewer']) expect(repositoriesOf(name)[0], name).not.toHaveProperty('chatRules');
  expect(repositoriesOf('Reviewer')).toMatchObject([{ access: 'read', sandbox: true, servers: [], allowRules: [] }]);
});

test('the lead hears that all is well after the review, and what that could not check, in the one turn at the end', async () => {
  const client = await online();
  plays = { Reviewer: ({ team }) => {
    team.message({ to: ['Lead'], text: 'The tests of the server cannot run here.', needsAnswer: false });
    team.review([]);
  } };
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')] });
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  await eventually(() => expect(heardBy('Lead').at(-1)?.text).toContain('nothing that the review found is still open'));
  expect(heardBy('Lead')).toHaveLength(1);
  expect(heardBy('Lead')[0]!.text).toContain('The tests of the server cannot run here.');

  inputs = [];
  const alone = await propose(client, { tasks: [task('Backend'), task('Frontend')] });
  await client.ask('answerTeam', yes(alone.card, {}, false));
  await isDone(client, alone.id);
  await eventually(() => expect(heardBy('Lead').at(-1)?.text).toContain('The team is done'));
  expect(heardBy('Lead').at(-1)!.text).not.toContain('review');
});

test('reviewers that never agree end after three rounds, and the lead hears what is open', async () => {
  const client = await online();
  const never = ({ team }: Turn) => void team.review([{ task: 'Backend', text: 'Still wrong.' }]);
  plays = { Reviewer: never, Security: never };
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')], reviewers: [{ specialist: 'Reviewer' }, { specialist: 'Security' }] });
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  await eventually(() => expect(heardBy('Lead').at(-1)?.text).toContain('it is still open'));
  expect([heardBy('Reviewer').length, heardBy('Security').length, heardBy('Backend').length]).toEqual([3, 3, 3]);
});

test('a plan says what the last teams used, but not when a price is not known', async () => {
  const client = await online();
  for (const dollars of [2, null, 5, 1, 3]) {
    spent = dollars;
    const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')] });
    await client.ask('answerTeam', yes(card, {}, false));
    await isDone(client, id);
  }
  expect((await propose(client, { tasks: [task('Backend'), task('Frontend')] })).card.past).toEqual({ count: 3, least: 1, most: 5 });
});

test('“By itself” starts one team for what the user wrote. A next one, and one in Plan mode, is a card', async () => {
  const client = await online();
  const both = { tasks: [task('Backend'), task('Frontend')] };
  const itself = { withSpecialists: 'itself' as const };
  const planned = await propose(client, both, '', { ...itself, modeId: 'plan' });
  expect(planned.card).toMatchObject({ state: 'open' });

  plays = { Lead: async ({ team, text }) => void (team.role === 'none' && text.includes('The team is done') && (await team.propose({ reason: 'More.', ...both }))) };
  const { id, card } = await propose(client, both, '', itself);
  expect(card).toMatchObject({ state: 'answered', isByItself: true });
  await isDone(client, id);
  await eventually(() => expect(cards(client, id)).toMatchObject([{ isByItself: true }, { state: 'open' }]));
  expect(cards(client, id)[1]!.isByItself).toBeUndefined();
});

test('an agent that cannot be held to only reading does not review', async () => {
  stop();
  const [fake, codex] = agents;
  await start(0, [fake!, { ...codex!, onlyLooks: false }], undefined, () => new ScriptedCopies(0));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(2));
  const { card } = await propose(client, { tasks: [task('Backend'), task('Frontend')] });
  expect(card.workers.at(-1)).toMatchObject({ name: 'Reviewer', agentId: 'fake' });
  const other = client.state.agents.find(({ id }) => id === 'codex')!.models[0]!.id;
  await expect(client.ask('answerTeam', yes(card, { Reviewer: { agentId: 'codex', modelId: other } }))).rejects.toThrow('Fake Codex cannot be kept from changing files here, so it cannot review.');
  await client.ask('answerTeam', yes(card, { Backend: { agentId: 'codex', modelId: other } })); // To build it can.
});

test('one that is turned off or removed, or of another project, is refused with its row', async () => {
  const client = await online();
  const { card } = await propose(client, { tasks: [task('Designer'), task('Frontend')] });
  await client.ask('switchSpecialist', { id: 'frontend', isOn: false });
  await expect(client.ask('answerTeam', yes(card))).rejects.toThrow('Frontend, for Frontend, is off or not for this project.');
  await expect(client.ask('answerTeam', yes(card, { Frontend: { specialistId: 'backend' }, Designer: { specialistId: 'frontend' } }))).rejects.toThrow('Frontend, for Designer, is off');
  await client.ask('switchSpecialist', { id: 'frontend', isOn: true });
  await client.ask('answerTeam', yes(card));
});

test('a reviewer of before, whose agent cannot be held to reading, waits for another agent', async () => {
  const [fake, codex] = agents;
  let isHeld = true;
  const old = Object.defineProperty({ ...codex! }, 'onlyLooks', { get: () => isHeld });
  stop();
  await start(0, [fake!, old], undefined, () => new ScriptedCopies(0));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(2));
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')] });
  const modelId = client.state.agents.find((one) => one.id === 'codex')!.models[0]!.id;
  plays = { Backend: ({ team }) => ((isHeld = false), team.handIn('Done.')) };
  await client.ask('answerTeam', yes(card, { Reviewer: { agentId: 'codex', modelId } }));
  await eventually(() => expect(client.chat(id).chat.team).toMatchObject({ state: 'stopped', problem: { code: 'agent-unavailable', message: 'Fake Codex cannot be kept from changing files here, so it cannot review.' } }));
  const review = client.chat(id).team!.tasks.find(({ isReview, waitsForAgent }) => isReview && waitsForAgent)!;
  expect(review.waitsForAgent).toMatchObject({ until: null, cannotReview: true, instead: { agentId: 'fake' } });
  expect(taskStatus(client.chat(id), review)).toMatchObject({ icon: 'limit', text: 'Waits, Fake Codex cannot review here' });
  expect(heardBy('Reviewer')).toEqual([]);
  const { agentId, modelId: other, effortId } = review.waitsForAgent!.instead!;
  await client.ask('letOtherDo', { chatId: id, taskId: review.id, agentId, modelId: other, effortId });
  await isDone(client, id);
  expect(heardBy('Reviewer')[0]!.input.isLook).toBe(true);
});

// The lead fits model and effort to the task.

const levels = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
const everyday = (id: string, efforts: string[], defaultEffortId: string | null): AgentModel => ({ id, name: 'Fake Codex Mini', efforts: levels(...efforts), defaultEffortId, hasPrice: false, withoutModes: [], strength: 'everyday' });
/** As the others, with a choice of effort for the everyday model too, and such a model for Fake Codex. */
async function withEfforts(ofCodex = everyday('fake-codex-mini', ['low', 'medium'], 'medium')) {
  stop();
  await start(0, agents.map((agent) => ({
    ...agent,
    describe: async (process: (pid: number) => void) => {
      const found = await agent.describe(process);
      const models = found.id === 'codex' ? [...found.models, ofCodex] : found.models.map((one) => (one.id === 'fake-small' ? { ...one, efforts: levels('low', 'medium', 'high'), defaultEffortId: 'medium' } : one));
      return { ...found, models };
    },
  })), undefined, () => new ScriptedCopies(0));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  return client;
}
type Wishes = NonNullable<Plan['fit']>;
const two = { tasks: [task('Designer'), task('Frontend')] };
const choices = ({ workers }: TeamItem) => workers.map(({ name, modelId, effortId, fit }) => [name, modelId, effortId, ...(fit ? [fit.why, fit.usual.modelId, fit.usual.effortId] : [])]);
const low: Wishes = [
  { who: 'designer', model: 'everyday', effort: 'low', why: 'three small screens' },
  { who: 'Frontend', model: 'strong', effort: 'high', why: 'the hard part\u202E' },
  { who: 'Reviewer', effort: 'medium', why: 'little to read' },
];

test('with a card the lead goes up and down, and the card says why and what the setting gives', async () => {
  const client = await withEfforts();
  const { id, card } = await propose(client, { ...two, fit: low });
  const asked = [
    ['Designer', 'fake-small', 'low', 'three small screens', 'fake-large', 'high'],
    ['Frontend', 'fake-large', 'high', 'the hard part⟨U+202E⟩', 'fake-small', 'medium'],
    ['Reviewer', 'fake-codex', 'medium', 'little to read', 'fake-codex', 'high'],
  ];
  expect(choices(card)).toEqual(asked);
  await client.ask('answerTeam', yes(card));
  await isDone(client, id);
  expect(choices(cards(client, id)[0]!)).toEqual(asked);
  for (const [name, modelId, effortId] of asked) expect(heardBy(name!)[0]!.input, name).toMatchObject({ modelId, effortId });
});

test('what is the same as the setting says nothing', async () => {
  const client = await withEfforts();
  const { card } = await propose(client, { ...two, fit: [{ who: 'Designer', model: 'strong', effort: 'high', why: 'as ever' }, { who: 'Frontend', why: 'as ever' }] });
  expect(card.workers.filter(({ fit }) => fit)).toEqual([]);
});

test('after a yes the reason stays only with exactly the choice that it is about', async () => {
  const client = await withEfforts();
  const agreed = async (change: Record<string, Choice>) => {
    const { id, card } = await propose(client, { ...two, fit: low });
    await client.ask('answerTeam', yes(card, change));
    await isDone(client, id);
    return cards(client, id)[0]!.workers.map(({ fit }) => fit?.why.slice(0, 5));
  };
  expect(await agreed({ Designer: { effortId: 'medium' }, Frontend: { modelId: 'fake-small' }, Reviewer: { specialistId: 'security' } })).toEqual([undefined, undefined, undefined]);
  expect(await agreed({ Frontend: { agentId: 'codex', modelId: 'fake-codex' } })).toEqual(['three', undefined, 'littl']);
});

test('each of two of the same kind has its own, by the name that the lead gave it', async () => {
  const client = await withEfforts();
  const { card } = await propose(client, { tasks: [task('Frontend 2', 'A'), task('Frontend', 'B')], fit: [{ who: 'Frontend 2', model: 'strong', why: 'A is hard' }, { who: 'frontend', effort: 'low', why: 'B is small' }] });
  expect(card.tasks.map(({ title, worker }) => [title, worker])).toEqual([['A', 'Frontend'], ['B', 'Frontend 2']]);
  expect(choices(card).slice(0, 2)).toEqual([['Frontend', 'fake-large', 'medium', 'A is hard', 'fake-small', 'medium'], ['Frontend 2', 'fake-small', 'low', 'B is small', 'fake-small', 'medium']]);
});

test('a reviewer of the same specialist as a worker has its own too', async () => {
  const client = await withEfforts();
  const { card } = await propose(client, { tasks: [task('Tester'), task('Backend')], reviewers: [{ specialist: 'Tester' }], fit: [{ who: 'Tester 2', effort: 'low', why: 'little to try' }, { who: 'Tester', effort: 'high', why: 'many cases' }] });
  expect(card.workers.map(({ name, isReviewer, effortId }) => [name, isReviewer, effortId])).toEqual([['Tester', false, 'high'], ['Backend', false, 'high'], ['Tester 2', true, 'low']]);
});

test('what cannot be chosen is refused, with what there is', async () => {
  const client = await online();
  const why = 'it fits';
  const refusal = (...fit: Wishes) => no(client, { ...two, fit });
  expect(await refusal({ who: 'Poet', effort: 'low', why })).toBe('“Poet” in “fit” is not in this plan. There are: Designer, Frontend, Reviewer.');
  expect(await refusal({ who: 'Designer', effort: 'low', why }, { who: 'designer', effort: 'medium', why })).toBe('Name designer once in “fit”.');
  expect(await refusal({ who: 'Designer', effort: 'low', why: ' ' })).toContain('Say in a few words why Designer gets another model or effort');
  expect(await refusal({ who: 'Designer', effort: 'low', why: 'x'.repeat(61) })).toBe('The reason for Designer has 61 characters, and 60 is the most.');
  expect(await refusal({ who: 'Designer', effort: 'max', why })).toBe('Fake Large does not have the effort “max”. There is: low, medium or high.');
  expect(await refusal({ who: 'Frontend', effort: 'low', why })).toBe('Fake Small has no choice of effort, so there is none to ask for. Leave effort out for Frontend.');
  expect(await refusal({ who: 'Reviewer', model: 'everyday', why })).toBe('Fake Codex has no everyday model, so Reviewer keeps Fake Codex Model. Leave model out.');
  // To a model without a choice of effort it has none any more.
  const { card } = await propose(client, { ...two, fit: [{ who: 'Designer', model: 'everyday', why }] });
  expect(choices(card)[0]).toEqual(['Designer', 'fake-small', null, why, 'fake-large', 'high']);
});

test('a model that the user chose stays, and the effort can still be another', async () => {
  const client = await online();
  const { name, line, text, mayChange, projectId, effortId } = client.state.specialists.find(({ id }) => id === 'designer')!;
  await client.ask('saveSpecialist', { id: 'designer', specialist: { name, line, text, mayChange, projectId, effortId, agent: 'fake', model: 'fake-large' } });
  expect(await no(client, { ...two, fit: [{ who: 'Designer', model: 'everyday', why: 'small' }] })).toBe('The user chose one model for Designer, so it gets no other. Leave model out. You can still ask for an effort.');
  const { card } = await propose(client, { ...two, fit: [{ who: 'Designer', model: 'strong', effort: 'low', why: 'small' }] });
  expect(choices(card)[0]).toEqual(['Designer', 'fake-large', 'low', 'small', 'fake-large', 'high']);
});

test('who takes over at a limit never has a stronger model or more effort than the member had', async () => {
  for (const [ofCodex, wanted, stronger, more] of [
    [everyday('fake-codex-mini', ['low', 'medium'], 'medium'), { agentId: 'codex', modelId: 'fake-codex-mini', effortId: 'low' }, 'fake-codex', 'medium'],
    // It has no effort that low, so it is not offered. Antigravity has no choice of effort at all.
    [everyday('fake-codex-mini', ['medium', 'high'], 'high'), { agentId: 'antigravity', modelId: 'fake-gemini', effortId: null }, 'fake-codex', 'medium'],
  ] as const) {
    const client = await withEfforts(ofCodex);
    let turns = 0;
    plays = { Designer: ({ team }) => {
      if (!turns++) throw atLimit('Fake agent', '', Date.now() + 60 * 60_000);
      team.handIn('Done.');
    } };
    const { id, card } = await propose(client, { ...two, fit: [{ who: 'Designer', model: 'everyday', effort: 'low', why: 'small' }] });
    await client.ask('answerTeam', yes(card));
    const waiting = () => client.chat(id).team?.tasks.find(({ waitsForAgent }) => waitsForAgent);
    await eventually(() => expect(waiting()?.waitsForAgent?.instead).toMatchObject(wanted));
    const choose = (modelId: string, effortId: string | null) => client.ask('letOtherDo', { chatId: id, taskId: waiting()!.id, agentId: 'codex', modelId, effortId });
    await expect(choose(stronger, 'low')).rejects.toThrow('Fake Codex Model could be stronger, or work with more effort, than what Designer had.');
    await expect(choose('fake-codex-mini', more)).rejects.toThrow('could be stronger, or work with more effort');
    // Without an effort it would get the default of the model, which is higher.
    await expect(choose('fake-codex-mini', null)).rejects.toThrow('could be stronger, or work with more effort');
    const { agentId, modelId, effortId } = waiting()!.waitsForAgent!.instead!;
    await client.ask('letOtherDo', { chatId: id, taskId: waiting()!.id, agentId, modelId, effortId });
    await isDone(client, id);
    const { input } = heardBy('Designer').at(-1)!;
    expect(input).toMatchObject({ modelId: wanted.modelId, effortId: wanted.effortId });
    // It has the words of the lead as such, and never as those of the user.
    expect(input.prompt).toMatch(/^<teammate-message>\nYou are Designer in a team of agents\.[^]*Do Designer\.\n<\/teammate-message>$/);
    expect(input.about).toContain('{"from":"agent","text":"Your task: Designer');
    expect(input.about).not.toContain('{"from":"user"');
    inputs = [];
  }
});

test('a member with the default effort is taken over with the least, and not with the setting of its specialist', async () => {
  const client = await withEfforts(everyday('fake-codex-mini', ['low', 'high'], null));
  let turns = 0;
  plays = { Designer: ({ team }) => {
    if (!turns++) throw atLimit('Fake Codex', '', Date.now() + 60 * 60_000);
    team.handIn('Done.');
  } };
  const { id, card } = await propose(client, two);
  expect(client.state.specialists.find(({ id }) => id === 'designer')!.effortId).toBe('high');
  await client.ask('answerTeam', yes(card, { Designer: { agentId: 'codex', modelId: 'fake-codex-mini', effortId: null } }));
  const waiting = () => client.chat(id).team?.tasks.find(({ waitsForAgent }) => waitsForAgent);
  await eventually(() => expect(waiting()?.waitsForAgent?.instead).toMatchObject({ agentId: 'fake', modelId: 'fake-small', effortId: 'low' }));
  await expect(client.ask('letOtherDo', { chatId: id, taskId: waiting()!.id, agentId: 'fake', modelId: 'fake-small', effortId: 'high' })).rejects.toThrow('could be stronger, or work with more effort');
  await client.ask('letOtherDo', { chatId: id, taskId: waiting()!.id, agentId: 'fake', modelId: 'fake-small', effortId: 'low' });
  await isDone(client, id);
  expect(heardBy('Designer').at(-1)!.input).toMatchObject({ modelId: 'fake-small', effortId: 'low' });
});

test('a low effort still holds after a model that has no choice of it', async () => {
  const client = await withEfforts(everyday('fake-codex-mini', ['medium', 'high'], 'high'));
  plays = { Designer: ({ input }) => {
    throw atLimit(input.modelId === 'fake-gemini' ? 'Fake Antigravity' : 'Fake agent', '', Date.now() + 60 * 60_000);
  } };
  const { id, card } = await propose(client, { ...two, fit: [{ who: 'Designer', model: 'everyday', effort: 'low', why: 'small' }] });
  await client.ask('answerTeam', yes(card));
  const waiting = () => client.chat(id).team?.tasks.find(({ waitsForAgent }) => waitsForAgent);
  await eventually(() => expect(waiting()?.waitsForAgent?.instead).toMatchObject({ agentId: 'antigravity', effortId: null }));
  const to = (agentId: string, modelId: string, effortId: string | null) => client.ask('letOtherDo', { chatId: id, taskId: waiting()!.id, agentId, modelId, effortId });
  await to('antigravity', 'fake-gemini', null);
  await eventually(() => expect(waiting()?.waitsForAgent).toMatchObject({ agentName: 'Fake Antigravity', instead: { agentId: 'fake', modelId: 'fake-small', effortId: 'low' } }));
  // Medium is the least that this one has, and more than it had before the model without a choice.
  await expect(to('codex', 'fake-codex-mini', 'medium')).rejects.toThrow('could be stronger, or work with more effort');
  await client.ask('stopTurn', { chatId: id });
});

test('more workers can have their own, and never the name of a reviewer who is there', async () => {
  const client = await withEfforts();
  let asked = false;
  let answer: string | undefined;
  plays = {
    Backend: ({ team }) => (asked ? team.handIn('Done.') : ((asked = true), team.askLead('Who tries it?'))),
    Lead: async ({ team, text }) => {
      if (!text.includes('asks')) return;
      const more = { reason: 'To try it.', tasks: [task('Tester', 'Try it')] };
      await expect(team.propose({ ...more, fit: [{ who: 'Backend', effort: 'low', why: 'small' }] })).rejects.toThrow('Backend is at work already, so its model and effort stay as they are.');
      answer = await team.propose({ ...more, fit: [{ who: 'Tester', model: 'strong', why: 'many cases' }] });
      team.message({ to: ['Backend'], text: 'Tester tries it.', needsAnswer: true });
    },
  };
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')], reviewers: [{ specialist: 'Tester' }] });
  await client.ask('answerTeam', yes(card));
  await eventually(() => expect(cards(client, id)).toHaveLength(2));
  const more = cards(client, id)[1]!;
  expect(choices(more)).toEqual([['Tester 2', 'fake-large', 'medium', 'many cases', 'fake-small', 'medium']]);
  await client.ask('answerTeam', yes(more));
  await isDone(client, id);
  expect(answer).toContain('The user agreed. Tester 2 is fake');
  expect(heardBy('Tester 2')[0]!.text).toContain('Your task: Try it');
});

test('the tool says what each has now, and every agent can take what it asks', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'For a team.' });
  await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('done'));
  const tool = inputs[0]!.input.tools!.find(({ name }) => name === 'propose_team')!;
  expect(tool.description).toContain('[Now: strong model; effort high, can be low, medium or high; as everyday: no choice of effort]');
  expect(tool.description).toContain('[Now: everyday model; no choice of effort; as strong: can be low, medium or high]');
  expect(tool.description).toContain('[Now: strong model; effort high, can be low, medium or high; no everyday model]'); // The reviewer, with another agent.
  expect(z.toJSONSchema(z.object(tool.input), { io: 'input' })).toMatchObject({ properties: { fit: { type: 'array', items: { required: ['who', 'why'] } } } });
});

test('of what has no order nobody can say that it is less', () => {
  for (const [effort, than] of [['low', 'low'], [null, null], ['ultra', 'ultra'], ['none', 'low'], ['xhigh', 'max']] as const) expect(isAbove(effort, than), `${effort} ${than}`).toBe(false);
  for (const [effort, than] of [['max', 'xhigh'], ['low', null], [null, 'max'], ['ultra', 'max'], ['low', 'ultra']] as const) expect(isAbove(effort, than), `${effort} ${than}`).toBe(true);
});

test('one who takes over is never above what the member had, also where nobody can tell', () => {
  const model = (id: string, strength: 'strong' | 'everyday' | undefined, efforts: string[] = ['high', 'low', 'medium']) => ({ ...everyday(id, efforts, 'high'), strength });
  const agent = (...models: AgentModel[]) => ({ models });
  const both = agent(model('big', 'strong'), model('small', 'everyday'), model('other', undefined));
  expect(takeOver(both, { strength: 'strong', effortId: 'medium' })).toEqual({ modelId: 'big', effortId: 'medium' });
  expect(takeOver(both, { strength: 'strong', effortId: 'max' })).toEqual({ modelId: 'big', effortId: 'high' });
  expect(takeOver(both, { strength: 'everyday', effortId: 'high' })).toEqual({ modelId: 'small', effortId: 'high' });
  // Of a model without a strength nobody knows where it stands: only the everyday one then.
  expect(takeOver(both, { strength: undefined, effortId: 'high' })).toEqual({ modelId: 'small', effortId: 'high' });
  // The strong one has no effort that low, and the everyday one has.
  expect(takeOver(agent(model('big', 'strong', ['high']), model('small', 'everyday')), { strength: 'strong', effortId: 'low' })).toEqual({ modelId: 'small', effortId: 'low' });
  // Nobody knows what it worked with: the least there is.
  expect(takeOver(both, { strength: 'everyday', effortId: null })).toEqual({ modelId: 'small', effortId: 'low' });
  expect(takeOver(agent(model('small', 'everyday', [])), { strength: 'everyday', effortId: 'low' })).toEqual({ modelId: 'small', effortId: null });
  for (const [models, had] of [
    [agent(model('big', 'strong')), { strength: 'everyday', effortId: 'high' }], // No everyday model.
    [agent(model('other', undefined)), { strength: 'strong', effortId: 'high' }], // Nothing with a strength.
    [agent(model('small', 'everyday', ['medium', 'high'])), { strength: 'everyday', effortId: 'low' }], // No effort that low.
    [agent(model('small', 'everyday', ['ultra'])), { strength: 'everyday', effortId: 'low' }], // No order.
  ] as const) expect(takeOver(models, had)).toBeNull();
  expect(isWithin(model('other', undefined), 'low', { strength: 'strong', effortId: 'high' })).toBe(false);
  expect(isWithin(model('small', 'everyday'), null, { strength: 'everyday', effortId: 'high' })).toBe(false);
  expect(isWithin(model('small', 'everyday'), 'medium', { strength: 'everyday', effortId: null })).toBe(false);
});

test('where nobody is asked, a default that no one knows counts as more', () => {
  // As Claude Code, which does not say what its default is.
  const agent = { name: 'Claude Code', models: [{ ...everyday('opus', ['low', 'high'], null), name: 'Opus', strength: 'strong' as const }, { ...everyday('sonnet', ['low', 'high'], null), name: 'Sonnet' }] };
  const fit = (effortId: string | null, wish: { model?: 'everyday'; effort?: string }, onlyDown = true) => fitted('Designer', { model: 'strong', effortId }, { modelId: 'opus', effortId }, agent, { ...wish, why: 'small' }, onlyDown);
  expect(() => fit(null, { effort: 'low' })).toThrow('Puffin cannot tell whether that is more effort than Designer has now, and nobody is asked here, so it counts as more. Leave effort out.');
  expect(fit(null, { effort: 'low' }, false)).toMatchObject({ modelId: 'opus', effortId: 'low' });
  // Both keep the default of the agent, as the user set it.
  expect(fit(null, { model: 'everyday' })).toMatchObject({ modelId: 'sonnet', effortId: null });
  expect(fit('high', { model: 'everyday', effort: 'low' })).toMatchObject({ modelId: 'sonnet', effortId: 'low', fit: { usual: { modelId: 'opus', effortId: 'high' } } });
});

test('who takes over the lead after a turn of the team hears the team as the team, and the user as the user', async () => {
  const client = await online();
  let turns = 0;
  let chatId = '';
  plays = { Lead: async ({ text, events }) => {
    if (turns++ || !text.includes('The team is done')) return;
    await client.ask('sendMessage', { chatId, text: 'Keep it short.' });
    await eventually(() => expect(events.takeMessages()).toEqual(['Keep it short.']));
    events.got('Keep it short.');
    throw atLimit('Fake agent', '', Date.now() + 60 * 60_000);
  } };
  const { id, card } = await propose(client, { tasks: [task('Backend'), task('Frontend')] });
  chatId = id;
  await client.ask('answerTeam', yes(card, {}, false));
  await eventually(() => expect(client.chat(id).turns.at(-1)).toMatchObject({ state: 'failed', startedBy: 'team' }));
  expect(await client.ask('goOnWith', { chats: [{ chatId: id, turnId: client.chat(id).turns.at(-1)!.id }], agentId: 'codex', modelId: null, effortId: null })).toEqual({ refused: [] });
  await eventually(() => expect(heardBy('Lead')).toHaveLength(2));
  const { prompt, about } = heardBy('Lead')[1]!.input;
  // What the user wrote stands outside what the team wrote.
  expect(prompt).toContain('Keep it short.');
  expect(prompt!.replaceAll(/<teammate-message>[^]*?<\/teammate-message>/g, '')).not.toContain('The team is done');
  expect(prompt!.replaceAll(/<teammate-message>[^]*?<\/teammate-message>/g, '')).toContain('Keep it short.');
  expect(prompt).toContain('The team is done');
  expect(about).toContain('{"from":"agent","text":"Backend says about');
  expect(about).toContain('{"from":"user","text":"Keep it short."}');
});
