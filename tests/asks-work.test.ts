import { expect, test } from 'vitest';
import { asksOf, inboxOf, type QuestionItem } from '../src/protocol/index.ts';
import { naming } from './engine-client.ts';
import { accept, begin, inputs, restart, result, settled, type Begun } from './worktree-client.ts';

// What becomes of open questions with the work that was made with them.

const questions = ({ client, chatId }: Begun) => client.chat(chatId).items.filter((item): item is QuestionItem => item.kind === 'question');
const waits = ({ client }: Begun) => inboxOf(client.state, Date.now()).now.map(({ kind }) => kind);

test('Accept agrees with what the agent did meanwhile, and until then the question stands before the result', async () => {
  const begun = await begin('@later echo six >> a.txt');
  expect(waits(begun)).toEqual(['question']);
  expect(asksOf(begun.client.chat(begun.chatId))).toMatchObject([{ kind: 'question' }]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(questions(begun)).toMatchObject([{ state: 'expired', answer: null, settled: { how: 'accepted' } }]);
  expect(waits(begun)).toEqual([]);
});

test('Throw away closes the question, and bringing the work back opens it, but not one of earlier work', async () => {
  const begun = await begin('@later echo six >> a.txt');
  const { client } = begun;
  await client.ask('throwAwayResult', naming(result(begun)));
  expect(questions(begun)).toMatchObject([{ state: 'expired', settled: { how: 'thrown-away' } }]);
  await begun.say('@later echo seven >> a.txt');
  await client.ask('throwAwayResult', naming(result(begun)));
  await client.ask('bringBackResult', naming(result(begun)));
  expect(questions(begun).map(({ state }) => state)).toEqual(['expired', 'open']);
  await client.ask('leaveQuestion', naming(questions(begun)[1]!));
  expect(waits(begun)).toEqual(['result']);
});

test('at each new turn the agent hears which are open, also after a restart, and nothing of those that are settled', async () => {
  const begun = await begin('@later echo six >> a.txt');
  await begun.say('true');
  const [{ id }] = questions(begun) as [QuestionItem];
  expect(inputs[0]!.about).toContain('ask_without_waiting');
  expect(inputs[0]!.about).not.toContain('still open');
  expect(inputs[1]!.about).toContain(`"How long?" (id ${id}). Until then: "I keep them for 30 days."`);
  const again = await restart(begun.chatId);
  await again.say('true');
  expect(inputs[2]!.about).toContain(id);
  await again.client.ask('leaveQuestion', naming(questions(again)[0]!));
  await again.say('true');
  expect(inputs[3]!.about).not.toContain(id);
});

test('going back opens what was answered or taken back since then, and going forward closes it again', async () => {
  const begun = await begin('@later echo six >> a.txt');
  await begun.say('@later true');
  const { client, chatId } = begun;
  const states = () => questions(begun).map(({ state }) => state);
  const count = client.chat(chatId).turns.length;
  await client.ask('answerQuestion', { ...naming(questions(begun)[0]!), choices: [], text: `@take back ${questions(begun)[1]!.id}` });
  await settled(client, chatId, count + 1);
  expect(states()).toEqual(['answered', 'expired']);
  await client.ask('rewind', { chatId, turnId: client.chat(chatId).turns.at(-1)!.id });
  expect(states()).toEqual(['open', 'open']);
  await client.ask('undoRewind', { chatId });
  expect(states()).toEqual(['answered', 'expired']);
  expect(questions(begun)).toMatchObject([{ settled: { how: 'answered' } }, { settled: { how: 'taken-back', why: 'You said it.' } }]);
});

test('how a question ended in turns that never come back does not count after a later going back and forward', async () => {
  const begun = await begin('@later echo six >> a.txt');
  const { client, chatId } = begun;
  const back = () => client.ask('rewind', { chatId, turnId: client.chat(chatId).turns.at(-1)!.id });
  await begun.say(`@take back ${questions(begun)[0]!.id}`);
  await back();
  await begun.say('echo seven >> a.txt');
  expect(questions(begun)).toMatchObject([{ state: 'open' }]);
  expect(questions(begun)[0]!.settled).toBeUndefined();
  await begun.say('true');
  await back();
  await client.ask('undoRewind', { chatId });
  expect(questions(begun).map(({ state }) => state)).toEqual(['open']);
});
