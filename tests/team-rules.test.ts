import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import type { Plan, TeamCalls, TurnEvents, TurnInput } from '../src/engine/agents/agent.ts';
import { withoutMarks } from '../src/engine/agents/fake-team.ts';
import { ScriptedCopies } from '../src/engine/scripted-copies.ts';
import { TIMES } from '../src/engine/teams.ts';
import type { AgentMessage, TeamItem } from '../src/protocol/index.ts';
import { agentThat, eventually, hire, naming, online, start, startChat, stop, TestClient } from './engine-client.ts';

// What keeps a team from talking without end, from hanging, and from doing a plan that turned out wrong.

interface Hands extends Pick<TurnInput, 'signal'> {
  name: string;
  text: string;
  team: TeamCalls;
  events: TurnEvents;
}
/** What each agent does in a turn, by its name. "Lead" is not asked for its last word. */
let plays: Record<string, (hands: Hands) => unknown> = {};
/** What each agent was told, turn by turn. */
let heard: Record<string, string[]> = {};
const names = ['One', 'Two', 'Three', 'Four'];
/** What an agent without a team was given. */
let alone: string[] = [];
/** The answer to its plan never arrives. */
let hangsAfterPlan = false;

const agent = agentThat(async ({ prompt, team, signal, repositories: [{ folder }] }, events) => {
  events.session('talk');
  const text = withoutMarks(prompt ?? '');
  if (team!.role === 'none') {
    alone.push(text);
    if (text.startsWith('{')) {
      const answer = await team!.propose(JSON.parse(text) as Plan);
      if (hangsAfterPlan) {
        // A helper agent and the end of something that ran say nothing about the answer.
        events.step('helps', { action: 'read', title: 'Read a file', detail: null, output: null, state: 'working', helper: 'Looks around' });
        events.step('ran', { action: 'command', title: 'ls', detail: 'ls', output: null, state: 'done' });
        return new Promise(() => {});
      }
      events.text('answer', answer);
    } else events.text('answer', 'Fine.');
    return;
  }
  const name = team!.role === 'lead' ? 'Lead' : team!.role === 'reviewer' ? 'Reviewer' : names.find((one) => text.includes(`You are ${one} `)) ?? known.get(folder)!;
  known.set(folder, name);
  (heard[name] ??= []).push(text);
  if (text.includes('The team is done')) return events.text('answer', 'It is together.');
  events.text('answer', 'I look.');
  await plays[name]?.({ name, text, team: team!, events, signal });
});
/** By folder, for who goes on without a prompt. */
const known = new Map<string, string>();

const allIsWell = ({ team }: Hands) => void team.review([]);

const TIMES_BEFORE = { ...TIMES };
beforeEach(async () => {
  [plays, heard, alone, hangsAfterPlan] = [{ Reviewer: allIsWell }, {}, [], false];
  stop();
  Object.assign(TIMES, { silence: 600, command: 700, look: 50 });
  await start(0, agent, undefined, () => new ScriptedCopies(0));
});
afterEach(() => void Object.assign(TIMES, TIMES_BEFORE));

const planOf = (work: Record<string, string[]>): string =>
  JSON.stringify({ reason: 'A team.', userWords: 'A team', tasks: Object.entries(work).flatMap(([worker, titles]) => titles.map((title) => ({ title, text: `Do ${title}.`, worker, after: [] }))) } satisfies Plan);

const cards = (client: TestClient, id: string) => client.chat(id).items.filter((item): item is TeamItem => item.kind === 'team');
async function yes(client: TestClient, card: TeamItem, withReview = false) {
  await client.ask('answerTeam', { ...naming(card), answer: { workers: card.workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode: card.mode, withReview }, text: null });
}
async function begin(work: Record<string, string[]>, withReview = false) {
  const client = await online();
  await hire(client, names);
  const id = await startChat(client, planOf(work));
  await eventually(() => expect(cards(client, id)).toHaveLength(1));
  await yes(client, cards(client, id)[0]!, withReview);
  const team = () => client.chat(id).chat.team!;
  return { client, id, team, tasks: () => client.chat(id).team!.tasks, is: (state: string) => eventually(() => expect([team().state, state === 'done' && team().problem]).toEqual([state, state === 'done' && null])) };
}
async function messagesOf(client: TestClient, chatId: string): Promise<AgentMessage[]> {
  await client.ask('loadMessages', { chatId });
  await eventually(() => expect(client.chat(chatId).team!.messages).not.toBeNull());
  return client.chat(chatId).team!.messages!;
}
const handIn = ({ team }: Hands) => team.handIn('It is done.');
const ask = (to: string, needsAnswer = true) => ({ team }: Hands) => void team.message({ to: [to], text: 'And you?', needsAnswer });

test('two workers that only answer each other are stopped by the lead', async () => {
  let isDecided = false;
  plays = { Reviewer: allIsWell,
    One: (hands) => (isDecided ? handIn(hands) : ask('Two')(hands)),
    Two: (hands) => (isDecided ? handIn(hands) : ask('One')(hands)),
    Lead: ({ team, text }) => {
      expect(text).toContain('wrote each other many times, and nothing changed');
      isDecided = true;
      team.message({ to: ['One', 'Two'], text: 'Take the first one.', needsAnswer: false });
    },
  };
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  await is('done');
  // Only to decide. Neither worker is told that it did not hand in: it waits for the other.
  expect(heard.Lead).toHaveLength(1);
  expect(heard.Lead![0]).toContain('wrote each other many times, and nothing changed');
  expect((await messagesOf(client, id)).filter(({ text }) => /not hand in|without handing in/.test(text))).toEqual([]);
  expect((await messagesOf(client, id)).filter(({ text }) => text === 'And you?').length).toBeLessThan(9);
});

test('when the word of the lead does not help either, the team stops and says why', async () => {
  plays = { Reviewer: allIsWell, One: ask('Two'), Two: ask('One'), Lead: ({ team }) => void team.message({ to: ['One', 'Two'], text: 'Go on.', needsAnswer: false }) };
  const { client, id, team, is } = await begin({ One: ['A'], Two: ['B'] });
  await is('stopped');
  expect(team().problem).toMatchObject({ message: expect.stringContaining('The team goes round in circles') as unknown });
  const count = client.chat(id).turns.length;
  expect(count).toBeLessThan(7);
  // Nobody goes on by itself after that, and Continue gives it another chance.
  plays = { Reviewer: allIsWell, One: handIn, Two: handIn, Lead: plays.Lead! };
  await client.ask('continueChat', { chatId: id });
  await is('done');
});

test('a worker that keeps asking and does nothing stops the team, however often the lead answers', async () => {
  plays = { Reviewer: allIsWell, One: ({ team }) => void team.askLead('Which way?'), Two: handIn, Lead: ({ team }) => void team.message({ to: ['One'], text: 'The left one.', needsAnswer: true }) };
  const { team, is } = await begin({ One: ['A'], Two: ['B'] });
  await is('stopped');
  expect(team().problem!.message).toContain('It is stuck at “A”.');
  expect(heard.Lead!.length).toBeLessThan(7);
});

test('an answer wakes who waited for it, also when nobody asked for one back', async () => {
  let hasAsked = false;
  plays = { Reviewer: allIsWell,
    One: (hands) => {
      if (hasAsked) return handIn(hands);
      hasAsked = true;
      ask('Two')(hands);
    },
    Two: (hands) => {
      if (hands.text.includes('And you?')) hands.team.message({ to: ['One'], text: 'It is called linkTo.', needsAnswer: false });
      handIn(hands);
    },
  };
  const { client, id, is } = await begin({ One: ['A'], Two: ['B', 'C'] });
  await is('done');
  expect(heard.One).toHaveLength(2);
  expect(heard.One![1]).toContain('It is called linkTo.');
  // It waited, so nobody told it to hand in.
  expect((await messagesOf(client, id)).some(({ text }) => text.startsWith('You did not hand in'))).toBe(false);
});

test('who gets no answer hears that, and goes on', async () => {
  plays = { Reviewer: allIsWell, One: (hands) => (hands.text.includes('without an answer to you') ? handIn(hands) : ask('Two')(hands)), Two: handIn };
  const { is } = await begin({ One: ['A'], Two: ['B', 'C'] });
  await is('done');
  expect(heard.One).toHaveLength(2);
});

const hang = ({ signal }: Hands) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }));

test('an agent that is silent is ended and goes on once, and then the lead decides', async () => {
  let isDecided = false;
  plays = { Reviewer: allIsWell,
    One: (hands) => (isDecided ? handIn(hands) : hang(hands)),
    Two: handIn,
    Lead: ({ text, team }) => {
      expect(text).toContain('One gave no sign of life, twice');
      isDecided = true;
      team.message({ to: ['One'], text: 'Try again.', needsAnswer: false });
    },
  };
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  await is('done');
  expect(client.chat(id).team!.workers.find(({ chat }) => chat.title === 'One')!.chat.lead!.turns!.all).toBe(3);
});

test('who is at something, thinks or waits for the user is not silent', async () => {
  plays = { Reviewer: allIsWell,
    One: async (hands) => {
      for (let count = 0; count < 12; count++) {
        await new Promise((done) => setTimeout(done, 100));
        hands.events.alive();
      }
      hands.events.step('test', { action: 'other', title: 'Ask a server', detail: null, output: null, state: 'working' });
      await new Promise((done) => setTimeout(done, 1200));
      hands.events.step('test', { action: 'other', title: 'Ask a server', detail: null, output: null, state: 'done' });
      handIn(hands);
    },
    Two: async (hands) => {
      await hands.events.approve({ title: 'Run a command', detail: 'npm install', reason: null });
      handIn(hands);
    },
  };
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  const two = () => client.chat(id).team!.workers.find(({ chat }) => chat.title === 'Two')!;
  await eventually(() => expect(client.chat(id).team!.tasks.find(({ title }) => title === 'A')!.takenInAt).not.toBeNull());
  const approval = two().items.find(({ kind }) => kind === 'approval')!;
  await client.ask('answerApproval', { ...naming(approval), allowed: true });
  await is('done');
  expect([heard.One!.length, heard.Two!.length]).toEqual([1, 1]);
});

test('a command that runs very long is told to the lead once, and not stopped', async () => {
  plays = { Reviewer: allIsWell,
    One: async (hands) => {
      hands.events.step('test', { action: 'command', title: 'Run the tests', detail: 'npm test', output: null, state: 'working' });
      await eventually(() => expect(heard.Lead).toHaveLength(2));
      await new Promise((done) => setTimeout(done, 300));
      hands.events.step('test', { action: 'command', title: 'Run the tests', detail: 'npm test', output: '', state: 'done' });
      handIn(hands);
    },
    Two: handIn,
  };
  heard.Lead = [];
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  heard.Lead = ['the first'];
  await is('done');
  expect((await messagesOf(client, id)).filter(({ text }) => text.includes('runs this command for')).map(({ text }) => text)).toEqual([expect.stringContaining('npm test')]);
  expect(heard.One).toHaveLength(1);
});

test('the lead changes the plan: a task goes, one comes, and another worker gets one', async () => {
  let isChanged = false;
  const refused: string[] = [];
  plays = { Reviewer: allIsWell,
    One: (hands) => {
      if (hands.text.includes('Do A.')) return hands.team.askLead('A makes no sense. What now?');
      handIn(hands);
    },
    Two: async (hands) => {
      await eventually(() => expect(isChanged).toBe(true));
      handIn(hands);
    },
    Lead: ({ team }) => {
      const refuse = (change: Partial<Parameters<TeamCalls['changeTasks']>[0]>) => {
        try {
          team.changeTasks({ add: [], drop: [], give: [], ...change });
        } catch (error) {
          refused.push((error as Error).message);
        }
      };
      const add = { title: 'D', text: 'Do D.', worker: 'One', after: ['B'] };
      refuse({});
      refuse({ drop: ['X'] });
      refuse({ drop: ['A', 'A2', 'B', 'C'] });
      refuse({ give: [{ task: 'B', worker: 'One' }] });
      refuse({ give: [{ task: 'C', worker: 'Three' }] });
      refuse({ add: [{ ...add, worker: 'Reviewer' }] });
      refuse({ add: [{ ...add, after: ['A'] }], drop: ['A'] });
      refuse({ add: [{ ...add, title: 'C' }] });
      refuse({ add: [{ ...add, after: ['E'] }, { ...add, title: 'E', after: ['D'] }] });
      refuse({ add: Array.from({ length: 13 }, (_, index) => ({ ...add, title: `D${index}` })) });
      expect(team.changeTasks({ add: [add], drop: ['A'], give: [{ task: 'C', worker: 'One' }] })).toContain('are changed');
      isChanged = true;
    },
  };
  const { client, id, tasks, is } = await begin({ One: ['A', 'A2'], Two: ['B', 'C'] }, true);
  await is('done');
  expect(refused.map((text) => text.slice(0, 30))).toHaveLength(10);
  const nameOf = (workerId: string) => client.chat(id).team!.workers.find(({ chat }) => chat.id === workerId)!.chat.title;
  const now = tasks().filter(({ droppedAt }) => droppedAt === null);
  expect(now.map(({ title, workerId, takenInAt, reviewedAt }) => [title, nameOf(workerId), takenInAt !== null, reviewedAt !== null])).toEqual(expect.arrayContaining([
    ['A2', 'One', true, true], ['B', 'Two', true, true], ['C', 'One', true, true], ['D', 'One', true, true],
  ]));
  expect(now.some(({ title }) => title === 'A')).toBe(false);
  // It hears why with its next task.
  expect(heard.One!.some((text) => text.includes('The lead dropped “A”'))).toBe(true);
});

test.each<[string, string[], string[], RegExp[], string[]]>([
  ['the dropped task', ['a.txt'], ['a.txt'], [/^.*could not take it out of a\.txt\./s], ['Others changed']],
  ['others', ['b.txt'], [], [/Others changed the same lines meanwhile.*again: b\.txt\./s], ['dropped task']],
  ['both', ['a.txt', 'b.txt'], ['a.txt'], [/could not take it out of a\.txt\./, /Others changed the same lines meanwhile.*again: b\.txt\./s], []],
])('at a hand-in the worker hears where a clash comes from: %s', async (_, clashes, ofDropped, says, saysNot) => {
  const bringUp = vi.spyOn(ScriptedCopies.prototype, 'bringUp').mockResolvedValueOnce({ clashes, ofDropped, changes: [] });
  try {
    plays = { ...plays, One: handIn };
    const { is } = await begin({ One: ['A'] });
    await is('done');
    expect(heard.One).toHaveLength(2);
    for (const one of says) expect(heard.One![1]).toMatch(one);
    for (const one of saysNot) expect(heard.One![1]).not.toContain(one);
  } finally {
    bringUp.mockRestore();
  }
});

test('a task that is dropped while its worker is at it ends that turn, and the worker goes on with the next', async () => {
  plays = { Reviewer: allIsWell,
    One: (hands) => (hands.text.includes('Do A.') ? hang(hands) : handIn(hands)),
    Two: (hands) => (hands.text.includes('Do B.') ? hands.team.askLead('Is A still wanted?') : handIn(hands)),
    Lead: ({ team }) => {
      team.changeTasks({ add: [], drop: ['A'], give: [] });
      team.message({ to: ['Two'], text: 'No.', needsAnswer: false });
    },
  };
  Object.assign(TIMES, { silence: 60_000 });
  const { is, tasks } = await begin({ One: ['A', 'C'], Two: ['B'] });
  await is('done');
  expect(tasks().filter(({ droppedAt }) => droppedAt === null).map(({ title }) => title).sort()).toEqual(['B', 'C']);
  expect(heard.One).toHaveLength(2);
});

test('the lead can ask for one more worker, and the user decides', async () => {
  let answer = '';
  plays = { Reviewer: allIsWell,
    One: (hands) => (answer ? handIn(hands) : hands.team.askLead('Who writes the texts?')),
    Two: handIn,
    Three: handIn,
    Lead: async ({ team }) => {
      const propose = async (...workers: string[]) => team.propose({ reason: 'x', tasks: workers.map((worker, index) => ({ title: `New ${index}`, text: 'x', worker, after: [] })) });
      await expect(propose('Two')).rejects.toThrow('team_change_tasks');
      await expect(propose()).rejects.toThrow('team_change_tasks');
      await expect(propose('Five')).rejects.toThrow('There is no specialist “Five”. There are: ');
      await expect(propose('Three', 'Four', 'Two 2')).rejects.toThrow('That are 5 who build, and 4 is the most.');
      answer = await team.propose({ reason: 'For the texts.', tasks: [{ title: 'C', text: 'Do C.', worker: 'Three', after: ['B'] }] });
      team.message({ to: ['One'], text: 'Three does.', needsAnswer: false });
    },
  };
  const { client, id, is, tasks } = await begin({ One: ['A'], Two: ['B'] }, true);
  await eventually(() => expect([cards(client, id).length, client.chat(id).turns.at(-1)!.problem]).toEqual([2, null]));
  const card = cards(client, id)[1]!;
  expect(card).toMatchObject({ isMore: true, workers: [{ name: 'Three', isReviewer: false }] });
  await yes(client, card);
  await is('done');
  expect(answer).toContain('The user agreed');
  expect(client.chat(id).team!.workers.map(({ chat }) => chat.title).sort()).toEqual(['One', 'Reviewer', 'Three', 'Two']);
  expect(tasks().every(({ takenInAt }) => takenInAt !== null)).toBe(true);
  // The review waited for the new one too.
  expect(tasks().find(({ isReview }) => isReview)!.after).toHaveLength(3);
});

test('a step that is no command and never ends is told to the lead too', async () => {
  plays = { Reviewer: allIsWell,
    One: async (hands) => {
      const step = { action: 'other' as const, title: 'Ask a server', detail: null, output: null };
      hands.events.step('test', { ...step, state: 'working' });
      await eventually(() => expect(heard.Lead).toHaveLength(1));
      hands.events.step('test', { ...step, state: 'done' });
      handIn(hands);
    },
    Two: handIn,
  };
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  await is('done');
  expect((await messagesOf(client, id)).filter(({ text }) => text.includes('is at this step for')).map(({ text }) => text)).toEqual([expect.stringContaining('Ask a server')]);
  expect(heard.One).toHaveLength(1);
});

test('a team in which every worker asks a lot before its long task is done is no circle', async () => {
  // Each turn of a worker changes a file, so it did something with the last answer.
  const finish = Reflect.get(ScriptedCopies.prototype, 'finish');
  const spy = vi.spyOn(ScriptedCopies.prototype, 'finish').mockImplementation(async function (this: ScriptedCopies, chat, turn, by = 'turn') {
    return { ...(await finish.call(this, chat, turn, by)), ...(chat.lead && by === 'turn' && { isNew: true }) };
  });
  onTestFinished(() => spy.mockRestore());
  const asked = new Map<string, number>();
  const asks = ({ name, team }: Hands) => {
    const count = (asked.get(name) ?? 0) + 1;
    asked.set(name, count);
    if (count > 3) return void team.handIn('It is done.');
    team.askLead(`Question ${count} of ${name}?`);
  };
  plays = { Reviewer: allIsWell, One: asks, Two: asks, Three: asks, Four: asks,
    Lead: ({ text, team }) => {
      for (const name of names) if (text.includes(`of ${name}?`)) team.message({ to: [name], text: 'The left one.', needsAnswer: true });
    },
  };
  const { is } = await begin({ One: ['A'], Two: ['B'], Three: ['C'], Four: ['D'] });
  await is('done');
  expect([...asked.values()]).toEqual([4, 4, 4, 4]);
});

test('a lead of a stopped team hears that only the user lets it go on', async () => {
  const said: string[] = [];
  plays = { Reviewer: allIsWell, One: hang, Two: hang,
    Lead: ({ text, team }) => {
      said.push(text, team.changeTasks({ add: [{ title: 'C', text: 'Do C.', worker: 'One', after: [] }], drop: [], give: [] }), team.message({ to: ['One'], text: 'Do C too.', needsAnswer: false }));
    },
  };
  Object.assign(TIMES, { silence: 60_000 });
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  await eventually(() => expect([heard.One?.length, heard.Two?.length]).toEqual([1, 1]));
  await client.ask('stopTurn', { chatId: id });
  await is('stopped');
  await eventually(async () => expect(await client.request('sendMessage', { chatId: id, text: 'Add C.' })).toMatchObject({ ok: true }));
  await eventually(() => expect(said).toHaveLength(3));
  for (const text of said) expect(text).toContain('only goes on when the user chooses Continue');
  expect(said.join()).not.toContain('when your turn ends');
});

test('a no to one more worker leaves the team as it is', async () => {
  let answer = '';
  plays = { Reviewer: allIsWell,
    One: (hands) => (answer ? handIn(hands) : hands.team.askLead('Who writes the texts?')),
    Two: handIn,
    Lead: async ({ team }) => {
      answer = await team.propose({ reason: 'For the texts.', tasks: [{ title: 'C', text: 'Do C.', worker: 'Three', after: [] }] });
      team.message({ to: ['One'], text: 'You do.', needsAnswer: false });
    },
  };
  const { client, id, is } = await begin({ One: ['A'], Two: ['B'] });
  await eventually(() => expect(cards(client, id)).toHaveLength(2));
  await client.ask('answerTeam', { ...naming(cards(client, id)[1]!), answer: null, text: 'Too many.' });
  await is('done');
  expect(answer).toBe('The user does not want more workers. The team goes on as it is now when your turn ends.\nThey say: Too many.');
  expect(client.chat(id).team!.workers.map(({ chat }) => chat.title)).not.toContain('Three');
});

/** One waits until it is let go, and Lead wants one more once it is asked. */
function wantsMore() {
  let letGo = () => {};
  const free = new Promise<void>((done) => (letGo = done));
  const answers: string[] = [];
  plays = {
    Reviewer: allIsWell,
    One: async (hands) => {
      await Promise.race([free, new Promise((done) => hands.signal.addEventListener('abort', done))]);
      if (!hands.signal.aborted) handIn(hands);
    },
    Two: handIn,
    Three: handIn,
    Lead: async ({ team, text }) => {
      if (!text.includes('One more')) return;
      answers.push(await team.propose({ reason: 'For the texts.', tasks: [{ title: 'C', text: 'Do C.', worker: 'Three', after: [] }] }));
    },
  };
  return { answers, letGo };
}
const isOver = (client: TestClient, id: string) => eventually(() => expect(client.chat(id).turns.at(-1)!.state).toBe('done'));

test('what the user writes while the card for more workers waits goes to the lead at once, and the lead can propose it again', async () => {
  const { answers, letGo } = wantsMore();
  const { client, id, team, is } = await begin({ One: ['A'], Two: ['B'] });
  await isOver(client, id);
  await client.ask('sendMessage', { chatId: id, text: 'One more, please' });
  await eventually(() => expect(cards(client, id)).toHaveLength(2));
  await client.ask('sendMessage', { chatId: id, text: 'What would Three do?', messageId: 'why' });
  await eventually(() => expect(answers).toHaveLength(1));
  expect(answers[0]).toContain('wrote this:\n\nWhat would Three do?\n\nAnswer that first.');
  expect(answers[0]).toContain('The team goes on as it is now when your turn ends.');
  expect(cards(client, id)[1]).toMatchObject({ state: 'expired', answer: null });
  expect(client.chat(id).chat.waiting).toEqual([]);
  expect(client.chat(id).items.filter((item) => item.kind === 'text' && item.from === 'user').at(-1)).toMatchObject({ text: 'What would Three do?', turnId: cards(client, id)[1]!.turnId });
  expect(team().state).toBe('working');
  await expect(yes(client, cards(client, id)[1]!)).rejects.toThrow('already answered');
  // The same message a second time, after a lost connection, does nothing.
  await client.ask('sendMessage', { chatId: id, text: 'What would Three do?', messageId: 'why' });
  await isOver(client, id);
  const count = client.chat(id).turns.length;
  await client.ask('sendMessage', { chatId: id, text: 'One more then' });
  await eventually(() => expect(cards(client, id)).toHaveLength(3));
  expect(client.chat(id).turns).toHaveLength(count + 1);
  await yes(client, cards(client, id)[2]!);
  letGo();
  await is('done');
  expect(client.chat(id).team!.workers.map(({ chat }) => chat.title)).toContain('Three');
});

test('what the user writes while the first plan waits goes to the agent at once', async () => {
  const client = await online();
  await hire(client, names);
  const id = await startChat(client, planOf({ One: ['A'], Two: ['B'] }));
  await eventually(() => expect(cards(client, id)).toHaveLength(1));
  await client.ask('sendMessage', { chatId: id, text: 'Why two?' });
  await isOver(client, id);
  expect(client.texts(id).at(-1)).toContain('wrote this:\n\nWhy two?\n\nAnswer that first. Nothing of the plan began, and its card is gone. Propose it again');
  expect([cards(client, id)[0]!.state, client.chat(id).chat.team, client.chat(id).turns.length]).toEqual(['expired', undefined, 1]);
});

test.each(['stopped by the user', 'stopped by the end of the engine'])('a yes to more workers lets a team go on that was %s', async (how) => {
  const { answers, letGo } = wantsMore();
  const { client: first, id } = await begin({ One: ['A'], Two: ['B'] });
  let client = first;
  await isOver(client, id);
  if (how.includes('engine')) {
    await client.ask('sendMessage', { chatId: id, text: 'One more, please' });
    await eventually(() => expect(cards(client, id)).toHaveLength(2));
    stop();
    await start(0, agent, undefined, () => new ScriptedCopies(0));
    client = await online(new TestClient());
    await eventually(() => expect(client.state.agents).toHaveLength(1));
    expect(cards(client, id)).not.toContainEqual(expect.objectContaining({ state: 'open' }));
  } else await client.ask('stopTurn', { chatId: id });
  await eventually(() => expect(client.chat(id).chat.team!.state).toBe('stopped'));
  await eventually(async () => await client.ask('sendMessage', { chatId: id, text: 'One more now' }));
  const open = () => cards(client, id).find(({ state }) => state === 'open');
  await eventually(() => expect(open()).toBeDefined());
  letGo();
  await yes(client, open()!);
  await eventually(() => expect(answers.at(-1)).toContain('The team was stopped, and goes on now.'));
  await eventually(() => expect(client.chat(id).chat.team).toMatchObject({ state: 'done', problem: null }));
  expect(client.chat(id).team!.tasks.every(({ takenInAt }) => takenInAt !== null)).toBe(true);
});

test('a chat with a team at work that is removed and brought back is stopped, and goes on with Continue at once', async () => {
  const { letGo } = wantsMore();
  const { One } = plays;
  // A real agent takes a moment to stop.
  plays.One = async (hands) => {
    await One!(hands);
    if (hands.signal.aborted) await new Promise((done) => setTimeout(done, 400));
  };
  const { client, id, team, is } = await begin({ One: ['A'], Two: ['B'] });
  await eventually(() => expect(client.chat(id).team!.workers.some(({ turns }) => turns.at(-1)?.state === 'working')).toBe(true));
  await client.ask('removeChat', { chatId: id });
  await client.ask('restoreChat', { chatId: id });
  await eventually(() => expect(client.state.chats.get(id)?.chat.team).toMatchObject({ state: 'stopped', problem: null }));
  expect(client.status(id)).toBe('Stopped');
  letGo();
  await client.ask('continueChat', { chatId: id });
  expect(team().state).toBe('working');
  await is('done');
});

test('what the user wrote in place of an answer to a plan is not lost when the engine stops before the agent goes on', async () => {
  hangsAfterPlan = true;
  const client = await online();
  await hire(client, names);
  const id = await startChat(client, planOf({ One: ['A'] }));
  await eventually(() => expect(cards(client, id)).toHaveLength(1));
  await client.ask('sendMessage', { chatId: id, text: 'Why only one?' });
  await eventually(() => expect(cards(client, id)[0]!.state).toBe('expired'));
  stop();
  await start(0, agent, undefined, () => new ScriptedCopies(0));
  const next = await online();
  await next.ask('loadChat', { chatId: id });
  await next.ask('sendMessage', { chatId: id, text: 'Hello?' });
  await isOver(next, id);
  expect(alone.at(-1)).toContain('Why only one?');
  expect(alone.at(-1)).toContain('Hello?');
  // Once it went on, it is not said again.
  await next.ask('sendMessage', { chatId: id, text: 'And now?' });
  await isOver(next, id);
  expect(alone.at(-1)).not.toContain('Why only one?');
});

const LATER = { add: [{ title: 'Later', text: 'Do Later.', worker: 'One', after: [] }], drop: [], give: [] };

/** The user writes to the lead while the reviewer looks for the first time, and the lead adds a task. */
async function addsDuringReview(when: { reviewerWaits: () => unknown; leadWaits: () => unknown }) {
  const reviews: string[] = [];
  let isAdded = false;
  plays = {
    One: handIn,
    Reviewer: async ({ team, text }) => {
      reviews.push(text);
      if (reviews.length === 1) await eventually(when.reviewerWaits);
      team.review([]);
    },
    Lead: async ({ team }) => {
      if (isAdded) return;
      isAdded = true;
      await eventually(when.leadWaits);
      team.changeTasks(LATER);
    },
  };
  const at = await begin({ One: ['A'] }, true);
  tasksNow = at.tasks;
  await eventually(() => expect(reviews).toHaveLength(1));
  await at.client.ask('sendMessage', { chatId: at.id, text: 'Do Later as well.' });
  await eventually(() => expect(at.tasks().some(({ title }) => title === 'Later')).toBe(true));
  await at.is('done');
  expect(at.tasks().find(({ title }) => title === 'Later')!.reviewedAt).not.toBeNull();
  expect(reviews).toHaveLength(2);
  expect(reviews[1]).toContain('Do Later.');
}
let tasksNow: () => { title: string; isReview: boolean; takenInAt: number | null }[] = () => [];

test('a task that comes right after the review was over is done, and reviewed too', () => addsDuringReview({
  // The lead is still at work when the review ends, so the team is not done yet.
  reviewerWaits: () => expect(heard.Lead).toHaveLength(1),
  leadWaits: () => expect(tasksNow().find(({ isReview }) => isReview)!.takenInAt).not.toBeNull(),
}));

test('work that comes in while a reviewer is still looking at an older copy is reviewed after it', () => addsDuringReview({
  reviewerWaits: () => expect(tasksNow().find(({ title }) => title === 'Later')?.takenInAt ?? null).not.toBeNull(),
  leadWaits: () => {},
}));

test('newer work in the last round of a review is looked at, and gives nobody another round of repairs', async () => {
  const reviews: string[] = [];
  let count = 0;
  let isAdded = false;
  plays = {
    One: (hands) => ((count += 1), handIn(hands)),
    Two: handIn,
    Reviewer: async ({ team, text }) => {
      reviews.push(text);
      if (reviews.length === 3) await eventually(() => expect(tasksNow().find(({ title }) => title === 'Later')?.takenInAt ?? null).not.toBeNull());
      team.review(reviews.length <= 3 ? [{ task: 'A', text: `Fault ${reviews.length}.` }] : []);
    },
    Lead: ({ team }) => {
      if (isAdded) return;
      isAdded = true;
      team.changeTasks({ ...LATER, add: [{ ...LATER.add[0]!, worker: 'Two' }] });
    },
  };
  const at = await begin({ One: ['A'], Two: ['B'] }, true);
  tasksNow = at.tasks;
  await eventually(() => expect(reviews).toHaveLength(3));
  await at.client.ask('sendMessage', { chatId: at.id, text: 'Do Later as well.' });
  await eventually(() => expect(at.tasks().some(({ title }) => title === 'Later')).toBe(true));
  await at.is('done');
  expect([reviews.length, count]).toEqual([4, 3]);
  expect(at.tasks()[0]!.findings.filter(({ isSolved }) => !isSolved).map(({ text }) => text)).toEqual(['Fault 3.']);
  // The team is over then, so its lead is an agent without one.
  await eventually(() => expect(alone.at(-1)).toContain('Fault 3.'));
});
