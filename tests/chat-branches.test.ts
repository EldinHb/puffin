import { expect, test } from 'vitest';
import type { ChatRepository, ResultItem } from '../src/protocol/index.ts';
import { plugin as git } from './github-client.ts';
import { eventually, naming, online, openTrusted, start, startChat, TestClient, until, folder } from './engine-client.ts';

// The branches of a chat as a window gets them, with the fake agent and its copies.

const resultIn = (client: TestClient, chatId: string) => client.chat(chatId).items.findLast((item): item is ResultItem => item.kind === 'result')!;

async function accepted(text: string) {
  await start();
  const client = await online();
  await openTrusted(client, folder);
  const chatId = await startChat(client, `A job ${text}`);
  await until(client, chatId, 'Ready to accept');
  await client.ask('acceptResult', { ...naming(resultIn(client, chatId)), newBranch: 'fix/one' });
  return { client, chatId, repositoryId: client.chat(chatId).chat.repositories[0]!.repositoryId };
}
async function withPull(text: string) {
  const at = await accepted(text);
  await at.client.call(git, 'draftPulls', naming(resultIn(at.client, at.chatId)));
  await until(at.client, at.chatId, 'Pull request to open');
  const item = at.client.chat(at.chatId).items.at(-1)!;
  if (item.kind !== 'pull-request') throw new Error('No draft.');
  await at.client.call(git, 'openPulls', { ...naming(item), drafts: item.drafts.map(({ repositoryId, title, text }) => ({ repositoryId, title, text, isDraft: false })) });
  return at;
}
const recorded = (client: TestClient, chatId: string): ChatRepository['branches'] => client.chat(chatId).chat.repositories[0]!.branches;
const listed = async (client: TestClient, chatId: string, looks = true) => (await client.ask('loadBranches', { chatId, looks })).repositories[0]!;

test('the record of each chat has its branches, with the last change and the pull request as it was seen last', async () => {
  const { client, chatId } = await withPull('with a merged pull');
  expect(recorded(client, chatId)).toMatchObject([{ name: 'fix/one', base: 'main', last: { title: expect.any(String) as string, at: expect.any(Number) as number }, pull: { number: 50 } }]);
  expect((await listed(client, chatId, false)).branches[0]).toMatchObject({ name: 'fix/one', isOfChat: true, pull: { state: 'unknown' } });
  expect((await listed(client, chatId)).branches[0]).toMatchObject({ pull: { state: 'merged' } });
  expect(recorded(client, chatId)![0]!.pull).toMatchObject({ number: 50, wasMerged: true, endedAt: expect.any(Number) as number, seenAt: expect.any(Number) as number });
  expect((await listed(client, chatId, false)).branches[0]).toMatchObject({ pull: { state: 'merged' } });
  await eventually(() => expect(client.messages).toContainEqual({ type: 'branches', chatId }));
});

test('newer commits come in on a click, and a pull request can come from any branch', async () => {
  const { client, chatId, repositoryId } = await accepted('whose remote moved');
  expect((await listed(client, chatId)).branches[0]).toMatchObject({ state: 'behind' });
  expect(await client.ask('getNewerCommits', { chatId, repositoryId, branch: 'fix/one' })).toEqual({ count: 2 });
  expect((await listed(client, chatId)).branches[0]).toMatchObject({ state: 'here' });
  await client.call(git, 'draftBranchPulls', { chatId, places: [{ repositoryId, branch: 'fix/one' }] });
  await until(client, chatId, 'Pull request to open');
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ kind: 'pull-request', drafts: [{ branch: 'fix/one', commits: { count: 2 } }] });
});

test('the chat stands on another branch after a choice, and a new branch says on what it builds', async () => {
  const { client, chatId, repositoryId } = await accepted('of the garden');
  await client.ask('sendMessage', { chatId, text: 'go on' });
  await until(client, chatId, 'Ready to accept');
  const id = naming(resultIn(client, chatId));
  expect(await client.request('acceptResult', { ...id, newBranch: 'fix/two' })).toMatchObject({ ok: false, problem: { code: 'invalid' } });
  expect(await client.ask('chooseBranch', { chatId, places: [{ repositoryId, branch: null }] })).toEqual({ buildsOn: [] });
  expect(client.chat(chatId).chat.repositories[0]!.worktree!.target).toBe('main');
  await client.ask('acceptResult', { ...id, newBranch: 'fix/two' });
  expect(recorded(client, chatId)!.map(({ name, base }) => [name, base])).toEqual([['fix/one', 'main'], ['fix/two', 'main']]);
});

test('a branch that is merged without a pull request takes no more work, and a pull request that somebody made by hand is offered', async () => {
  const { client, chatId } = await accepted('merged locally');
  expect((await listed(client, chatId)).branches[0]).toMatchObject({ name: 'fix/one', isMerged: true });
  await client.ask('sendMessage', { chatId, text: 'go on' });
  await until(client, chatId, 'Ready to accept');
  expect(await client.request('acceptResult', naming(resultIn(client, chatId)))).toMatchObject({ problem: { code: 'cannot-accept', message: expect.stringContaining('merged into the default branch') as string } });
  const other = await accepted('with one by hand');
  expect((await listed(other.client, other.chatId)).branches[0]).toMatchObject({ pull: { number: 50, state: 'open' }, toPush: { count: 1 } });
  await expect(other.client.call(git, 'draftPulls', naming(resultIn(other.client, other.chatId)))).rejects.toThrow('is open already');
});

test('work that builds on the branch is said, and nothing changes', async () => {
  const { client, chatId, repositoryId } = await accepted('that builds on it');
  expect(await client.ask('chooseBranch', { chatId, places: [{ repositoryId, branch: 'main' }] })).toEqual({ buildsOn: ['fix/one'] });
  expect(client.chat(chatId).chat.repositories[0]!.worktree!.target).toBe('fix/one');
});

test('a window shows all that a branch changes, also after a merge, and only for branches of the chat', async () => {
  const { client, chatId, repositoryId } = await accepted('with a picture and a merged pull');
  const at = { chatId, repositoryId, branch: 'fix/one' };
  const { base, commit, files } = await client.ask('loadBranchChanges', at);
  expect([base, files.length > 3]).toEqual(['main', true]);
  expect(await client.ask('loadBranchDiff', { ...at, commit, path: files[0]!.path })).toMatchObject({ omitted: null, before: expect.any(String) as string });
  expect(await client.ask('loadBranchDiff', { ...at, commit, path: 'assets/tomato.png' })).toMatchObject({ omitted: 'binary' });
  expect(await client.request('loadBranchDiff', { ...at, commit, path: '../secret' })).toMatchObject({ problem: { code: 'not-found' } });
  expect(await client.request('loadBranchChanges', { ...at, branch: 'main' })).toMatchObject({ problem: { code: 'not-found' } });
});
