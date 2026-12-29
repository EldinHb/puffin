import { beforeEach, expect, test } from 'vitest';
import type { Plan, TurnInput } from '../src/engine/agents/agent.ts';
import { atLimit } from '../src/engine/agents/subscription.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { LOOK_TOOL } from '../src/engine/looks.ts';
import { TIMES } from '../src/engine/teams.ts';
import { chatStatus, ProblemError, taskStatus, type LookItem, type Task, type TeamItem } from '../src/protocol/index.ts';
import { agentThat, eventually, naming, online, start, stop, type TestClient } from './engine-client.ts';
import type { Store } from '../src/engine/store.ts';
import { accept, begin as beginIn, copiesOf, write } from './worktree-client.ts';

// A specialist that is asked again in the same chat, and one of which the agent is at its limit. With real copies.

interface Heard {
  who: string;
  agentId: string;
  text: string;
  input: TurnInput;
}
let heard: Heard[] = [];
/** Sessions that their agent does not have any more. */
let lost = new Set<string>();
/** Until when an agent is at its limit. 0 for one that does not say. */
let full: Record<string, number> = {};
let count = 0;

const kinds = (['fake', 'codex', 'antigravity'] as const).map((id) => ({ id, kind: new FakeAgent(0, id) }));
const agents = kinds.map(({ id, kind }) => Object.assign(agentThat(async (input, events) => {
  const text = withoutMarks(input.prompt ?? '');
  const [{ folder }] = input.repositories;
  const role = input.team?.role ?? 'look';
  const who = role === 'look' ? /You are (.+?), a specialist/.exec(input.about!)![1]! : /You are (.+?) in a team/.exec(text)?.[1] ?? (role === 'none' || role === 'lead' ? 'Lead' : 'again');
  heard.push({ who, agentId: id, text, input });
  if (input.session !== null && lost.has(input.session)) {
    events.session(null);
    throw new ProblemError('agent-failed', 'It no longer has the memory of this chat.', 'Choose Continue.');
  }
  if (id in full && who !== 'Lead') throw atLimit(id, '', full[id] || undefined);
  events.session(`${id} ${++count}`);
  if (role === 'look') return void (await input.tools![0]!.call({ answer: `Answer ${count} of ${who}.` } as never));
  if (role === 'worker') {
    write(`${who}.txt`, `${count}\n`, folder);
    return void input.team!.handIn(`Summary ${count} of ${who}.`);
  }
  if (role === 'reviewer') return void input.team!.review([]);
  const change = /WRITE (\S+)/.exec(text)?.[1];
  if (change) write(change, `${count}\n`, folder);
  const names = /ASK (.*)/.exec(text)?.[1]?.split(' ') ?? [];
  const ask = input.tools!.find(({ name }) => name === LOOK_TOOL);
  await Promise.all(names.map((specialist) => ask!.call({ specialist, question: `Clear, ${specialist}?`, why: 'x' } as never)));
  const plan = /PLAN (\{.*\})/s.exec(text)?.[1];
  if (plan) events.text('answer', await input.team!.propose(JSON.parse(plan) as Plan));
  else events.text('answer', 'Fine.');
}, () => kind.describe()), { onlyLooks: true }));

beforeEach(async () => {
  [heard, lost, full, count] = [[], new Set(), {}, 0];
  stop();
  await start(0, agents, undefined, (store) => Object.assign(copiesOf(store), { isBusy: () => false }));
});

async function begin(text: string) {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  return beginIn(text);
}

const of = (who: string) => heard.filter((one) => one.who === who);
const looks = (client: TestClient, id: string) => client.chat(id).items.filter((item): item is LookItem => item.kind === 'look');
const cards = (client: TestClient, id: string) => client.chat(id).items.filter((item): item is TeamItem => item.kind === 'team');
const plan = (...workers: string[]) => `PLAN ${JSON.stringify({ reason: 'x', userWords: null, tasks: workers.map((worker) => ({ title: `Task of ${worker}`, text: 'Do it.', worker, after: [] })) })}`;
const taskOf = (client: TestClient, id: string, who: string): Task => client.chat(id).team!.tasks.findLast(({ title }) => title === `Task of ${who}`)!;

async function agree(client: TestClient, id: string, nth: number) {
  await eventually(() => expect(cards(client, id)).toHaveLength(nth));
  const card = cards(client, id).at(-1)!;
  await client.ask('answerTeam', { ...naming(card), text: null, answer: { workers: card.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: card.mode, withReview: false } });
  return card;
}
const isDone = (client: TestClient, id: string) => eventually(() => expect([client.chat(id).chat.team?.state, client.chat(id).chat.team?.problem, client.chat(id).turns.at(-1)!.state]).toEqual(['done', null, 'done']));

test('it remembers in the next look, and hears which files changed', async () => {
  const { client, chatId, say } = await begin('WRITE one.txt ASK Designer');
  await say('WRITE two.txt ASK Designer Designer');
  const [first, ...again] = of('Designer');
  expect(first!.input).toMatchObject({ session: null, isRewound: false });
  expect(first!.text).not.toContain('worked in this chat before');
  expect(again).toHaveLength(2);
  // Each goes on beside the same memory, so the two do not disturb each other.
  for (const { text, input } of again) {
    expect(input).toMatchObject({ session: 'fake 2', isRewound: true, isLook: true });
    expect(text).toContain('You worked in this chat before, and remember it.');
    expect(text).toMatch(/These files changed since you began then, also by yourself: .*two\.txt/);
    expect(text).toContain('The lead asks: Clear, Designer?');
  }
  expect(looks(client, chatId).map(({ state, before }) => [state, before])).toEqual([['done', null], ['done', 'remembers'], ['done', 'remembers']]);
  await say('ASK Designer');
  expect(of('Designer').at(-1)!.input.session).toMatch(/^fake [45]$/); // The last one, with all of it.
});

test('when the memory is lost it starts fresh in the same turn, with its last summary', async () => {
  const { client, chatId, say } = await begin('ASK Designer');
  lost.add('fake 2');
  await say('ASK Designer');
  const [, tried, fresh] = of('Designer');
  expect(tried!.input.session).toBe('fake 2');
  expect(fresh!.input).toMatchObject({ session: null, isRewound: false });
  expect(fresh!.text).toContain('you do not remember it any more. This is the last that you said then:\n\nAnswer 2 of Designer.');
  expect(fresh!.text).not.toContain('and remember it');
  expect(fresh!.text).toContain('The lead asks: Clear, Designer?');
  expect(looks(client, chatId).at(-1)).toMatchObject({ state: 'done', before: 'fresh', problem: null });
});

test('with another agent it starts fresh, and what was rewound it never did', async () => {
  const { client, chatId, say } = await begin('ASK Designer');
  const { name, line, text, mayChange, model, projectId } = client.state.specialists.find(({ id }) => id === 'designer')!;
  await client.ask('saveSpecialist', { id: 'designer', specialist: { name, line, text, mayChange, model, projectId, agent: 'codex', effortId: null } });
  await say('ASK Designer');
  expect(looks(client, chatId).at(-1)).toMatchObject({ agentId: 'codex', before: 'fresh' });
  expect(of('Designer').at(-1)!.input.session).toBeNull();
  await client.ask('rewind', { chatId, turnId: client.chat(chatId).turns[0]!.id });
  await say('ASK Designer');
  expect(looks(client, chatId)).toMatchObject([{ state: 'done', before: null }]);
  expect(of('Designer').at(-1)!.text).not.toContain('before');
});

test('who built remembers it after Accept, for a look and to build again', async () => {
  const { client, chatId, say } = await begin('Hello');
  await client.ask('sendMessage', { chatId, text: plan('Frontend', 'Backend') });
  expect((await agree(client, chatId, 1)).workers.map(({ before }) => before)).toEqual([undefined, undefined, undefined]);
  await isDone(client, chatId);
  await accept({ client, chatId, say });
  const built = of('Frontend')[0]!;
  await say('WRITE later.txt ASK Frontend');
  expect(looks(client, chatId).at(-1)).toMatchObject({ state: 'done', before: 'remembers' });
  expect(of('Frontend')[1]!.text).toMatch(/also by yourself: .*later\.txt/);

  lost.add(`fake ${/Summary (\d+) of Backend/.exec(client.chat(chatId).team!.tasks.find(({ title }) => title.includes('Backend'))?.summary ?? '')?.[1]}`);
  await client.ask('sendMessage', { chatId, text: plan('Frontend', 'Backend') });
  expect((await agree(client, chatId, 2)).workers.map(({ name, before }) => [name, before])).toEqual([['Frontend', 'remembers'], ['Backend', 'remembers'], ['Reviewer', undefined]]);
  await isDone(client, chatId);
  const again = of('Frontend').at(-1)!;
  expect(again.input.session).toMatch(/^fake \d+$/);
  expect(again.input.repositories[0].folder).not.toBe(built.input.repositories[0].folder);
  expect(again.input.isLook).toBeFalsy();
  expect(again.text).toContain('You worked in this chat before, and remember it.');
  expect(again.text).toContain('Your task: Task of Frontend');
  const backend = of('Backend').at(-1)!;
  expect(backend.input.session).toBeNull();
  expect(backend.text).toMatch(/This is the last that you said then:\s+“Task of Backend”: Summary \d+ of Backend\./);
  expect(cards(client, chatId).at(-1)!.workers.map(({ name, before }) => [name, before])).toEqual([['Frontend', 'remembers'], ['Backend', 'fresh']]);
});

const statusOf = (client: TestClient, id: string, who: string) => taskStatus(client.chat(id), taskOf(client, id, who)).text;
async function teamAtLimit(until: number, mode: 'ask' | 'auto' = 'ask', agentId = 'codex') {
  const { client, chatId } = await begin('Hello');
  await client.ask('sendMessage', { chatId, text: plan('Frontend', 'Backend') });
  await eventually(() => expect(cards(client, chatId)).toHaveLength(1));
  const card = cards(client, chatId)[0]!;
  full = { [agentId]: until };
  const model = client.state.agents.find(({ id }) => id === agentId)!.models[0]!;
  await client.ask('answerTeam', { ...naming(card), text: null, answer: { mode, withReview: false, workers: card.workers.map(({ name, ...one }) => (name === 'Frontend' ? { name, agentId, modelId: model.id, effortId: null } : { name, agentId: one.agentId, modelId: one.modelId, effortId: one.effortId })) } });
  await eventually(() => expect(taskOf(client, chatId, 'Frontend').waitsForAgent).toBeTruthy());
  return { client, chatId };
}
const other = { agentId: 'fake', modelId: 'fake-large', effortId: 'low' };

test('at its limit a worker waits and the others go on, until the end of it', async () => {
  const look = TIMES.look;
  TIMES.look = 100;
  stop();
  let stored!: Store;
  await start(0, agents, undefined, (store) => Object.assign(copiesOf((stored = store)), { isBusy: () => false }));
  try {
    const until = Date.now() + 3_600_000;
    const { client, chatId } = await teamAtLimit(until);
    // What it really had: the user gave it the one model of Fake Codex, which is for hard work.
    expect(taskOf(client, chatId, 'Frontend').waitsForAgent).toEqual({ agentId: 'codex', agentName: 'Fake Codex', until, instead: { agentId: 'fake', agentName: 'Fake agent', modelId: 'fake-large', effortId: 'medium' } });
    expect(statusOf(client, chatId, 'Frontend')).toMatch(/^Waits until \d\d:\d\d, Fake Codex is at its limit$/);
    await eventually(() => expect(taskOf(client, chatId, 'Backend').takenInAt).not.toBeNull());
    expect(client.chat(chatId).chat.team).toMatchObject({ state: 'working', problem: null });
    await eventually(() => expect(chatStatus(client.chat(chatId)).text).toMatch(/^Waits until \d\d:\d\d, Fake Codex is at its limit$/));
    expect(of('Lead').filter(({ text }) => text.includes('limit'))).toEqual([]); // It costs no turn of the lead.
    const frontend = () => heard.filter(({ agentId }) => agentId === 'codex');
    expect(frontend()).toHaveLength(1);
    full = {};
    const task = taskOf(client, chatId, 'Frontend');
    stored.putTask({ ...task, waitsForAgent: { ...task.waitsForAgent!, until: Date.now() } }); // The hour is over.
    await isDone(client, chatId);
    expect(frontend()).toHaveLength(2);
    expect(taskOf(client, chatId, 'Frontend').waitsForAgent).toBeNull();
  } finally {
    TIMES.look = look;
  }
});

test('a worker that moves to an agent without its way of asking asks more, and the lead hears why', async () => {
  const { client, chatId } = await teamAtLimit(Date.now() + 3_600_000, 'auto', 'antigravity');
  const task = taskOf(client, chatId, 'Frontend');
  await client.ask('letOtherDo', { chatId, taskId: task.id, agentId: 'fake', modelId: 'fake-small', effortId: null });
  await isDone(client, chatId);
  expect(client.chat(chatId).team!.workers.find((one) => one.chat.id === task.workerId)!.chat).toMatchObject({ agentId: 'fake', modeId: 'edits' });
  await client.ask('loadMessages', { chatId });
  await eventually(() => expect(client.chat(chatId).team!.messages?.map(({ text }) => text)).toContainEqual(expect.stringContaining('It works in Accept edits: Fake Small cannot judge by itself what is safe.')));
});

test('the user lets another agent do it, in the same copy and not with more rights', async () => {
  const { client, chatId } = await teamAtLimit(Date.now() + 3_600_000);
  const task = taskOf(client, chatId, 'Frontend');
  const choose = (choice: typeof other) => client.ask('letOtherDo', { chatId, taskId: task.id, ...choice });
  await expect(choose({ ...other, agentId: 'codex' })).rejects.toThrow('another agent');
  await expect(choose({ ...other, modelId: 'gone' })).rejects.toThrow('does not have this model');
  await expect(client.ask('letOtherDo', { chatId, taskId: taskOf(client, chatId, 'Backend').id, ...other })).rejects.toThrow('does not wait');
  const before = client.chat(chatId).team!.workers.find(({ chat }) => chat.id === task.workerId)!.chat;
  await choose(other);
  await isDone(client, chatId);
  await expect(choose(other)).rejects.toThrow('does not wait');
  const { chat } = client.chat(chatId).team!.workers.find((one) => one.chat.id === task.workerId)!;
  expect(before).toMatchObject({ agentId: 'codex', modeId: 'read-only' });
  expect(chat).toMatchObject({ agentId: 'fake', modelId: 'fake-large', effortId: 'low', modeId: 'ask', title: 'Frontend' });
  expect(chat.repositories).toEqual(before.repositories);
  const turn = heard.findLast(({ who, agentId, text }) => who !== 'Lead' && agentId === 'fake' && text.includes('Your task: Task of Frontend'))!;
  expect(turn.input).toMatchObject({ session: null, modeId: 'ask' });
  expect(turn.input.team!.role).toBe('worker');
  expect(turn.input.about).toContain('# How you work');
});

test('an agent that does not say when: the team stops with why, and Continue tries it again', async () => {
  const { client, chatId } = await teamAtLimit(0);
  await eventually(() => expect(client.chat(chatId).chat.team).toMatchObject({ state: 'stopped', problem: { code: 'agent-at-limit' } }));
  expect(taskOf(client, chatId, 'Frontend').waitsForAgent!.until).toBeNull();
  full = {};
  await client.ask('continueChat', { chatId });
  await isDone(client, chatId);
});

test('a limit that is not over when the agent said: it tries again a few times, and then the team stops', async () => {
  const { look, limits } = TIMES;
  Object.assign(TIMES, { look: 50, limits: [100, 200] });
  stop();
  let stored!: Store;
  await start(0, agents, undefined, (store) => Object.assign(copiesOf((stored = store)), { isBusy: () => false }));
  try {
    const { client, chatId } = await teamAtLimit(Date.now() + 3_600_000);
    await eventually(() => expect(taskOf(client, chatId, 'Backend').takenInAt).not.toBeNull());
    full = { codex: 0 }; // From here it says no time that is still to come.
    const task = taskOf(client, chatId, 'Frontend');
    stored.putTask({ ...task, waitsForAgent: { ...task.waitsForAgent!, until: Date.now() } });
    const tries = () => heard.filter(({ agentId }) => agentId === 'codex').length;
    await eventually(() => expect(client.chat(chatId).chat.team).toMatchObject({ state: 'stopped', problem: { code: 'agent-at-limit' } }));
    expect(tries()).toBe(4); // The first, at the end that it gave, and twice after a wait.
    expect(taskOf(client, chatId, 'Frontend').waitsForAgent!.until).toBeNull();
    full = {};
    await client.ask('continueChat', { chatId });
    await isDone(client, chatId);
  } finally {
    Object.assign(TIMES, { look, limits });
  }
});

test('in a team that the user stopped another agent starts nobody', async () => {
  const { client, chatId } = await teamAtLimit(Date.now() + 3_600_000);
  await eventually(() => expect(taskOf(client, chatId, 'Backend').takenInAt).not.toBeNull());
  await client.ask('stopTurn', { chatId });
  await eventually(() => expect(client.chat(chatId).chat.team!.state).toBe('stopped'));
  const before = heard.length;
  await expect(client.ask('letOtherDo', { chatId, taskId: taskOf(client, chatId, 'Frontend').id, ...other })).rejects.toThrow('The team is stopped.');
  expect(client.chat(chatId).chat.team!.state).toBe('stopped');
  expect(heard).toHaveLength(before);
});

test('and there another agent can do it too, which lets the team go on', async () => {
  const { client, chatId } = await teamAtLimit(0);
  await eventually(() => expect(client.chat(chatId).chat.team!.state).toBe('stopped'));
  expect(statusOf(client, chatId, 'Frontend')).toBe('Waits, Fake Codex is at its limit');
  await client.ask('letOtherDo', { chatId, taskId: taskOf(client, chatId, 'Frontend').id, ...other });
  await isDone(client, chatId);
});

test('after a restart it waits for Continue, and then goes on', async () => {
  const { client, chatId } = await teamAtLimit(Date.now() + 3_600_000);
  await eventually(() => expect(taskOf(client, chatId, 'Backend').takenInAt).not.toBeNull());
  stop();
  await start(0, agents, undefined, (store) => Object.assign(copiesOf(store), { isBusy: () => false }));
  const next = await online();
  await next.ask('loadChat', { chatId });
  await eventually(() => expect(next.chat(chatId).chat.team!.state).toBe('stopped'));
  expect(statusOf(next, chatId, 'Frontend')).not.toContain('Waits');
  full = {};
  await next.ask('continueChat', { chatId });
  await isDone(next, chatId);
});
