import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { AnyPull } from '../src/plugins/git/contract.ts';
import type { ReviewItem } from '../src/protocol/index.ts';
import { eventually, naming, stop, type TestClient } from './engine-client.ts';
import { agentIds, AT, callTool, connected, github, inputs, last, opened, plugin, refusal, repo, run, works } from './github-client.ts';
import type { Pull } from './github.ts';
import { gitIn, home, write } from './worktree-client.ts';

// A review that the user starts from the tab of a pull request, with agents off there: one at a time, because each could be posted.

const other = () => join(home, 'other');
function commit(pull: Pull, text: string) {
  write('a.txt', `${text}\n`, other());
  gitIn(other(), 'commit', '-qam', text);
  gitIn(other(), 'push', '-q', 'origin', `HEAD:refs/pull/${pull.number}/head`);
  pull.headOid = gitIn(other(), 'rev-parse', 'HEAD');
}
function theirs(): Pull {
  gitIn(home, 'clone', '-q', repo.git, other());
  const pull: Pull = { number: 38, title: 'Glass', body: '', state: 'OPEN', head: 'glass', headOid: '', base: 'main', from: AT, draft: false, author: 'noor', asked: ['sam'], reviews: [] };
  commit(pull, 'glass');
  repo.pulls.push(pull);
  return pull;
}
const says = (text: string) => works((input) => callTool(input, 'propose_review', { text, comments: [] }));
const reviews = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is ReviewItem => item.kind === 'review');
const waiting = async (client: TestClient, chatId: string) => {
  await eventually(() => expect(reviews(client, chatId).at(-1)?.state).toBe('open'));
  return reviews(client, chatId).at(-1)!;
};
const post = (client: TestClient, item: ReviewItem) => client.call(plugin, 'postReview', { ...naming(item), says: 'comment', commit: item.commit ?? null, text: item.text, comments: [] });

async function begun() {
  const pull = theirs();
  says('Nice.');
  const { client, projectId, repositoryId } = await opened();
  const lists = await client.watch(plugin, 'allPulls', {});
  const start = (by = client) => by.call(plugin, 'startReview', { repositoryId, projectId, number: 38, ...agentIds }).then(({ chatId }) => chatId);
  const seen = (more: Partial<AnyPull>) => eventually(() => expect(last(lists)?.pulls.find(({ source }) => source.number === 38)).toMatchObject(more));
  return { pull, client, start, seen };
}

test('two quick clicks and two windows get the same review, while it is written and while it waits, and the list says so', async () => {
  const { client, start, seen } = await begun();
  let go = () => {};
  const isOver = new Promise<void>((over) => (go = over));
  works(async (input) => {
    await isOver;
    await callTool(input, 'propose_review', { text: 'Nice.', comments: [] });
  });
  const second = await connected();
  const [chatId, ...others] = await Promise.all([start(), start(), start(second)]);
  expect(others).toEqual([chatId, chatId]);
  await seen({ status: { is: 'reviews' }, chat: { chatId: chatId, turnId: null, itemId: null } });
  expect(await start(second)).toBe(chatId);
  go();
  const item = await waiting(client, chatId);
  await seen({ status: { is: 'reviewed', comments: 0, hasRemark: true }, chat: { chatId: chatId, turnId: item.turnId, itemId: item.id } });
  expect(await start()).toBe(chatId);
  github.fail(/Short/, 'away', 1);
  expect(await start()).toBe(chatId); // Without GitHub it can still be looked at.
  expect([inputs.length, client.state.chats.size]).toEqual([1, 1]);
});

test('it is still the same one after a restart', async () => {
  const { client, start } = await begun();
  const chatId = await start();
  await waiting(client, chatId);
  stop();
  await run();
  const now = await connected();
  expect([await start(now), inputs.length]).toEqual([chatId, 1]);
});

test.each(['posted', 'put away', 'removed'] as const)('after it was %s a new one can start', async (how) => {
  const { client, start, seen } = await begun();
  const chatId = await start();
  const item = await waiting(client, chatId);
  if (how === 'posted') await post(client, item);
  else if (how === 'put away') await client.call(plugin, 'drop', naming(item));
  else await client.ask('removeChat', { chatId });
  await seen({ status: { is: how === 'posted' ? 'posted' : 'asks-review' } });
  const next = await start();
  expect(next).not.toBe(chatId);
  await waiting(client, next);
  expect(inputs).toHaveLength(2);
});

test('an agent that ended without a review does not stand in the way of another', async () => {
  const { client, start, seen } = await begun();
  works(() => {});
  const chatId = await start();
  await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('done'));
  await seen({ status: { is: 'asks-review' } });
  expect(await start()).not.toBe(chatId);
});

test('after a newer commit the list says so, a new one starts, and the one before cannot be posted any more', async () => {
  const { pull, client, start, seen } = await begun();
  const chatId = await start();
  const item = await waiting(client, chatId);
  commit(pull, 'more glass');
  await seen({ status: { is: 'reviewed', comments: 0, hasRemark: true }, isOfEarlier: true });
  says('Better.');
  const next = await start();
  expect(next).not.toBe(chatId);
  const now = await waiting(client, next);
  expect([now.commit, reviews(client, chatId)[0]!.state]).toEqual([pull.headOid, 'dropped']);
  expect(await refusal(post(client, item))).toBe('This was already answered.');
  await seen({ chat: { chatId: next, turnId: now.turnId, itemId: now.id } });
  // Its agent can be asked something, and proposes nothing beside the new one.
  let refused = '';
  works(async (input) => (refused = await refusal(callTool(input, 'propose_review', { text: 'Again.', comments: [] }))));
  await client.ask('sendMessage', { chatId, text: 'Look again' });
  await eventually(() => expect(refused).toContain('started a newer review'));
  await post(client, now);
  expect(pull.reviews).toHaveLength(1);
});

test('one that is still written when a newer commit comes is stopped for the new one', async () => {
  const { pull, client, start } = await begun();
  works((input) => new Promise<void>((over) => input.signal.addEventListener('abort', () => over())));
  const chatId = await start();
  await eventually(() => expect(inputs).toHaveLength(1));
  commit(pull, 'more glass');
  says('Better.');
  const next = await start();
  await waiting(client, next);
  await eventually(() => expect(client.chat(chatId).turns.at(-1)!.state).toBe('stopped'));
  expect(reviews(client, chatId)).toEqual([]);
});

test('without comments, it says whether the agent found all of it fine', async () => {
  const { client, start, seen } = await begun();
  const first = await start();
  const item = await waiting(client, first);
  expect(item.isClean).toBe(false);
  await seen({ status: { is: 'reviewed', comments: 0, hasRemark: true } });
  await client.call(plugin, 'drop', naming(item));
  works((input) => callTool(input, 'propose_review', { text: 'All of it is fine.', comments: [], isFine: true }));
  expect((await waiting(client, await start())).isClean).toBe(true);
  await seen({ status: { is: 'reviewed', comments: 0 } });
});
