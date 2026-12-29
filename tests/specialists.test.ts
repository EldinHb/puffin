import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { ANOTHER, LIKE_CHAT, SpecialistDraft, chosenFor, insteadOf, lookWords, nearlyFull, pastWords, specialistProblem, specialistsFor, stagesOf, taskStatus, uniqueName, type Agent, type AgentModel, type LookItem, type Specialist } from '../src/protocol/index.ts';
import { withStrength } from '../src/engine/agents/strength.ts';
import { OUR_SPECIALISTS } from '../src/engine/specialist-texts.ts';
import { eventually, folder, naming, online, openTrusted, start, startChat, stop } from './engine-client.ts';

const draft: SpecialistDraft = { name: 'Maps', line: 'Everything on a map', text: 'You make maps.', mayChange: true, agent: LIKE_CHAT, model: 'everyday', effortId: 'medium', projectId: null };
const one = (id: string, more: Partial<Specialist> = {}): Specialist => ({ id, ...draft, isOn: true, from: 'user', isChanged: false, ...more });
const model = (id: string, more: Partial<AgentModel> = {}): AgentModel => ({ id, name: id.toUpperCase(), efforts: [{ id: 'high', name: 'High' }, { id: 'medium', name: 'Medium' }], defaultEffortId: 'medium', hasPrice: true, withoutModes: [], ...more });
const agent = (id: string, more: Partial<Agent> = {}): Agent => ({ id, name: id === 'claude' ? 'Claude Code' : 'Codex', models: [model(`${id}-big`, { strength: 'strong' }), model(`${id}-usual`, { strength: 'everyday' })], defaultModelId: `${id}-big`, modes: [], defaultModeId: null, problem: null, warnings: [], takesMessages: true, ...more });
const signedOut = { problem: { code: 'agent-not-signed-in' as const, message: 'Nobody is signed in.', fix: null } };
const chat = { agentId: 'claude', modelId: 'claude-usual', effortId: 'medium' };

test('the texts are those of the design', () => {
  const design = readFileSync('design/specialists-texts.md', 'utf8').split('\n').map((line) => line.replace(/^> ?/, '')).join('\n');
  for (const { name, line, text } of OUR_SPECIALISTS) {
    expect(design).toContain(`## ${name}\n*${line}.*`);
    expect(design).toContain(text);
    expect(SpecialistDraft.shape.text.safeParse(text).success).toBe(true);
  }
  expect(OUR_SPECIALISTS).toHaveLength(6);
  expect(OUR_SPECIALISTS.filter(({ mayChange }) => !mayChange).map(({ id }) => id)).toEqual(['reviewer', 'security']);
});

test.each<[string, Partial<SpecialistDraft>, string | null]>([
  ['all is well', {}, null],
  ['no name', { name: ' ' }, 'It has no name yet.'],
  ['no line', { line: '' }, 'Say what it is good at. Your agent chooses by that.'],
  ['a name that is there', { name: 'frontend' }, 'There is a frontend for all projects already. Choose another name, or one project.'],
  ['the same name in a project', { name: 'Frontend', projectId: 'p' }, null],
  ['twice in a project', { name: 'Zones', projectId: 'p' }, 'There is a Zones for garden already. Choose another name, or another project.'],
  ['the name of the lead', { name: 'lead' }, '“lead” is somebody else in a team. Choose another name.'],
  ['a model without its agent', { model: 'opus' }, 'Choose an agent before you choose one of its models.'],
  ['who builds and wants another maker', { agent: ANOTHER }, 'One that changes files cannot be “Different from who wrote the code”. Choose another agent.'],
  ['a long name', { name: 'x'.repeat(41) }, 'A name can have 40 characters.'],
])('the form: %s', (_, change, problem) => {
  const all = [one('frontend', { name: 'Frontend' }), one('zones', { name: 'Zones', projectId: 'p' }), one('mod/maps', { from: 'plugin' })];
  expect(specialistProblem({ ...draft, ...change }, all, [{ id: 'p', name: 'garden' }], null)).toBe(problem);
});

test('one of the project takes the place of a general one, and one of a plugin of nobody', () => {
  const all = [one('general', { name: 'Frontend' }), one('own', { name: 'frontend', projectId: 'p' }), one('off', { name: 'Off', isOn: false }), one('mod/frontend', { name: 'Frontend', from: 'plugin' }), one('other', { name: 'Other', projectId: 'q' })];
  expect(specialistsFor(all, 'p').map(({ id }) => id)).toEqual(['own']);
  expect(specialistsFor(all, 'q').map(({ id }) => id)).toEqual(['general', 'other']);
});

test('the choice of agent, model and effort, and what the user hears when it is another', () => {
  const both = [agent('claude'), agent('codex')];
  const wants = (more: Partial<Specialist>) => ({ agent: LIKE_CHAT, model: 'strong', effortId: 'high', mayChange: true, ...more });
  expect(chosenFor(wants({}), chat, both, [])).toEqual({ agentId: 'claude', modelId: 'claude-big', effortId: 'high', note: null });
  const reviewer = wants({ agent: ANOTHER, mayChange: false });
  expect(chosenFor(reviewer, chat, both, ['claude'])).toMatchObject({ agentId: 'codex', modelId: 'codex-big', note: null });
  const noCodex = [agent('claude'), agent('codex', signedOut)];
  expect(chosenFor(reviewer, chat, noCodex, ['claude'])).toMatchObject({ agentId: 'claude', note: 'Codex is not signed in, so an agent that built it also checks it.' });
  expect(chosenFor(reviewer, chat, [agent('claude')], ['claude'])).toMatchObject({ note: 'There is no other agent, so an agent that built it also checks it.' });
  expect(chosenFor(wants({ agent: 'codex' }), chat, both, [], [{ agentId: 'codex', why: 'is at its limit' }])).toMatchObject({ agentId: 'claude', note: 'Codex is at its limit, so Claude Code does it.' });
  // A model that is gone, one of another agent, and an effort that it does not have.
  expect(chosenFor(wants({ agent: 'codex', model: 'codex-old', effortId: 'max' }), chat, both, [])).toEqual({ agentId: 'codex', modelId: 'codex-big', effortId: 'medium', note: 'Codex does not have its model any more, so it gets CODEX-BIG.' });
  expect(chosenFor(wants({ agent: 'codex', model: 'codex-usual' }), chat, noCodex, [])).toMatchObject({ agentId: 'claude', modelId: 'claude-usual' });
  expect(insteadOf({ agent: 'codex' }, noCodex)).toBe('Codex is not signed in. Until then it uses the same agent as your chat.');
  expect(insteadOf({ agent: 'codex' }, both)).toBeNull();
});

test('strong and everyday: the first known model that the agent offers, and its own default when it knows none', () => {
  const marks = (agentId: string, ids: string[]) => withStrength(agentId, ids.map((id) => model(id))).flatMap(({ id, strength }) => (strength ? [[strength, id]] : []));
  expect(marks('claude', ['default', 'opus', 'fable', 'sonnet', 'haiku'])).toEqual([['strong', 'opus'], ['everyday', 'sonnet']]);
  expect(marks('codex', ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna'])).toEqual([['strong', 'gpt-6.2-astra'], ['everyday', 'gpt-6.2-sol']]);
  expect(marks('antigravity', ['gemini-4-neon', 'gemini-4-carbon'])).toEqual([['everyday', 'gemini-4-neon'], ['strong', 'gemini-4-carbon']]);
  expect(marks('codex', ['gpt-9'])).toEqual([]);
  const unknown = agent('codex', { models: [model('gpt-9-small'), model('gpt-9')], defaultModelId: 'gpt-9' });
  expect(chosenFor({ agent: 'codex', model: 'strong', effortId: 'high', mayChange: true }, chat, [agent('claude'), unknown], [])).toMatchObject({ modelId: 'gpt-9', note: null });
});

test('the stages of a plan', () => {
  const task = (title: string, worker: string, ...after: string[]) => ({ title, worker, after });
  const workers = ['A', 'B'].map((name) => ({ name, isReviewer: false }));
  const names = (tasks: ReturnType<typeof task>[], all = [...workers, { name: 'Reviewer', isReviewer: true }]) => stagesOf({ tasks, workers: all }).map((stage) => [stage.name, ...stage.tasks, ...stage.reviewers]);
  expect(names([task('draw', 'A'), task('links', 'A', 'draw'), task('dialog', 'B', 'draw'), task('try', 'B', 'links', 'dialog')])).toEqual([['First', 'draw'], ['Then, side by side', 'links', 'dialog'], ['Then', 'try'], ['At the end', 'Reviewer']]);
  expect(names([task('one', 'A'), task('two', 'B')], workers)).toEqual([['Side by side', 'one', 'two']]);
  expect(names([task('one', 'A'), task('two', 'A')], workers)).toEqual([['First', 'one', 'two']]); // One does them one by one.
  expect(names([])).toEqual([['First', 'Reviewer']]);
  expect(names([task('more', 'A', 'of the team that works')], workers)).toEqual([['First', 'more']]);
});

test('names, amounts and limits in words', () => {
  expect(['Frontend', 'frontend'].reduce<string[]>((all, name) => [...all, uniqueName(name, all)], [])).toEqual(['Frontend', 'frontend 2']);
  expect(pastWords({ count: 3, least: 2.1, most: 5.8 })).toBe('Your last three teams cost $2.10 to $5.80.');
  expect(pastWords({ count: 1, least: 2, most: 2 })).toBe('Your last team cost $2.00.');
  expect(pastWords(undefined)).toBeNull();
  const windows = [{ name: '5 hours', usedPercent: 84.6, resetsAt: 9 }, { name: 'Week', usedPercent: 91, resetsAt: 1 }];
  expect(nearlyFull([{ id: 'a', name: 'Claude Code', subscription: { name: null, windows, readAt: 0 } }], ['a'], 5)).toEqual(['Claude Code has used 84% of its 5 hours. This team may reach the limit.']);
});

// ---- With an engine ----

test('specialists are changed, turned off, reset, removed and brought back, also after a restart', async () => {
  await start();
  let client = await online();
  const now = (id: string) => client.state.specialists.find((other) => other.id === id);
  expect(client.state.specialists.map(({ name }) => name)).toEqual(['Designer', 'Frontend', 'Backend', 'Tester', 'Reviewer', 'Security']);
  expect(client.state.withSpecialists).toBe('ask');
  const { id } = await client.ask('saveSpecialist', { specialist: draft });
  await client.ask('saveSpecialist', { id: 'tester', specialist: { ...draft, name: 'Tester', text: 'Try harder.' } });
  await client.ask('switchSpecialist', { id, isOn: false });
  await client.ask('setWithSpecialists', { withSpecialists: 'itself' });
  stop();
  await start();
  client = await online();
  await eventually(() => expect(client.state.withSpecialists).toBe('itself'));
  expect(now('tester')).toMatchObject({ text: 'Try harder.', isChanged: true, isOn: true });
  expect(now(id)).toMatchObject({ name: 'Maps', isOn: false, from: 'user' });

  const before = now('tester')!;
  await client.ask('resetSpecialist', { id: 'tester' });
  await eventually(() => expect(now('tester')).toMatchObject({ isChanged: false, effortId: 'medium' }));
  const { name, line, text, mayChange, agent, model, effortId, projectId } = before;
  await client.ask('saveSpecialist', { id: 'tester', specialist: { name, line, text, mayChange, agent, model, effortId, projectId } });
  await eventually(() => expect(now('tester')).toEqual(before));

  await client.ask('removeSpecialist', { id });
  await eventually(() => expect(now(id)).toBeUndefined());
  await client.ask('saveSpecialist', { id, specialist: draft });
  await eventually(() => expect(now(id)).toMatchObject({ name: 'Maps', isOn: false })); // As it was.
  await expect(client.ask('saveSpecialist', { specialist: draft })).rejects.toThrow('There is a Maps for all projects already.');
  await expect(client.ask('removeSpecialist', { id: 'tester' })).rejects.toThrow('cannot be removed');
});

test('at most twenty are on', async () => {
  await start();
  const client = await online();
  for (let number = 7; number <= 20; number++) await client.ask('saveSpecialist', { specialist: { ...draft, name: `Maps ${number}` } });
  await expect(client.ask('saveSpecialist', { specialist: draft })).rejects.toThrow('20 specialists can be on');
  await client.ask('switchSpecialist', { id: 'designer', isOn: false });
  await client.ask('saveSpecialist', { specialist: draft });
  await expect(client.ask('switchSpecialist', { id: 'designer', isOn: true })).rejects.toThrow('20 specialists can be on');
});

test('a chat keeps the choice with which it began, and can get another', async () => {
  await start();
  const client = await online();
  await openTrusted(client, folder);
  const first = await startChat(client, 'Hello');
  await client.ask('setWithSpecialists', { withSpecialists: 'alone' });
  const second = await startChat(client, 'Hello again');
  await eventually(() => expect([first, second].map((id) => client.chat(id).chat.withSpecialists)).toEqual(['ask', 'alone']));
  await client.ask('updateChat', { chatId: first, withSpecialists: 'itself' });
  await eventually(() => expect(client.chat(first).chat.withSpecialists).toBe('itself'));
});

async function onStage(text: string) {
  await start();
  const client = await online();
  await openTrusted(client, folder);
  return { client, chatId: await startChat(client, text) };
}

test('on the stage: a look in every state, to read along, and Stop ends what works', async () => {
  const { client, chatId } = await onStage('Show: looks');
  const looks = () => client.chat(chatId).items.filter((item): item is LookItem => item.kind === 'look');
  await eventually(() => expect(looks()).toHaveLength(6));
  await eventually(() => expect(looks().map((item) => [item.name + lookWords(item).says, lookWords(item).status])).toEqual([
    ['Designer checked this: read the answer', null],
    ['Reviewer checked this: 1 remark', null],
    ['Tester could not finish: Fake agent is at its limit. Your agent goes on without it.', null],
    ['Backend was stopped. Your agent goes on without it.', null],
    ['Security is checking: “Can somebody guess a link?”', 'Working'],
    ['Frontend is checking: “Which part has the dialog already?”', 'Waits for its turn'],
  ]));
  const { workerId, workTurnId } = looks()[4]!;
  const worker = client.chat(chatId).team!.workers.find((other) => other.chat.id === workerId)!;
  expect(worker.turns.map(({ id, state }) => [id, state])).toEqual([[workTurnId, 'working']]);
  expect((await client.ask('loadInstructions', { chatId: workerId })).all).toMatchObject([{ text: OUR_SPECIALISTS[5]!.text }]);
  await client.ask('stopTurn', { chatId });
  await eventually(() => expect(looks().map(({ state }) => state)).toEqual(['done', 'done', 'failed', 'stopped', 'stopped', 'stopped']));
});

test('on the stage: asked again', async () => {
  const { client, chatId } = await onStage('Show: asked again');
  await eventually(() => expect(client.chat(chatId).items.flatMap((item) => (item.kind === 'look' ? [[item.name + lookWords(item).says, lookWords(item).status]] : []))).toEqual([
    ['Frontend, who worked here before, is checking: “Why is it wider than the screen?”', 'Working'],
    ['Backend is checking: “What happens with a link of last year?”', 'Starts fresh, with its last summary'],
  ]));
});

test('on the stage: a plan with specialists, that begins after a yes', async () => {
  const { client, chatId } = await onStage('Show: team plan without codex');
  const card = () => client.chat(chatId).items.find((item) => item.kind === 'team');
  await eventually(() => expect(card()?.state).toBe('open'));
  const item = card()!;
  expect(item.workers.map(({ name, modelId }) => [name, modelId])).toEqual([['Designer', 'fake-large'], ['Backend', 'fake-large'], ['Frontend', 'fake-small'], ['Tester', 'fake-small'], ['Reviewer', 'fake-gemini']]);
  // What the lead chose otherwise than the setting, so that its line can be seen.
  expect(item.workers.flatMap(({ name, fit }) => (fit ? [[name, fit.usual.modelId]] : []))).toEqual([['Backend', 'fake-small']]);
  expect(stagesOf(item).map(({ name }) => name)).toEqual(['First', 'Then, side by side', 'Then', 'At the end']);
  await client.ask('answerTeam', { ...naming(item), answer: { workers: item.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: 'edits', withReview: true }, text: null });
  await eventually(() => expect(client.chat(chatId).team?.workers.map(({ chat }) => chat.lead!.specialistId)).toEqual(['designer', 'backend', 'frontend', 'tester', 'reviewer']));
  await eventually(() => expect(client.chat(chatId).chat.team?.state).toBe('done'));
});

test('on the stage: started by itself, and one at a limit', async () => {
  const { client, chatId } = await onStage('Show: team at a limit');
  const tasks = () => client.chat(chatId).team?.tasks ?? [];
  await eventually(() => expect(tasks().some(({ waitsForAgent }) => waitsForAgent)).toBe(true));
  expect(client.chat(chatId).items.find((item) => item.kind === 'team')).toMatchObject({ isByItself: true, state: 'answered', answer: { isStarted: true } });
  expect(client.status(chatId)).toBe('Working'); // Nobody has to do anything.
  const said = tasks().map((task) => taskStatus(client.chat(chatId), task).text);
  expect(said).toEqual(['Done, will be reviewed at the end', 'Working', expect.stringMatching(/^Waits until (\w+ )?(at )?\d\d:\d\d, Fake Codex is at its limit$/), 'Waits for “Make the links” and “Build the dialog”', 'Waits for the others']);
});
