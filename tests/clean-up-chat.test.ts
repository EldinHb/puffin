import { expect, test } from 'vitest';
import { naming } from './engine-client.ts';
import { accept, begin, git, result } from './worktree-client.ts';

// Old branches that go while a chat still stands on one of them, with a whole engine and real git.

test('a chat goes on after the branch that it works on was merged and removed', async () => {
  const chat = await begin('echo warm > warm.txt');
  await accept(chat, { newBranch: 'fix/warm' });
  git('merge', '-q', 'fix/warm');
  const { client, chatId, say } = chat;
  const { repositoryId } = result(chat).repositories[0]!;

  const { branches, remote } = await client.ask('loadOldBranches', { repositoryId });
  expect(remote).toBeNull();
  const row = branches.find(({ name }) => name === 'fix/warm')!;
  expect(row.here).toMatchObject({ isIn: true, stays: null });
  const removed = await client.ask('removeBranches', { repositoryId, address: null, branches: [{ name: row.name, here: { commit: row.here!.commit, isIn: true }, there: null }] });
  expect(removed.branches).toMatchObject([{ here: 'removed', problem: null }]);
  expect(git('for-each-ref', '--format=%(refname:short)', 'refs/heads')).toBe('main');

  await say('echo more > more.txt');
  expect(client.chat(chatId).turns.at(-1)).toMatchObject({ state: 'done', problem: null });
  // Accept says that the branch is gone and changes nothing. A new one takes the work, as the card asks for it: with what it builds on.
  await accept(chat);
  expect(result(chat)).toMatchObject({ state: 'open', problem: { code: 'cannot-accept', message: 'The branch fix/warm is not there any more. Nothing was changed.' } });
  expect(await client.request('acceptResult', { ...naming(result(chat)), newBranch: 'fix/more', buildsOn: ['fix/warm'] })).toMatchObject({ ok: true });
  expect(result(chat)).toMatchObject({ state: 'accepted', problem: null });
  expect(git('log', '--format=%s', 'main..fix/more')).toBe('echo more > more.txt');
});

test('after a squash the commits of the removed branch stay out of a new one, by way of the default branch', async () => {
  const chat = await begin('echo warm > warm.txt');
  await accept(chat, { newBranch: 'fix/warm' });
  git('merge', '-q', '--squash', 'fix/warm');
  git('commit', '-qm', 'warm, squashed');
  const { client, chatId, say } = chat;
  const { repositoryId } = result(chat).repositories[0]!;
  const row = (await client.ask('loadOldBranches', { repositoryId })).branches.find(({ name }) => name === 'fix/warm')!;
  const removed = await client.ask('removeBranches', { repositoryId, address: null, branches: [{ name: row.name, here: { commit: row.here!.commit, isIn: true }, there: null }] });
  expect(removed.branches).toMatchObject([{ here: 'removed', kept: [expect.stringContaining('refs/puffin/removed/')], problem: null }]);

  await say('echo more > more.txt');
  await client.ask('chooseBranch', { chatId, places: [{ repositoryId, branch: 'main' }] });
  await accept(chat, { newBranch: 'fix/more' });
  expect(result(chat)).toMatchObject({ state: 'accepted', problem: null });
  expect(git('log', '--format=%s', 'main..fix/more')).toBe('echo more > more.txt');
});

test('work that was not accepted yet when its merged branch went can still be accepted', async () => {
  const chat = await begin('echo warm > warm.txt');
  await accept(chat, { newBranch: 'fix/warm' });
  git('merge', '-q', 'fix/warm');
  const { client, say } = chat;
  await say('echo more > more.txt');
  const { repositoryId } = result(chat).repositories[0]!;
  const row = (await client.ask('loadOldBranches', { repositoryId })).branches.find(({ name }) => name === 'fix/warm')!;
  const removed = await client.ask('removeBranches', { repositoryId, address: null, branches: [{ name: row.name, here: { commit: row.here!.commit, isIn: true }, there: null }] });
  expect(removed.branches).toMatchObject([{ here: 'removed', problem: null }]);

  await accept(chat);
  expect(result(chat)).toMatchObject({ state: 'open', problem: { code: 'cannot-accept' } });
  expect(await client.request('acceptResult', { ...naming(result(chat)), newBranch: 'fix/more', buildsOn: ['fix/warm'] })).toMatchObject({ ok: true });
  expect(git('show', 'fix/more:more.txt')).toBe('more');
});
