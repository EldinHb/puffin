import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { eventually, folder, stop, type TestClient } from './engine-client.ts';
import { doneOf, wentOut } from './went-out.ts';
import { again, answerCard, answers, asked, cards, commits, ended, fixes, github, namedIn, plugin, pull, pushByOther, repo, rounds, thread, turns, watched, works, written } from './watch-client.ts';
import { gitIn } from './worktree-client.ts';

// A watch of its own for which the user chose "Prepare, then ask me": nothing goes out without a yes to exactly that.

/** Long enough for several looks. */
const looks = () => sleep(600);
/** All that others could see of it. */
const out = () => [commits(), written(), github.resolved, pull.requests ?? []];
const NOTHING = [1, [], [], []];

/** Changes what the engine stored of the watch, while it is off. */
function store(change: string) {
  stop();
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  const { changes } = db.prepare(`update setting set value = ${change} where name like '%watching:%'`).run();
  db.close();
  expect(changes).toBe(1);
}

async function ready(more: object = {}) {
  const { client, chatId } = await watched({ asksFirst: true, ...more });
  thread('Make it better.');
  return { client, chatId, card: await asked(client, chatId, 'ready') };
}

test('nothing is pushed, answered or solved before the yes, also after a restart, and then exactly what was shown', async () => {
  const { client, chatId, card } = await ready();
  expect(rounds(client, chatId)[0]).toMatchObject({ state: 'ready', files: [{ path: 'a.txt' }], pushed: null, answers: [{ text: 'I changed it.', url: null }] });
  expect(card.text).toBe('The work and the answers are there. Nothing goes out before you say yes.');
  expect((await client.watch(plugin, 'watches', {})).at(-1)!.watches).toMatchObject([{ asksFirst: true, state: 'needs-you' }]);
  await looks();
  expect(out()).toEqual(NOTHING);
  stop();
  const now = await again(chatId);
  await looks();
  expect(out()).toEqual(NOTHING);
  expect(await wentOut(now)).toEqual([]);

  const { commit } = namedIn(now, card)!;
  await answerCard(now, card);
  await ended(now, chatId);
  expect(out()).toEqual([2, ['I changed it.\n\nWritten by an AI agent.'], [expect.any(String)], ['noor']]);
  expect(gitIn(repo.git, 'rev-parse', 'warm')).toBe(commit);
  expect(await wentOut(now, 'Make it better', 'I changed it')).toEqual(['yes: push', 'yes: answer', 'yes: solve', 'yes: ask-review']);
  expect((await doneOf(now))[0]!.facts[0]).toBe('You said yes to it.');
  // The next round asks again.
  works((input) => answers(input, { kind: 'answer', text: 'It is so.' }));
  thread('And this.');
  await asked(now, chatId, 'ready');
  await looks();
  expect(out().slice(0, 2)).toEqual([2, ['I changed it.\n\nWritten by an AI agent.']]);
});

test('without a choice it asks first', async () => {
  const { client, chatId } = await watched({ asksFirst: undefined });
  thread('Do it.');
  await asked(client, chatId, 'ready');
  await looks();
  expect(out()).toEqual(NOTHING);
});

test('a yes sends the answers as the user left them, and one for something else sends nothing', async () => {
  works(async (input, events) => {
    await fixes(input, events);
    if (input.prompt?.includes('Comment 2')) await answers(input, { comment: 2 });
  });
  const { client, chatId } = await watched({ asksFirst: true });
  thread('Make it better.');
  thread('Why this way?');
  const card = await asked(client, chatId, 'ready');
  const { commit, answers: all } = namedIn(client, card)!;
  expect(all).toHaveLength(2);
  for (const wrong of [{ commit: null, answers: all }, { commit: 'other', answers: all }, { commit, answers: all.slice(1) }]) {
    await expect(client.call(plugin, 'answerWatch', { chatId, turnId: card.turnId, itemId: card.id, goOn: true, text: null, also: [], ...wrong })).rejects.toThrow('Look at it again, it changed.');
  }
  await looks();
  expect(out()).toEqual(NOTHING);
  await answerCard(client, card, { answers: [{ commentId: all[0]!.commentId, text: 'My own words.' }, { commentId: all[1]!.commentId, text: null }] });
  await ended(client, chatId);
  expect([commits(), written()]).toEqual([2, ['My own words.\n\nWritten by an AI agent.']]);
  await looks();
  expect(turns).toHaveLength(1); // The one without an answer does not come back.
});

test('with words for the agent it works again, and asks again', async () => {
  const { client, chatId, card } = await ready();
  works((input) => answers(input, { text: 'Now with a test.' }));
  await answerCard(client, card, { text: 'Add a test.' });
  await eventually(() => expect(rounds(client, chatId)[0]).toMatchObject({ state: 'ready', answers: [{ text: 'Now with a test.' }] }));
  const next = await asked(client, chatId, 'ready');
  expect([next.id === card.id, turns.length, turns[1]!.prompt?.includes('Add a test.')]).toEqual([false, 2, true]);
  await looks();
  expect(out()).toEqual(NOTHING);
  await answerCard(client, next);
  await ended(client, chatId);
  expect(written()).toEqual(['Now with a test.\n\nWritten by an AI agent.']);
});

test('“Send nothing” leaves that round, and the watch goes on with what comes later', async () => {
  const { client, chatId, card } = await ready();
  await answerCard(client, card, { goOn: false });
  await eventually(() => expect(rounds(client, chatId)[0]).toMatchObject({ state: 'stopped', pushed: null }));
  await looks();
  expect([out(), turns.length, cards(client, chatId).map(({ state }) => state)]).toEqual([NOTHING, 1, ['done']]);
  expect((await client.watch(plugin, 'watches', {})).at(-1)!.watches).toMatchObject([{ state: 'watching', rounds: 1 }]);
  thread('Something else.');
  await asked(client, chatId, 'ready');
  expect(turns.at(-1)!.prompt).not.toContain('Make it better.');
  expect(rounds(client, chatId).map(({ round }) => round)).toEqual([1, 2]);
  expect(out()).toEqual(NOTHING);
});

test('a comment that the user answered before the yes gets no second answer', async () => {
  const { client, chatId, card } = await ready();
  pull.threads![0]!.comments.push({ id: 'mine', author: 'sam', body: 'I did this myself.' });
  await answerCard(client, card);
  await ended(client, chatId);
  expect([written(), github.resolved]).toEqual([[], []]);
});

test('a push of somebody else before the yes: the work is done again on that, and it asks again', async () => {
  const { client, chatId, card } = await ready();
  pushByOther();
  await answerCard(client, card);
  await eventually(() => expect(turns).toHaveLength(2));
  const next = await asked(client, chatId, 'ready');
  await looks();
  expect(out()).toEqual([2, [], [], []]);
  await answerCard(client, next);
  await ended(client, chatId);
  expect([commits(), written().length]).toEqual([3, 1]);
});

test('a pull request that is merged before the yes gets nothing', async () => {
  const { client, chatId, card } = await ready();
  pull.state = 'MERGED';
  await answerCard(client, card);
  await eventually(() => expect(rounds(client, chatId)[0]).toMatchObject({ state: 'stopped' }));
  expect(out()).toEqual(NOTHING);
});

test('what is about to go without a yes in the record asks first', async () => {
  const { chatId } = await ready();
  store(`json_set(value, '$.round.phase', 'sending', '$.card', null)`);
  const now = await again(chatId);
  await eventually(() => expect(cards(now, chatId)).toHaveLength(2));
  await looks();
  expect(out()).toEqual(NOTHING);
});

test('a watch of an earlier version keeps going by itself', async () => {
  const { chatId } = await watched({ asksFirst: true });
  store(`json_remove(value, '$.asksFirst')`);
  const now: TestClient = await again(chatId);
  thread('Make it better.');
  await ended(now, chatId);
  expect([commits(), written().length, cards(now, chatId)]).toEqual([2, 1, []]);
  expect(await wentOut(now)).toEqual(['itself: push', 'itself: answer', 'itself: solve', 'itself: ask-review']);
});
