import { beforeEach, expect, test } from 'vitest';
import type { Plan, TeamCalls, TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { taskStatus, type Params, type TeamItem } from '../src/protocol/index.ts';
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
