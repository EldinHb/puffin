import { rmSync, writeFileSync } from 'node:fs';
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

test.each(['merge', 'answer'])('one that is approved with words has an answer that waits, and the merge is offered beside it: %s', async (first) => {
  writeFileSync('github-approved-words', '');
  try {
    await start(0, undefined, undefined, (store, queue) => copiesOf(store, queue), [plugin]);
    const client = await online();
    const { id: repositoryId } = firstOf(client, await openTrusted(client, project));
    const lists = await client.watch(plugin, 'allPulls', {});
    const one = () => lists.at(-1)!.pulls.find(({ source }) => source.number === 52)!;
    await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
    await eventually(() => expect(one()).toMatchObject({ status: { is: 'ready' }, review: 'approved', merge: { stops: [{ rule: 'agent', isForUser: true }] }, autoMerge: { isOn: false, by: 'puffin', not: null } }));
    const { source: { url }, merge, chat } = one();
    await client.ask('loadChat', { chatId: chat!.chatId });
    const card = client.chat(chat!.chatId).items.find(({ id }) => id === chat!.itemId)!;
    const round = client.chat(chat!.chatId).items.find((item) => item.kind === 'round')!;
    if (first === 'answer') {
      await client.call(plugin, 'answerWatch', { ...naming(card), goOn: true, text: null, also: [], commit: round.commit, answers: round.answers.map(({ commentId, text }) => ({ commentId, text })) });
      await eventually(() => expect(one()).toMatchObject({ status: { is: 'to-merge' }, merge: { stops: [] } }));
    }
    const { commit, base, way } = merge!;
    await client.call(plugin, 'mergePull', { url, commit, base, way, ...(first === 'merge' && { over: merge!.stops }) });
    await eventually(() => expect(one().status.is).toBe('merged'));
    if (first === 'merge') await eventually(() => expect(client.chat(card.chatId).items.filter(({ kind }) => kind === 'watch' || kind === 'round')).toMatchObject([{ state: 'stopped' }, { state: 'dropped' }]));
    expect(one()).not.toHaveProperty('autoMerge');
  } finally {
    rmSync('github-approved-words');
  }
});
