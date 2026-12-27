import { expect, test } from 'vitest';
import { asksOf, chatStatus, inboxOf, type QuestionItem } from '../src/protocol/index.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { answer } from '../src/engine/agents/puffin-tools.ts';
import { agentThat, eventually, folder, naming, online, openTrusted, start, startChat, stop, type TestClient, until } from './engine-client.ts';

// Questions that the agent does not wait for, words that answer one that it does wait for, and what the user keeps in view.

const asked = (client: TestClient, chatId: string, at = 0) => client.chat(chatId).items.filter((item): item is QuestionItem => item.kind === 'question')[at]!;
const inbox = (client: TestClient) => {
  const { now, whenTime } = inboxOf(client.state, Date.now());
  return { now: now.map(({ kind }) => kind), whenTime: whenTime.map(({ kind }) => kind) };
};

test('an agent asks and goes on: nobody has to hurry while it works, and it needs the user once the turn is over', async () => {
  stop();
  await start(1);
  const client = await online();
  const chatId = await startChat(client, 'ask later, slowly');
  await eventually(() => expect(asked(client, chatId)).toMatchObject({ state: 'open', meanwhile: 'I keep them for 30 days.' }));
  expect(chatStatus(client.chat(chatId)).state).toBe('working');
  expect(inbox(client)).toEqual({ now: [], whenTime: ['question'] });
  expect(asksOf(client.chat(chatId))).toHaveLength(1);
  await client.ask('stopTurn', { chatId });
  await eventually(() => expect(client.chat(chatId).turns[0]!.state).toBe('stopped'));
  expect(asked(client, chatId).state).toBe('open');
  expect(inbox(client)).toEqual({ now: ['question'], whenTime: [] });
});

test('an answer during the turn goes along with the next step, once, also when it is given in two places', async () => {
  stop();
  await start(1);
  const [client, other] = [await online(), await online()];
  const chatId = await startChat(client, 'ask later, slowly');
  await eventually(() => expect(asked(other, chatId)).toBeDefined());
  const ask = naming(asked(client, chatId));
  const answers = await Promise.all([client.request('answerQuestion', { ...ask, choices: ['A year'], text: 'and a day' }), other.request('answerQuestion', { ...ask, choices: ['30 days'], text: null })]);
  expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
  expect(answers.find(({ ok }) => !ok)).toMatchObject({ problem: { code: 'already-answered' } });
  await until(client, chatId, 'Done');
  const { items, turns } = client.chat(chatId);
  expect(turns).toHaveLength(1);
  const said = items.filter((item) => item.kind === 'text' && item.repliesTo);
  expect(said).toMatchObject([{ from: 'user', text: 'A year, and a day', repliesTo: { itemId: ask.itemId, text: 'How long should old readings stay?' } }]);
  expect(asked(client, chatId)).toMatchObject({ state: 'answered', answer: { choices: ['A year'], text: 'and a day' }, settled: { how: 'answered', why: null } });
  const heard = client.texts(chatId).filter((text) => text.includes('You also wrote'));
  expect(heard).toHaveLength(1);
  expect(heard[0]).toMatch(/The user answers your question:\n> How long should old readings stay\?\nUntil now you did this: I keep them for 30 days\..*\n\nA year, and a day/);
});

test('a question outlives its turn and a restart, and the answer starts a turn', async () => {
  const before = await online();
  const chatId = await startChat(before, 'ask later');
  await until(before, chatId, 'Has a question');
  stop();
  await start();
  const client = await online();
  await client.ask('loadChat', { chatId });
  const ask = naming(asked(client, chatId));
  for (const wrong of [{ choices: [], text: null }, { choices: ['Never'], text: null }, { choices: ['30 days', 'A year'], text: null }]) {
    expect(await client.request('answerQuestion', { ...ask, ...wrong })).toMatchObject({ problem: { code: 'invalid' } });
  }
  await client.ask('answerQuestion', { ...ask, choices: ['A year'], text: null });
  await until(client, chatId, 'Done');
  expect(client.chat(chatId).turns).toHaveLength(2);
  expect(client.chat(chatId).items.filter((item) => item.kind === 'text' && item.repliesTo)).toHaveLength(1);
  expect(await client.request('answerQuestion', { ...ask, choices: ['30 days'], text: null })).toMatchObject({ problem: { code: 'already-answered' } });
});

test('“Fine as it is” settles it and starts nothing', async () => {
  const client = await online();
  const chatId = await startChat(client, 'ask later');
  await until(client, chatId, 'Has a question');
  const ask = naming(asked(client, chatId));
  await client.ask('leaveQuestion', ask);
  expect(asked(client, chatId)).toMatchObject({ state: 'answered', answer: null, settled: { how: 'fine' } });
  expect(client.chat(chatId).turns).toHaveLength(1);
  expect(client.status(chatId)).toBe('Done');
  expect(await client.request('leaveQuestion', ask)).toMatchObject({ problem: { code: 'already-answered' } });
  const waits = await startChat(client, 'question');
  await until(client, waits, 'Has a question');
  expect(await client.request('leaveQuestion', naming(asked(client, waits)))).toMatchObject({ problem: { code: 'invalid' } });
});

test('three can be open, and the agent takes back one of its own with a reason', async () => {
  const client = await online();
  const chatId = await startChat(client, 'ask later');
  for (let turns = 1; turns < 5; turns++) {
    await eventually(() => expect(client.chat(chatId).turns).toMatchObject(Array(turns).fill({ state: 'done' })));
    if (turns < 4) await client.ask('sendMessage', { chatId, text: 'ask later' });
  }
  const { items } = client.chat(chatId);
  expect(items.filter((item) => item.kind === 'question')).toHaveLength(3);
  expect(client.texts(chatId).at(-1)).toContain('3 of your questions are open already');
  const { id } = asked(client, chatId, 1);
  await client.ask('sendMessage', { chatId, text: `take back ${id}` });
  await eventually(() => expect(client.texts(chatId).at(-1)).toBe('The question is taken back.'));
  expect(asked(client, chatId, 1)).toMatchObject({ state: 'expired', settled: { how: 'taken-back', why: 'You already said it in other words.' } });
  const other = await startChat(client, `take back ${asked(client, chatId).id}`);
  await until(client, other, 'Done');
  expect(client.texts(other).at(-1)).toContain('You have no question with this id');
  expect(asked(client, chatId).state).toBe('open');
});

test('a question that is too long for the agent to get at each turn does not come to the user, and the agent hears what to do', async () => {
  stop();
  const said: unknown[] = [];
  await start(0, agentThat(async ({ tools }, events) => {
    events.session('s');
    const { name, call } = tools!.find((one) => one.name === 'ask_without_waiting')!;
    for (const length of [1001, 1000]) said.push(await answer(name, () => call({ question: 'x'.repeat(length), options: [], multiple: false, meanwhile: 'I keep them.' } as never)));
  }));
  const client = await online();
  const chatId = await startChat(client, 'Go');
  await eventually(() => expect(said).toHaveLength(2));
  expect(said[0]).toEqual({ isError: true, content: [{ type: 'text', text: 'Your question has 1001 characters, and 1000 is the most. The user did not get it. Make it shorter: ask only what the user has to choose, and put the rest in your text.' }] });
  expect(said[1]).not.toHaveProperty('isError');
  await eventually(() => expect(asked(client, chatId)?.question).toHaveLength(1000));
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'question')).toHaveLength(1);
});

test('after Stop the agent takes no question back', async () => {
  stop();
  let said: unknown = null;
  await start(0, agentThat(async ({ signal, tools }, events) => {
    events.session('s');
    const call = (name: string, given: object) => tools!.find((one) => one.name === name)!.call(given as never);
    const id = /id is (\S+)\./.exec((await call('ask_without_waiting', { question: 'How long?', options: [], multiple: false, meanwhile: 'I keep them.' })) as string)![1]!;
    await new Promise((done) => signal.addEventListener('abort', done));
    said = await call('take_back_question', { id, reason: 'Not needed.' }).catch(() => 'refused');
  }));
  const client = await online();
  const chatId = await startChat(client, 'Go');
  await eventually(() => expect(asked(client, chatId)?.state).toBe('open'));
  await client.ask('stopTurn', { chatId });
  await eventually(() => expect(said).toBe('refused'));
  expect(asked(client, chatId).state).toBe('open');
});

test('an answer that is taken back before the agent has it opens the question again', async () => {
  stop();
  await start(1, new FakeAgent(1, 'antigravity')); // Takes no messages during a turn.
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'antigravity', modelId: 'fake-gemini', effortId: null, text: 'ask later, slowly' });
  await eventually(() => expect(asked(client, chatId)).toBeDefined());
  await client.ask('answerQuestion', { ...naming(asked(client, chatId)), choices: ['A year'], text: null });
  const [waiting] = client.chat(chatId).chat.waiting;
  expect(waiting).toMatchObject({ text: 'A year', repliesTo: { text: 'How long should old readings stay?' } });
  expect(await client.ask('takeBackMessage', { chatId, messageId: waiting!.id })).toMatchObject({ text: 'A year' });
  expect(asked(client, chatId)).toMatchObject({ state: 'open', answer: null });
});

test('what the user writes as the answer goes to the question that holds up the agent; all else waits, and is never a yes to an approval', async () => {
  const client = await online();
  const chatId = await startChat(client, 'question');
  await until(client, chatId, 'Has a question');
  const messageId = 'once';
  for (let times = 0; times < 2; times++) await client.ask('sendMessage', { chatId, text: 'Only the weekend', messageId, repliesTo: asked(client, chatId).id });
  await until(client, chatId, 'Done');
  expect(asked(client, chatId)).toMatchObject({ state: 'answered', answer: { choices: [], text: 'Only the weekend' } });
  expect(client.texts(chatId)).toEqual(['question', 'Clear, I go with this: Only the weekend.']);

  // It was on its way when the question came, so the user did not mean it as the answer.
  const other = await startChat(client, 'question');
  await until(client, other, 'Has a question');
  await client.ask('sendMessage', { chatId: other, text: 'And make it blue' });
  expect(asked(client, other).state).toBe('open');
  expect(client.chat(other).chat.waiting).toMatchObject([{ text: 'And make it blue' }]);
  await expect(client.ask('sendMessage', { chatId: other, text: 'Yes', repliesTo: asked(client, chatId).id })).rejects.toThrow('not open any more');

  const asks = await startChat(client, 'approval');
  await until(client, asks, 'Asks for approval');
  await client.ask('sendMessage', { chatId: asks, text: 'Yes, allow it' });
  expect(client.chat(asks).chat.waiting).toMatchObject([{ text: 'Yes, allow it' }]);
  expect(client.chat(asks).items.at(-1)).toMatchObject({ kind: 'approval', state: 'open' });
});

test('a message that the user keeps in view stays until they reply to it or take it away', async () => {
  const client = await online();
  const chatId = await startChat(client, 'Hello');
  await until(client, chatId, 'Done');
  const texts = client.chat(chatId).items.filter((item) => item.kind === 'text' && item.from === 'agent');
  const [one, two] = [texts[0]!.id, texts[1]!.id];
  await client.ask('keepInView', { chatId, itemId: one, text: 'Shall I?' });
  await client.ask('keepInView', { chatId, itemId: two, text: 'And this?' });
  await client.ask('keepInView', { chatId, itemId: one, text: 'Shall I also?' });
  expect(client.chat(chatId).chat.inView).toMatchObject([{ itemId: two }, { itemId: one, text: 'Shall I also?' }]);
  await client.ask('keepInView', { chatId, itemId: two, text: null });
  expect(inbox(client).now).not.toContain('question');
  expect(await client.request('keepInView', { chatId, itemId: 'other', text: 'x' })).toMatchObject({ problem: { code: 'not-found' } });
  await client.ask('sendMessage', { chatId, text: 'Yes, long', repliesTo: one });
  await until(client, chatId, 'Done');
  const { chat, items } = client.chat(chatId);
  expect(chat.inView ?? []).toEqual([]);
  expect(items.findLast((item) => item.kind === 'text' && item.from === 'user')).toMatchObject({ text: 'Yes, long', repliesTo: { itemId: one, text: 'Shall I also?' } });
  expect(await client.request('sendMessage', { chatId, text: 'Again', repliesTo: one })).toMatchObject({ problem: { code: 'not-found' } });
});
