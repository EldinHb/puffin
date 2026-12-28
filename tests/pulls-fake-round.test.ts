import { expect, test } from 'vitest';
import { fakeGit } from '../src/plugins/git/fake.ts';
import { eventually, firstOf, naming, online, openTrusted, start } from './engine-client.ts';
import { copiesOf, project } from './worktree-client.ts';

// The played GitHub in a project with a real copy, where a whole round can be played.

const plugin = fakeGit(0);

test.each([
  ['yes', 'waits-review', { state: 'done', answers: [{ isResolved: true }] }],
  ['no', 'comments', { state: 'stopped', pushed: null }],
])('a played round goes from the comments to the card, and ends after a %s', async (says, status, end) => {
  await start(0, undefined, undefined, (store, queue) => copiesOf(store, queue), [plugin]);
  const client = await online();
  const projectId = await openTrusted(client, project);
  const { id: repositoryId } = firstOf(client, projectId);
  const lists = await client.watch(plugin, 'allPulls', {});
  const one = () => lists.at(-1)!.pulls.find(({ source }) => source.number === 43)!;
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
  await eventually(() => expect(one().before?.comments).toBe(1));
  await client.call(plugin, 'takeBefore', { url: one().source.url, isYes: true });
  await eventually(() => expect(one().status.is).toBe('ready'));
  const { chatId, itemId } = one().chat!;
  await client.ask('loadChat', { chatId });
  const { items } = client.chat(chatId);
  const card = items.find(({ id }) => id === itemId)!;
  const round = items.find((item) => item.kind === 'round')!;
  expect(round).toMatchObject({ state: 'ready', pushed: null });
  await client.call(plugin, 'answerWatch', { ...naming(card), goOn: says === 'yes', text: null, also: [], commit: round.commit, answers: round.answers.map(({ commentId, text }) => ({ commentId, text })) });
  await eventually(() => expect(one().status.is).toBe(status));
  expect(client.chat(chatId).items.find((item) => item.kind === 'round')).toMatchObject(end);
});
