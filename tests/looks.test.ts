import { expect, test } from 'vitest';
import { z } from 'zod';
import { LOOK_TOOL, onlyReads, whyNotAsked } from '../src/engine/looks.ts';
import type { AgentTool } from '../src/plugin-api/index.ts';
import type { AgentAdapter, TurnInput } from '../src/engine/agents/agent.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { TIMES } from '../src/engine/teams.ts';
import { lookWords, usedBy, type LookItem, type Params } from '../src/protocol/index.ts';
import { agentThat, eventually, folder, online, openTrusted, start, stop, type TestClient, until } from './engine-client.ts';

// A specialist that looks. What holds it to only reading is in tests/real/looks.spec.ts, with the real agents.

const looksIn = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is LookItem => item.kind === 'look');
const hidden = (client: TestClient, { chatId, workerId }: LookItem) => client.chat(chatId).team!.workers.find(({ chat }) => chat.id === workerId)!;
const lastText = (client: TestClient, chatId: string) => client.texts(chatId).at(-1)!;

async function begin(text: string, more: Partial<Params<'startChat'>> = {}, client?: TestClient) {
  client ??= await online();
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text, ...more });
  return { client, chatId };
}

test('two look at the same time, and the lead goes on with what they say', async () => {
  const { client, chatId } = await begin('ask Designer: Is the button clear?\nask reviewer: Is all is well here?');
  await until(client, chatId, 'Done');
  const [designer, reviewer] = looksIn(client, chatId);
  expect(designer).toMatchObject({ name: 'Designer', state: 'done', question: 'Is the button clear?', why: 'Another eye sees more.', agentId: 'fake', modelId: 'fake-large', effortId: 'high', note: null, answer: '', changed: [], problem: null });
  expect(lookWords(designer!).says).toBe(' checked this: 2 remarks');
  expect(reviewer).toMatchObject({ name: 'Reviewer', state: 'done', agentId: 'codex', answer: 'It is clear.', remarks: [] });
  expect(designer!.usage?.inputTokens).toBeGreaterThan(0);
  expect(lastText(client, chatId)).toContain('Designer says:\n1. The button says “OK”.');
  expect(lastText(client, chatId)).toContain('Reviewer says:\nIt is clear.');
  // To read along, and never as something that can change or that waits for the user.
  const { chat, turns } = hidden(client, designer!);
  expect(chat).toMatchObject({ title: 'Designer', repositories: [{ access: 'read', worktree: null }], lead: { chatId, itemId: designer!.id, specialistId: 'designer', isReviewer: true } });
  expect(turns).toMatchObject([{ id: designer!.workTurnId, state: 'done', startedBy: 'team', checkpointId: null }]);
  expect((await client.ask('loadInstructions', { chatId: chat.id })).all).toMatchObject([{ text: expect.stringContaining('You design for the person') as string }]);
  expect(client.chat(chatId).chat.team).toBeUndefined();
  // It counts for the chat.
  const own = client.chat(chatId).turns[0]!.usage?.outputTokens ?? 0;
  expect(usedBy(client.chat(chatId))!.outputTokens).toBe(own + designer!.usage!.outputTokens + reviewer!.usage!.outputTokens);
  await expect(client.ask('sendMessage', { chatId: chat.id, text: 'Hello' })).rejects.toThrow('only your agent speaks with you');
  await expect(client.ask('continueChat', { chatId: chat.id })).rejects.toThrow('went on without the answer');
});

test('an unknown one is refused with the list, one that is off is not in it, and three is the most', async () => {
  const client = await online();
  await client.ask('switchSpecialist', { id: 'tester', isOn: false });
  const { chatId } = await begin('ask Tester: Does it work?\nask Designer: One?\nask Backend: Two?\nask Frontend: Three?\nask Security: Four?', {}, client);
  await until(client, chatId, 'Done');
  expect(lastText(client, chatId)).toContain('There is no specialist “Tester”. There are: Designer, Frontend, Backend, Reviewer, Security.');
  expect(lastText(client, chatId)).toContain('You asked 3 specialists in this turn, and that is the most.');
  expect(looksIn(client, chatId).map(({ name }) => name)).toEqual(['Designer', 'Backend', 'Frontend']);
});

test('one that fails, and one that forgets the tool', async () => {
  const { client, chatId } = await begin('ask Designer: This fails?\nask Backend: Is it clear, without the tool?');
  await until(client, chatId, 'Done');
  const [failed, forgot] = looksIn(client, chatId);
  expect(failed).toMatchObject({ state: 'failed', problem: { code: 'agent-at-limit' } });
  expect(lookWords(failed!).says).toMatch(/^ could not finish: .*limit.* Your agent goes on without it\.$/);
  expect(forgot).toMatchObject({ state: 'done', answer: 'It is clear.' });
  expect(lastText(client, chatId)).toContain('Designer could not finish:');
  expect(client.chat(chatId).chat.unread).toBe(client.chat(chatId).turns[0]!.id); // Of the lead itself.
});

test('the user stops one, and the lead goes on; the user stops the lead, and all stop', async () => {
  const { client, chatId } = await begin('ask Designer: Go slow?');
  await eventually(() => expect(looksIn(client, chatId)[0]?.workTurnId).toBeTruthy());
  await client.ask('stopTurn', { chatId: looksIn(client, chatId)[0]!.workerId });
  await until(client, chatId, 'Done');
  expect(looksIn(client, chatId)[0]).toMatchObject({ state: 'stopped' });
  expect(lastText(client, chatId)).toContain('The user stopped Designer.');

  await client.ask('sendMessage', { chatId, text: 'ask Designer: Go slow?\nask Backend: Go slow?' });
  await eventually(() => expect(looksIn(client, chatId).filter(({ state }) => state === 'working')).toHaveLength(2));
  await client.ask('stopTurn', { chatId });
  await eventually(() => expect(looksIn(client, chatId).map(({ state }) => state)).toEqual(['stopped', 'stopped', 'stopped']));
  await eventually(() => expect(looksIn(client, chatId).flatMap((one) => hidden(client, one).turns.map(({ state }) => state))).toEqual(['stopped', 'stopped', 'stopped']));
});

test('six in all, and the next begins when one is done', async () => {
  const { client, chatId } = await begin('ask Designer: Go slow?\nask Backend: Go slow?\nask Frontend: Go slow?');
  const others: string[] = [];
  for (const name of ['a', 'b']) others.push((await begin(`${name}\nask Designer: Go slow?\nask Backend: Go slow?`, {}, client)).chatId);
  const all = () => [chatId, ...others].flatMap((id) => looksIn(client, id));
  await eventually(() => expect(all().map(({ state }) => state).sort()).toEqual(['waiting', ...Array<string>(6).fill('working')]));
  const waits = all().find(({ state }) => state === 'waiting')!;
  expect(lookWords(waits).status).toBe('Waits for its turn');
  await client.ask('stopTurn', { chatId });
  await eventually(() => expect(all().find(({ id }) => id === waits.id)?.state).toBe('working'));
});

test('after a restart of the engine a look is over, and nothing goes on by itself', async () => {
  const { client, chatId } = await begin('ask Designer: Go slow?');
  await eventually(() => expect(looksIn(client, chatId)[0]?.workTurnId).toBeTruthy());
  stop();
  await start();
  const again = await online();
  await again.ask('loadChat', { chatId });
  expect(looksIn(again, chatId)[0]).toMatchObject({ state: 'stopped' });
  const { turns, items } = hidden(again, looksIn(again, chatId)[0]!);
  expect(turns).toMatchObject([{ state: 'stopped', stoppedBy: 'engine' }]);
  expect([turns[0]!.isUnseen ?? false, items.some(({ kind }) => kind === 'result')]).toEqual([false, false]);
  await again.ask('sendMessage', { chatId, text: 'ask Designer: Is it clear?' });
  await until(again, chatId, 'Done');
  expect(looksIn(again, chatId).map(({ state }) => state)).toEqual(['stopped', 'done']);
});

test('one that hangs is ended', async () => {
  const { silence, look } = TIMES;
  Object.assign(TIMES, { silence: 100, look: 20 });
  try {
    stop();
    const fake = new FakeAgent(0);
    const agent: AgentAdapter = {
      onlyLooks: true,
      describe: () => fake.describe(),
      run: (input, events) => (input.isLook ? new Promise((_, fail) => input.signal.addEventListener('abort', () => fail(new Error('Stopped.')))) : fake.run(input, events)),
    };
    await start(0, agent);
    const { client, chatId } = await begin('ask Designer: Is it clear?');
    await until(client, chatId, 'Done');
    expect(looksIn(client, chatId)[0]).toMatchObject({ state: 'failed', problem: { message: 'It gave no sign of life for too long, so Puffin ended it.' } });
  } finally {
    Object.assign(TIMES, { silence, look });
  }
});

const said = async (tool: AgentTool, words: string | null = null) => (await tool.call({ specialist: 'Designer', question: 'Clear?', why: 'x', user_words: words } as never).catch((error: Error) => error.message)) as string;

/** The lead asks for one look, and the test sees what each agent gets. */
async function seen(more: Partial<Params<'startChat'>>, onlyLooks: boolean | undefined = true) {
  stop();
  const inputs: TurnInput[] = [];
  let heard = '';
  const agent = agentThat(async (input, events) => {
    inputs.push(input);
    if (input.isLook) {
      const answers = [events.approve({ title: 'x', detail: 'x', reason: null, address: 'example.com' }), events.ask({ question: 'x', options: [], multiple: false }), events.push({ branch: null, remote: null, force: false }).catch(() => 'no push'), events.plan({ text: 'x' })];
      heard = JSON.stringify(await Promise.all(answers));
      return;
    }
    const tool = input.tools!.find(({ name }) => name === LOOK_TOOL)!;
    events.text('x', await said(tool));
  });
  await start(0, { ...agent, onlyLooks });
  const { client, chatId } = await begin('Go.', more);
  await until(client, chatId, 'Done');
  return { client, chatId, inputs, heard: () => heard };
}

test.each(['full', 'plan', 'ask', 'auto'])('in the mode %s of the lead it is alone, only reads, and nobody says yes to anything', async (modeId) => {
  const { inputs, heard, client, chatId } = await seen({ modeId });
  const look = inputs.find(({ isLook }) => isLook)!;
  expect(look).toMatchObject({ isAlone: true, isLook: true, nobodyAnswers: true, team: null, modeId: 'edits' });
  expect(look.repositories).toMatchObject([{ access: 'read', sandbox: true, servers: [], allowRules: [] }]);
  expect(look.repositories[0]).not.toHaveProperty('chatRules');
  expect(look.tools!.map(({ name }) => name)).toEqual(['propose_answer']);
  expect(look.about).toContain('You are Designer, a specialist.');
  expect(look.about).toContain('# How you work\n\nYou design for the person who uses this');
  expect(heard()).toMatch(/^\[false,\{"choices":\[\],"text":"Nobody is here.*"no push",\{"modeId":null/);
  expect(looksIn(client, chatId)[0]).toMatchObject({ state: 'failed', problem: { message: 'It ended without an answer.' } });
});

test('an agent that nobody can hold to reading does not look', async () => {
  const { inputs, client, chatId } = await seen({}, false);
  expect(inputs).toHaveLength(1);
  expect(lastText(client, chatId)).toBe('Fake agent cannot be kept from changing files here, so nobody can look.');
  expect(looksIn(client, chatId)).toEqual([]);
});

test('Alone: only with words that the user really wrote', async () => {
  const client = await online();
  const { chatId } = await begin('ask Designer: Is it clear?\nin your words: laat de designers kijken', { withSpecialists: 'alone' }, client);
  await until(client, chatId, 'Done');
  // The line with the words is in the message of the user itself here, so this one may.
  expect(looksIn(client, chatId)).toHaveLength(1);
  await client.ask('sendMessage', { chatId, text: 'ask Designer: Is it clear?' });
  await until(client, chatId, 'Done');
  expect(looksIn(client, chatId)).toHaveLength(1);
  expect(lastText(client, chatId)).toContain('The user did not write “”.');
});

test('Alone: what they asked in an earlier message was for that one', async () => {
  stop();
  await start(0, { ...agentThat(async (input, events) => {
    if (input.isLook) return void (await input.tools![0]!.call({ answer: 'Clear.' } as never));
    const tool = input.tools!.find(({ name }) => name === LOOK_TOOL)!;
    events.text('x', await said(tool, 'let the designer look'));
  }), onlyLooks: true });
  const { client, chatId } = await begin('Build it, and let the designer look.', { withSpecialists: 'alone' });
  await until(client, chatId, 'Done');
  expect(looksIn(client, chatId)).toHaveLength(1);
  await client.ask('sendMessage', { chatId, text: 'Now fix the title.' });
  await until(client, chatId, 'Done');
  expect(lastText(client, chatId)).toContain('The user did not write “let the designer look”.');
  expect(looksIn(client, chatId)).toHaveLength(1);
});

test('who looks hears the truth about the network', () => {
  expect(onlyReads(undefined)).toContain('there is no network');
  expect(onlyReads(true)).not.toContain('no network');
  expect(onlyReads(true)).toContain('commands that could send something are refused');
});

test('words of the user count when they ask for this specialist, or for one at all', () => {
  const wrote = ['Fix the login of the page, and let the Designer look. Or two specialists!', 'Work with a team.'];
  const why = (words: string, names = ['Designer']) => whyNotAsked(words, wrote, names);
  for (const words of ['let the designer look', 'the Designer', 'two specialists', 'with a team']) expect(why(words), words).toBeNull();
  for (const words of ['', 'the', 'Designer', 'the page', 'Fix the login of the page', 'look or two']) expect(why(words), words).not.toBeNull();
  expect(why('let the designer look', ['Security'])).toContain('by name');
  expect(why('ask the designer')).toContain('did not write');
  expect(why('the design')).toContain('did not write'); // Only whole words of them.
});

test('a look only gets less than the setting, with the reason of the lead', async () => {
  stop();
  const answers: string[] = [];
  const looked: TurnInput[] = [];
  let tool: AgentTool | undefined;
  await start(0, agentThat(async (input, events) => {
    if (input.isLook) {
      looked.push(input);
      return void (await input.tools![0]!.call({ answer: 'Clear.', remarks: [] } as never));
    }
    tool = input.tools!.find(({ name }) => name === LOOK_TOOL)!;
    for (const [specialist, more] of [
      ['Designer', { effort: 'high', fit_why: 'hard' }],
      ['Frontend', { model: 'strong', fit_why: 'hard' }],
      ['Designer', { effort: 'low' }],
      ['Designer', { effort: 'low', fit_why: 'one button' }],
      ['Designer', { model: 'everyday', fit_why: 'one word' }],
    ] as const) {
      const given = z.object(tool.input).parse({ specialist, question: 'Clear?', why: 'x', ...more });
      answers.push((await tool.call(given as never).catch((error: Error) => error.message)) as string);
    }
    events.text('x', 'Done.');
  }));
  const client = await online();
  const { name, line, text, mayChange, agent, model, projectId } = client.state.specialists.find(({ id }) => id === 'designer')!;
  await client.ask('saveSpecialist', { id: 'designer', specialist: { name, line, text, mayChange, agent, model, projectId, effortId: 'medium' } });
  const { chatId } = await begin('Go.', {}, client);
  await until(client, chatId, 'Done');

  expect(answers.slice(0, 3)).toEqual([
    'Nobody is asked here, so Designer can only go lower, and medium effort is the most it gets. Ask for the effort low or medium, or leave effort out.',
    'Nobody is asked here, so Frontend can only go lower, and Fake Small is the most it gets. Leave model out.',
    'Say in a few words why Designer gets another model or effort than it has: the user reads that.',
  ]);
  const usual = { modelId: 'fake-large', effortId: 'medium' };
  expect(looksIn(client, chatId)).toMatchObject([
    { state: 'done', modelId: 'fake-large', effortId: 'low', fit: { why: 'one button', usual } },
    { state: 'done', modelId: 'fake-small', effortId: null, fit: { why: 'one word', usual } },
  ]);
  expect(looked.map(({ modelId, effortId }) => [modelId, effortId])).toEqual([['fake-large', 'low'], ['fake-small', null]]);
  expect(tool!.description).toContain('[Now: strong model; effort medium, can be low or medium; as everyday: no choice of effort]');
  expect(tool!.description).toContain('[Now: everyday model; no choice of effort]');
  expect(Object.keys(z.toJSONSchema(z.object(tool!.input), { io: 'input' }).properties!)).toEqual(expect.arrayContaining(['model', 'effort', 'fit_why']));
});
