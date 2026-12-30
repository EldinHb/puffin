import { expect, test } from 'vitest';
import type { AnyPull } from '../src/plugins/git/contract.ts';
import type { RoundItem, WatchItem } from '../src/protocol/index.ts';
import { eventually, naming, stop, type TestClient } from './engine-client.ts';
import { gitWith } from '../src/plugins/git/engine.ts';
import { AT, last, opened, refusal } from './github-client.ts';
import { answers, comment, commits, github, held, namedIn, paces, plugin, pull, run, thread, tip, turns, watched, works, written } from './watch-client.ts';
import { read, write } from './worktree-client.ts';
import { wentOut } from './went-out.ts';

// What somebody writes with an approval. Thanks and praise ask for nothing, so they start no round and hold up no merge.
// Whatever else is written there is worked on, and then the merge is offered beside the answer.

const URL = `https://github.com/${AT}/pull/7`;
let count = 500;
function approves(body: string, author = 'noor') {
  pull.checks = 'SUCCESS';
  pull.reviews.push({ url: `r${++count}`, body, author, event: 'APPROVE', commit: tip(), comments: [] });
  pull.verdicts!.push({ id: `v${count}`, author, body, state: 'APPROVED', at: new Date().toISOString() });
}
interface On {
  client: TestClient;
  one: () => AnyPull | undefined;
}
async function turnedOn(own: 'prepare' | 'by-itself' = 'prepare'): Promise<On> {
  const { client, repositoryId } = await opened();
  await client.call(plugin, 'setPullsForAll', { leavesPart: false });
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true, own });
  const all = await client.watch(plugin, 'allPulls', {});
  const one = () => last(all)?.pulls.find(({ source }) => source.number === 7);
  await eventually(() => expect(one()).toBeDefined());
  await looked();
  return { client, one };
}
/** Everything on GitHub was read, twice. */
async function looked() {
  const reads = () => github.calls.filter((name) => name === 'Full').length;
  const before = reads();
  await eventually(() => expect(reads()).toBeGreaterThan(before + 1));
}
const itemsIn = ({ client, one }: On) => {
  const id = one()?.chat?.chatId;
  return id && client.state.chats.has(id) ? client.chat(id).items : [];
};
const cardIn = (on: On) => itemsIn(on).findLast((item): item is WatchItem => item.kind === 'watch');
async function ready(on: On): Promise<WatchItem> {
  await eventually(() => expect(cardIn(on)).toMatchObject({ why: 'ready', state: 'open' }));
  await eventually(() => expect(on.one()?.merge?.stops).toHaveLength(1));
  return cardIn(on)!;
}
const says = (input: Parameters<typeof answers>[0]) => answers(input, { kind: 'answer', text: 'Thank you.' });
const click = ({ client }: On, more: object = {}) => refusal(client.call(plugin, 'mergePull', { url: URL, commit: tip(), base: 'main', way: 'squash', ...more }));
const answer = ({ client }: On, item: WatchItem) => client.call(plugin, 'answerWatch', { ...naming(item), goOn: true, text: null, also: [], ...namedIn(client, item) });

test.each(['LGTM', 'Looks good to me, thanks! 🎉'])('an approval that says “%s” starts no round, and it can be merged', async (words) => {
  const on = await turnedOn();
  approves(words);
  await eventually(() => expect(on.one()?.status.is).toBe('to-merge'));
  await looked();
  expect([turns.length, itemsIn(on), on.one()!.status.is, on.one()!.merge]).toMatchObject([0, [], 'to-merge', { approvedBy: ['noor'], stops: [] }]);
  // A new commit takes an approval back where the repository says so. The words ask for no more than before.
  pull.verdicts![0]!.state = 'DISMISSED';
  await looked();
  expect(turns).toHaveLength(0);
  // Written otherwise it asks for something.
  Object.assign(pull.verdicts![0]!, { body: `${words} But look at a.txt.`, state: 'APPROVED' });
  await eventually(() => expect(turns).toHaveLength(1));
});

const NOT_DONE = { rule: 'agent', why: 'An agent is not done with what came in.', about: null, isForUser: true };
const byItself = ({ client, one }: On) => client.call(plugin, 'setPulls', { repositoryId: one()!.repositoryId, merge: 'by-itself' });

test('a comment that the agent has not read yet holds up the merge that Puffin does by itself', async () => {
  const on = await turnedOn();
  await byItself(on);
  const read = held('Full'); // What the agent looks at.
  comment('Wait, do not merge yet.');
  await read.isThere;
  approves('LGTM');
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([NOT_DONE]));
  expect(pull.state).toBe('OPEN');
  read.go();
});

test('a watch of its own reads what the list saw before Puffin merges by itself', async () => {
  stop();
  await run(gitWith({ ...paces, watch: { ...paces.watch, short: 600_000, full: 600_000 } })); // By itself it would look much later.
  const { client, repositoryId, chatId } = await watched();
  // Once when the user asked for it, and once as its first look. The next one is far away.
  await eventually(() => expect(github.calls.filter((name) => name === 'Full')).toHaveLength(2));
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true, own: 'nothing', merge: 'by-itself' });
  works(says);
  comment('Wait, do not merge yet.');
  approves('LGTM');
  await eventually(() => expect(client.chat(chatId).items.filter(({ kind }) => kind === 'round')).toHaveLength(1));
  expect(pull.state).toBe('OPEN');
});

test('the same for a watch of its own, and what the user ticked there is worked on all the same', async () => {
  approves('LGTM');
  works(says);
  const { client, chatId } = await watched({ comments: [pull.verdicts![0]!.id] });
  await eventually(() => expect(written()).toHaveLength(1));
  approves('Nice!', 'kim');
  await looked();
  expect([turns.length, client.chat(chatId).items.filter(({ kind }) => kind === 'round').length]).toEqual([1, 1]);
});

test('a comment on a line that comes with the thanks is worked on', async () => {
  const on = await turnedOn('by-itself');
  approves('LGTM');
  thread('Rename this.');
  await eventually(() => expect(commits()).toBe(2));
  expect(turns[0]!.prompt).toContain('Rename this.');
  expect(turns[0]!.prompt).not.toContain('LGTM');
  expect(on.one()).toBeDefined();
});

test.each([['only an answer', says, 'The answer of the agent waits for your yes.'], ['a change', undefined, 'A change of the agent waits for your yes, and is not in it.']] as const)('words that can ask for something are worked on, and the merge is offered beside %s, with that named', async (_, does, why) => {
  const on = await turnedOn();
  if (does) works(does);
  approves('LGTM, great cleanup of the parser');
  const card = await ready(on);
  const { merge, status } = on.one()!;
  const stop = { rule: 'agent', why, about: null, isForUser: true };
  expect([status, merge]).toMatchObject([{ is: 'ready' }, { approvedBy: ['noor'], stops: [stop] }]);
  // No yes to a merge without that.
  expect(await click(on)).toBe('Look at it again, it changed.');
  expect(pull.state).toBe('OPEN');
  expect(await click(on, { over: merge!.stops })).toBe('It was done.');
  await eventually(() => expect(on.client.chat(card.chatId).items.find(({ id }) => id === card.id)).toMatchObject({ state: 'dropped' }));
  await eventually(() => expect(on.client.chat(card.chatId).items.find((item): item is RoundItem => item.kind === 'round')?.state).toBe('stopped'));
  expect(await refusal(answer(on, card))).toContain('already answered');
  expect([commits(), written()]).toEqual([1, []]);
  expect(await wentOut(on.client)).toEqual(['yes: merge']);
});

test('where Puffin merges by itself it waits for the answer of the user first', async () => {
  const on = await turnedOn();
  works(says);
  await on.client.call(plugin, 'setPulls', { repositoryId: on.one()!.repositoryId, merge: 'by-itself' });
  approves('LGTM, great cleanup of the parser');
  const card = await ready(on);
  expect(pull.state).toBe('OPEN');
  await answer(on, card);
  await eventually(() => expect(pull.state).toBe('MERGED'));
  expect(written()).toHaveLength(1);
});

test.each<[string, object]>([['agents are off', { isOn: false }], ['an agent answered it by itself', { isOn: true, own: 'by-itself' }]])('Puffin does not merge by itself over words that can ask for something, and the user can: %s', async (_, settings) => {
  works(says);
  approves('LGTM, but rename the pump');
  pull.verdicts![0]!.at = new Date(Date.now() + 60_000).toISOString(); // After agents were turned on.
  const { client, repositoryId } = await opened();
  await client.call(plugin, 'setPullsForAll', { leavesPart: false });
  await client.call(plugin, 'setPulls', { repositoryId, merge: 'by-itself', ...settings });
  const all = await client.watch(plugin, 'allPulls', {});
  const on: On = { client, one: () => last(all)?.pulls.find(({ source }) => source.number === 7) };
  const stop = { rule: 'comments', why: 'An approval came with words that can ask for something.', about: 'noor', isForUser: true };
  await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, merge: { stops: [stop] } }));
  if ('own' in settings) await eventually(() => expect([written().length, on.one()?.status.is, on.one()?.merge?.stops]).toEqual([1, 'to-merge', [stop]]));
  // Auto merge for this one is no yes to these words either.
  const { commit, base, way, by } = on.one()!.autoMerge!;
  await client.call(plugin, 'setAutoMerge', { url: URL, commit, base, way, by, isOn: true });
  const asks = () => github.calls.filter((name) => name === 'Open').length;
  const before = asks();
  await eventually(() => expect(asks()).toBeGreaterThan(before + 3));
  expect(pull.state).toBe('OPEN');
  expect(await click(on, { over: [stop] })).toBe('It was done.');
});

test.each(['an answer', 'a change'])('a yes to %s that came right before the merge', async (what) => {
  const on = await turnedOn();
  if (what === 'an answer') works(says);
  approves('LGTM, great cleanup of the parser');
  const card = await ready(on);
  const { promise: isOver, resolve: goOn } = Promise.withResolvers<void>();
  github.holds = (name) => (name === 'Open' ? isOver : undefined); // The list does not know it yet.
  Object.assign(pull, { state: 'MERGED', mergedBy: 'noor' });
  await answer(on, card);
  // An answer can go there still. A commit cannot come in any more, so that and its answer do not go.
  if (what === 'an answer') await eventually(() => expect(written()).toHaveLength(1));
  await eventually(() => expect(on.client.chat(card.chatId).items.find((item): item is RoundItem => item.kind === 'round')?.state).toBe(what === 'an answer' ? 'done' : 'stopped'));
  goOn();
  expect([commits(), written().length]).toEqual([1, what === 'an answer' ? 1 : 0]);
});

test('the open card of a watch that the user began ends with the merge too', async () => {
  works(says);
  const { client, chatId } = await watched({ asksFirst: true });
  const all = await client.watch(plugin, 'allPulls', {});
  const on: On = { client, one: () => last(all)?.pulls.find(({ source }) => source.number === 7) };
  approves('LGTM');
  comment('How does it work?');
  const card = await ready(on);
  expect(card.chatId).toBe(chatId);
  expect(await click(on, { over: on.one()!.merge!.stops })).toBe('It was done.');
  await eventually(() => expect(cardIn({ ...on, one: () => ({ chat: { chatId } }) as AnyPull })?.state).toBe('dropped'));
  expect(written()).toEqual([]);
});

test('where GitHub merges it by itself, no commit of an agent goes without a yes, because nobody has to look at it any more', async () => {
  const on = await turnedOn('by-itself');
  works(async (input) => {
    write('a.txt', 'better\n', input.repositories[0].folder);
    await answers(input, {});
    Object.assign(pull, { auto: { by: 'sam', way: 'SQUASH' }, mergeState: 'BLOCKED' }); // Also when it comes in the middle.
  });
  thread('Make it better.');
  await eventually(() => expect(cardIn(on)).toMatchObject({ why: 'ready', state: 'open' }));
  expect(cardIn(on)!.text).toContain('GitHub merges this pull request by itself');
  expect(commits()).toBe(1);
  await answer(on, cardIn(on)!);
  await eventually(() => expect(commits()).toBe(2));
  works(says);
  thread('Why?'); // An answer alone brings nothing in.
  await eventually(() => expect(written()).toHaveLength(2));
  expect(read('a.txt')).toBeDefined();
});
