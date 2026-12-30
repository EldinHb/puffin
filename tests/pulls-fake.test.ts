import { rmSync, writeFileSync } from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import type { AnyPull } from '../src/plugins/git/contract.ts';
import { fakeGit } from '../src/plugins/git/fake.ts';
import { eventually, firstOf, naming, online, openTrusted, folder, start, stop } from './engine-client.ts';

// What the window is built with: the list of all pull requests as the fake plays it.

const plugin = fakeGit(0);
beforeEach(async () => {
  stop();
  await start(0, undefined, undefined, undefined, [plugin]);
});

test('the played list has everybody with the ball, and what the calls change', async () => {
  const client = await online();
  const repositoryId = firstOf(client, await openTrusted(client, folder)).id;
  const values = await client.watch(plugin, 'allPulls', {});
  const now = () => values.at(-1)!;
  const is = (number: number) => now().pulls.find(({ source }) => source.number === number)!.status.is;
  await eventually(() => expect(now().pulls.length).toBeGreaterThan(10));
  expect([now().places[0]!.settings.isOn, is(42), is(39)]).toEqual([false, 'comments', 'asks-review']);
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
  expect([is(42), is(43), is(39)]).toEqual(['works', 'waits-review', 'reviewed']);
  await client.call(plugin, 'pausePulls', { isPaused: true });
  expect([now().isPaused, is(42), is(45), is(39)]).toEqual([true, 'works', 'paused', 'reviewed']); // Who is at work finishes first.
  const { url } = now().pulls.find(({ source }) => source.number === 45)!.source;
  const read = () => client.call(plugin, 'read', { repositoryId, link: url });
  const [first] = (await read()).threads;
  for (const text of ['Yes, it waits.', 'Yes, it waits.']) await client.call(plugin, 'reply', { url, threadId: first!.id, sendId: 'window-0001', text });
  await client.call(plugin, 'solve', { url, threadId: first!.id, isSolved: true });
  const [after] = (await read()).threads;
  expect([after!.said.length - first!.said.length, after!.isSolved]).toEqual([1, true]);
});

test('the played trial counts another rule at once', async () => {
  const client = await online();
  const repositoryId = firstOf(client, await openTrusted(client, folder)).id;
  const values = await client.watch(plugin, 'trial', { repositoryId });
  const now = () => values.at(-1)!;
  await eventually(() => expect(now()).toMatchObject({ people: ['mila', 'noor', 'ravi', 'tom'], others: ['jonas'], counts: { all: 10, would: 5, agreed: 3, missed: 1 }, isProven: false }));
  const missed = now().pulls.find(({ is }) => is === 'missed')!;
  await client.call(plugin, 'setRules', { repositoryId, paths: [missed.neverPath!] });
  expect(now().counts).toEqual({ all: 10, would: 4, agreed: 3, missed: 0 });
});

test('what waits for the user in the played list waits in the Inbox too, where agents are on', async () => {
  const client = await online();
  const repositoryId = firstOf(client, await openTrusted(client, folder)).id;
  const groups = () => (client.state.plugins.find(({ id }) => id === 'git')!.waits ?? []).map(({ group, source }) => [source!.number, group]);
  expect(groups()).toEqual([]);
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
  await eventually(() => expect(groups().sort()).toEqual([[34, 'changed-often'], [36, 'to-merge'], [43, 'before']]));
  await client.call(plugin, 'takeBefore', { url: client.state.plugins.find(({ id }) => id === 'git')!.waits!.find(({ group }) => group === 'before')!.source!.url, isYes: true });
  await eventually(() => expect(groups()).toHaveLength(2));
});

test('in the played list Puffin approves and merges only after that choice, and a yes to a merge names what is merged', async () => {
  const client = await online();
  const repositoryId = firstOf(client, await openTrusted(client, folder)).id;
  const lists = await client.watch(plugin, 'allPulls', {});
  const one = (number: number) => lists.at(-1)!.pulls.find(({ source }) => source.number === number)!;
  const words = (number: number) => one(number).status.is;
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
  await eventually(() => expect([words(36), one(36).merge?.stops, words(39)]).toEqual(['to-merge', [], 'reviewed']));
  await client.call(plugin, 'setPulls', { repositoryId, merge: 'ask', approve: 'by-itself' });
  await eventually(() => expect([words(36), words(39)]).toEqual(['to-merge', 'approved']));
  const { source: { url }, merge } = one(36);
  const { commit, base, way } = merge!;
  expect(merge).toMatchObject({ approvedBy: ['noor'], stops: [] });
  await expect(client.call(plugin, 'mergePull', { url, commit: 'other', base, way })).rejects.toThrow('Look at it again, it changed.');
  await client.call(plugin, 'leaveMerge', { url, commit });
  await eventually(() => expect(words(36)).toBe('left-ready'));
  await client.call(plugin, 'mergePull', { url, commit, base, way });
  await eventually(() => expect(words(36)).toBe('merged'));
  await client.call(plugin, 'setRules', { repositoryId, lines: 50 });
  await eventually(() => expect(lists.at(-1)!.places[0]).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'rules' } }));
  await client.call(plugin, 'setPulls', { repositoryId, approve: 'by-itself' });
  await eventually(() => expect(lists.at(-1)!.places[0]!.wentBack).toBeNull());
});

test('the played review has the change that it speaks of', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.call(plugin, 'startReview', { repositoryId: firstOf(client, projectId).id, projectId, number: 39, agentId: 'fake', modelId: 'fake-large', effortId: null });
  const card = () => client.chat(chatId).items.find((item) => item.kind === 'review');
  await eventually(() => expect(card()).toBeDefined());
  const { commit, files } = await client.call(plugin, 'readChange', naming(card()!));
  expect(card()).toMatchObject({ comments: [], isClean: true });
  expect([commit, files!.map(({ path }) => path)]).toEqual(['39c0ffee', ['src/forecast.ts', 'docs/forecast.md']]);
});

test('the played reviews are one at a time too, and a newer commit gets a new one', async () => {
  const client = await online();
  const projectId = await openTrusted(client, folder);
  const lists = await client.watch(plugin, 'allPulls', {});
  const one = () => lists.at(-1)!.pulls.find(({ source }) => source.number === 38)!;
  const start = () => client.call(plugin, 'startReview', { repositoryId: firstOf(client, projectId).id, projectId, number: 38, agentId: 'fake', modelId: 'fake-large', effortId: null }).then(({ chatId }) => chatId);
  const [chatId, second] = await Promise.all([start(), start()]);
  expect(second).toBe(chatId);
  await eventually(() => expect(one()).toMatchObject({ status: { is: 'reviewed', comments: 2 }, chat: { chatId } }));
  expect(await start()).toBe(chatId);
  writeFileSync('github-newer', '');
  try {
    await eventually(() => expect(one().isOfEarlier).toBe(true));
    const next = await start();
    expect(next).not.toBe(chatId);
    await eventually(() => expect(one()).toMatchObject({ status: { is: 'reviewed' }, chat: { chatId: next } }));
    expect(client.chat(chatId).items.find((item) => item.kind === 'review')).toMatchObject({ state: 'dropped' });
  } finally {
    rmSync('github-newer');
  }
});

const pullIn = (values: { pulls: AnyPull[] }[], number: number) => values.at(-1)!.pulls.find(({ source }) => source.number === number)!;
test('auto merge as the window needs it: with GitHub, with Puffin, not possible, and turned on on the website', async () => {
  const client = await online();
  await openTrusted(client, folder);
  const values = await client.watch(plugin, 'allPulls', {});
  await eventually(() => expect(values.at(-1)!.pulls.length).toBeGreaterThan(10));
  const is = (number: number) => pullIn(values, number).autoMerge!;
  const set = (number: number, isOn: boolean, more = {}) => {
    const { commit, base, way, by } = is(number);
    return client.call(plugin, 'setAutoMerge', { url: pullIn(values, number).source.url, commit, base, way, by, isOn, ...more });
  };
  expect([is(37), is(43), is(48), is(36)]).toMatchObject([{ isOn: false, by: 'github', not: null }, { isOn: false, by: 'puffin', not: null }, { not: 'The repository does not allow you to merge it.' }, { not: 'Nothing is in the way, so you can merge it now.' }]);
  expect(pullIn(values, 38)).not.toHaveProperty('autoMerge'); // Of somebody else.
  await expect(set(37, true, { commit: 'other' })).rejects.toThrow('Look at it again');
  await expect(set(48, true)).rejects.toThrow('does not allow');
  await set(37, true);
  await set(43, true);
  expect([is(37), is(43)]).toMatchObject([{ isOn: true, by: 'github', who: 'sam' }, { isOn: true, by: 'puffin', who: null }]);
  await set(37, false, { commit: 'other' });
  await set(43, false);
  expect([is(37).isOn, is(43).isOn]).toEqual([false, false]);
  expect((await client.ask('listDone', {})).all.map(({ what }) => what)).toEqual(['no-auto-merge', 'auto-merge']);
  // Where the project merges by itself it is on, until the user turns it off for this one. One that nothing holds up merges at once.
  const { repositoryId } = pullIn(values, 36);
  const other = values.at(-1)!.pulls.find(({ source, autoMerge, ...one }) => one.repositoryId === repositoryId && ![37, 43].includes(source.number) && autoMerge?.by === 'puffin' && autoMerge.not === null)!.source.number;
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true, merge: 'by-itself' });
  await eventually(() => expect(is(other)).toMatchObject({ isOn: true, by: 'puffin' }));
  await set(other, false);
  await eventually(() => expect(is(other)).toMatchObject({ isOn: false }));
  expect(is(43).isOn).toBe(false); // It was turned off before the project chose this.

});

test('what a plugin says while the engine closes is not heard, and reads nothing that is closed', async () => {
  let host: Parameters<typeof plugin.start>[0] | undefined;
  stop();
  await start(0, undefined, undefined, undefined, [{ ...plugin, start: (given) => plugin.start((host = given)) }]);
  await online();
  stop(); // The database closes at once, and the plugins stop after that.
  expect(() => host!.changed()).not.toThrow();
  await start(0, undefined, undefined, undefined, [plugin]); // Or the end of the test closes it twice.
});
