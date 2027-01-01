import { describe, expect, test } from 'vitest';
import type { AnyPull, Thread } from '../src/plugins/git/contract.ts';
import { byGitHub } from '../src/plugins/git/all-pulls.ts';
import type { Facts } from '../src/plugins/git/pull-facts.ts';
import { eventually, openTrusted, stop } from './engine-client.ts';
import type { Pull } from './github.ts';
import { AT, connected, github, last, opened, plugin, refusal, repo, run, second } from './github-client.ts';
import { git, project } from './worktree-client.ts';
import { doneOf, wentOut } from './went-out.ts';

// The list of all pull requests, what the user does in a thread by hand, and the pause.

const pull = (number: number, more: Partial<Pull> = {}): Pull => {
  const made: Pull = { number, title: `Pull ${number}`, body: '', state: 'OPEN', head: `b${number}`, headOid: 'a'.repeat(40), base: 'main', from: AT, draft: false, author: 'noor', reviews: [], ...more };
  repo.pulls.push(made);
  return made;
};
const URL = `https://github.com/${AT}/pull/`;
const thread = (id: string, resolved = false) => ({ id, resolved, path: 'a.txt', line: 1, comments: [{ id: `r${id.replace(/\D/g, '')}`, author: 'noor', body: 'Why?' }] });

const facts: Facts = {
  repository: AT, number: 1, url: '', title: '', author: { login: 'sam', isBot: false }, isMine: true, isDraft: false, createdAt: 0, updatedAt: 0, branch: 'b', base: 'main', trunk: 'main', deletesBranch: false, head: 'c', from: AT, lines: { added: 1, removed: 1 }, files: 1,
  review: 'none', checks: 'none', hasRun: false, checkCounts: { passed: 0, running: 0, failed: 0 }, needsReview: false, failedChecks: '', openThreads: 0, hasMoreThreads: false, asked: [], asksYou: false, yours: null, verdicts: [], hasMoreVerdicts: false, mergesItself: false, auto: null,
};
test.each<[string, Partial<Facts>, string]>([
  ['a draft', { isDraft: true, openThreads: 2 }, 'draft'],
  ['open threads', { openThreads: 2, checks: 'failed' }, 'comments'],
  ['changes asked', { review: 'changes-asked', verdicts: [{ login: 'noor', isBot: false, isYes: false, canWrite: true, commit: 'c', at: 0 }] }, 'changes-asked'],
  ['changes asked, and a new look too', { review: 'changes-asked', asked: ['noor'] }, 'waits-review'],
  ['a failed check', { checks: 'failed', review: 'approved' }, 'check-failed'],
  ['checks that run', { checks: 'running', review: 'approved' }, 'checks'],
  ['approved', { review: 'approved', checks: 'passed' }, 'to-merge'],
  ['nothing yet', {}, 'waits-review'],
  ['of someone else, who asks you', { isMine: false, asksYou: true }, 'asks-review'],
  ['of someone else', { isMine: false, openThreads: 3, checks: 'failed' }, 'others'],
  ['you reviewed it today', { isMine: false, yours: { is: 'comment', commit: 'c', at: Date.now(), url: '', isByItself: false } }, 'posted'],
  ['Puffin approved it today', { isMine: false, yours: { is: 'approved', commit: 'c', at: Date.now(), url: '', isByItself: true } }, 'approved'],
  ['new commits after Puffin approved it', { isMine: false, asksYou: true, yours: { is: 'approved', commit: 'b', at: 0, url: '', isByItself: true } }, 'changed-after'],
  ['you reviewed it long ago', { isMine: false, yours: { is: 'comment', commit: 'c', at: 0, url: '', isByItself: false } }, 'others'],
])('without an agent the ball is by what GitHub says: %s', (_, more, is) => {
  expect(byGitHub({ ...facts, ...more }).is).toBe(is);
});

const listed = async (more: object = {}) => {
  const { client, repositoryId } = await opened();
  const values = await client.watch(plugin, 'allPulls', {});
  const now = () => last(values)!;
  const of = (number: number): AnyPull | undefined => now().pulls.find(({ source }) => source.number === number);
  await eventually(() => expect(now().places[0]?.lookedAt).toBeTruthy());
  return { client, repositoryId, values, now, of, ...more };
};

test('all pull requests of all repositories are in one list, and it follows what happens', async () => {
  pull(1, { author: 'sam', checks: 'SUCCESS', asked: ['ravi'] });
  pull(2, { asked: ['sam'] });
  pull(3, { asked: ['@garden'] }); // A team of the user.
  const { folder, shed } = second();
  shed.pulls.push({ ...pull(9, { from: 'garden/shed', draft: true, author: 'kim' }) });
  repo.pulls.pop();
  const { client, now, of } = await listed();
  await openTrusted(client, folder);
  await eventually(() => expect(now().pulls).toHaveLength(4));
  expect(now().places.map(({ repository, login, wrong }) => [repository, login, wrong])).toEqual([[AT, 'sam', null], ['garden/shed', 'sam', null]]);
  expect([of(1), of(2), of(3), of(9)].map((one) => one?.status)).toEqual([{ is: 'waits-review', who: ['ravi'] }, { is: 'asks-review' }, { is: 'asks-review' }, { is: 'draft' }]);
  expect(of(1)).toMatchObject({ isMine: true, checks: 'passed', own: { does: 'prepare', isChosen: false }, lines: { added: 3, removed: 1 }, files: 2, chat: null });
  repo.pulls[0]!.threads = [thread('T1')];
  repo.pulls[1]!.state = 'MERGED';
  await eventually(() => expect([of(1)!.status, of(2)!.status]).toEqual([{ is: 'comments', comments: 1 }, { is: 'merged' }]));
  expect(of(2)!.state).toBe('merged');
});

test('two folders of one repository show its pull requests once', async () => {
  pull(1);
  const { client, now } = await listed();
  git('worktree', 'add', '-q', '../again');
  await openTrusted(client, `${project}/../again`);
  await eventually(() => expect(now().places).toHaveLength(2));
  await eventually(() => expect(now().places.every(({ lookedAt }) => lookedAt)).toBe(true));
  expect(now().pulls).toHaveLength(1);
});

test.each([
  ['away', { is: 'offline', until: null }],
  ['signed-out', { is: 'signed-out', until: null }],
  [{ status: 403, body: { message: 'API rate limit exceeded' } }, { is: 'limit', until: expect.any(Number) as number }],
] as const)('what is wrong is said, and the list stays as it was: %j', async (how, wrong) => {
  pull(1);
  const { now } = await listed();
  github.fail(/^Open$/, how, 1);
  await eventually(() => expect(now().places[0]!.wrong).toMatchObject(wrong));
  expect(now().pulls).toHaveLength(1);
  // The stand-in says that the limit is over at once.
  await eventually(() => expect(now().places[0]!.wrong).toBeNull());
});

test('more than one page of them stays current, and one that is too far down says since when', async () => {
  const all = Array.from({ length: 53 }, (_, index) => pull(index + 1));
  const { of, now } = await listed();
  expect(now().pulls).toHaveLength(53);
  Object.assign(all[52]!, { title: 'Another title', checks: 'FAILURE' });
  await eventually(() => expect(of(53)).toMatchObject({ source: { title: 'Another title' }, checks: 'failed' }));
  expect(of(53)!.asOf).toBeUndefined();
  repo.tooFar = [53];
  await eventually(() => expect(of(53)!.asOf).toBeGreaterThan(Date.now() - 60_000));
  const { asOf } = of(53)!;
  const at = now().places[0]!.lookedAt!;
  await eventually(() => expect(now().places[0]!.lookedAt).toBeGreaterThan(at));
  expect(of(53)!.asOf).toBe(asOf);
  repo.tooFar = [];
  await eventually(() => expect(of(53)!.asOf).toBeUndefined());
}, 120_000);

test('it asks nothing while nobody looks and agents are off, and goes on when they are on', async () => {
  pull(1);
  const { client, repositoryId } = await opened();
  await new Promise((go) => setTimeout(go, 300));
  expect(github.calls).toEqual([]);
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
  await eventually(() => expect(github.calls.filter((name) => name === 'Open').length).toBeGreaterThan(2));
  stop();
  github.calls.length = 0;
  await run();
  await eventually(() => expect(github.calls).toContain('Open'));
});

test('settings are kept, and one pull request can differ', async () => {
  pull(1, { author: 'sam' });
  pull(2);
  const { client, repositoryId, now, of } = await listed();
  await eventually(() => expect(now().pulls).toHaveLength(2));
  expect(now().places[0]!.settings).toEqual({ isOn: false, own: 'prepare', reviews: 'asked', comments: 'ask', approve: 'try', merge: 'ask' });
  await client.call(plugin, 'setPulls', { repositoryId, own: 'by-itself' });
  await client.call(plugin, 'setPull', { url: `${URL}1`, own: 'nothing' });
  await client.call(plugin, 'setPullsForAll', { signature: null });
  await eventually(() => expect(of(1)!.own).toEqual({ does: 'nothing', isChosen: true, agent: null }));
  expect([now().places[0]!.settings.own, now().places[0]!.settings.isOn, now().forAll]).toEqual(['by-itself', false, { reviewer: null, leavesPart: true, signature: null }]);
  expect(await refusal(client.call(plugin, 'setPull', { url: `${URL}2`, own: 'nothing' }))).toContain('not an open pull request of yours');
  await client.call(plugin, 'setPull', { url: `${URL}1`, own: null });
  await eventually(() => expect(of(1)!.own).toEqual({ does: 'by-itself', isChosen: false, agent: null }));
});

describe('by hand', () => {
  const sendId = 'window-0001';
  const read = async (client: Awaited<ReturnType<typeof listed>>['client'], id = 'T1'): Promise<Thread> => (await client.call(plugin, 'read', { repositoryId: null, link: `${URL}1` })).threads.find((one) => one.id === id)!;

  test.each(['lost', 'away', 'nothing'] as const)('a reply is there once, also when the answer of GitHub is "%s"', async (how) => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client } = await listed();
    if (how !== 'nothing') github.fail(/replies/, how);
    const reply = () => client.call(plugin, 'reply', { url: `${URL}1`, threadId: 'T1', sendId, text: 'Because.' });
    const said = await refusal(reply());
    if (how === 'away') expect(said).toContain('GitHub did not say whether it took your reply');
    await reply();
    await reply();
    expect(one.threads![0]!.comments).toHaveLength(2);
    expect(one.threads![0]!.comments[1]!.body).toBe(`Because.\n\n<!-- puffin-user:${sendId} -->`);
    expect((await read(client)).said[1]).toMatchObject({ isMine: true, isByAgent: false });
    expect(await wentOut(client, 'Because', 'Why', 'Pull 1')).toEqual(['user: reply']);
    expect(await doneOf(client)).toMatchObject([{ chatId: null, project: { name: expect.any(String) as string }, source: { number: 1 }, url: expect.stringContaining(`${URL}1#`) as string }]);
  });

  test.each(['not known', 'known'])('a reply that was changed after a first try that came is not lost, and does not count as sent: %s', async (how) => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client } = await listed();
    const reply = (text: string, id = sendId) => refusal(client.call(plugin, 'reply', { url: `${URL}1`, threadId: 'T1', sendId: id, text }));
    if (how === 'known') expect(await reply('Because.')).toBe('It was done.');
    else {
      // GitHub takes it, and shows it only later.
      const hidden = one.threads![0]!.comments;
      github.fail(/replies/, 'lost');
      github.after = (name) => /replies/.test(name) && (one.threads![0]!.comments = hidden.slice(0, 1));
      expect(await reply('Because.')).toContain('did not say whether');
      github.after = () => {};
      one.threads![0]!.comments = hidden;
    }
    expect(await reply('Because of the cold.')).toBe('Your reply is on GitHub already, with the words of your first try. What you changed after it was not sent.');
    expect(one.threads![0]!.comments).toHaveLength(2);
    expect(await wentOut(client, 'cold')).toEqual(['user: reply']);
    expect(await reply('Because.')).toBe('It was done.');
    expect(await wentOut(client)).toEqual(['user: reply']);
    expect(await reply('Because of the cold.', 'window-0002')).toBe('It was done.');
    expect(await wentOut(client, 'cold')).toEqual(['user: reply', 'user: reply']);
    expect(one.threads![0]!.comments.map(({ body }) => body.split('\n')[0]).slice(1)).toEqual(['Because.', 'Because of the cold.']);
  });

  test('a reply that is asked twice while GitHub is slow is there once', async () => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client } = await listed();
    github.holds = (name) => (/replies/.test(name) ? new Promise((go) => setTimeout(go, 400)) : undefined);
    const reply = () => client.call(plugin, 'reply', { url: `${URL}1`, threadId: 'T1', sendId, text: 'Because.' });
    const [first, second] = await Promise.all([reply(), reply()]);
    expect(second).toEqual(first);
    expect(one.threads![0]!.comments).toHaveLength(2);
    github.holds = () => undefined;
  });

  test('a reply with something like a key goes only when the user means it', async () => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client } = await listed();
    const given = { url: `${URL}1`, threadId: 'T1', sendId, text: `Use ghp_${'q7Zr'.repeat(9)}` };
    expect(await refusal(client.call(plugin, 'reply', given))).toContain('looks like a key');
    expect(one.threads![0]!.comments).toHaveLength(1);
    await client.call(plugin, 'reply', { ...given, isMeant: true });
    expect(one.threads![0]!.comments).toHaveLength(2);
  });

  test('a reply that was on its way when the engine ended is not sent again', async () => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client } = await listed();
    github.after = (name) => /replies/.test(name) && stop();
    void client.call(plugin, 'reply', { url: `${URL}1`, threadId: 'T1', sendId, text: 'Because.' }).catch(() => {});
    await eventually(() => expect(one.threads![0]!.comments).toHaveLength(2));
    github.after = () => {};
    await run();
    const next = await connected();
    expect(await next.call(plugin, 'reply', { url: `${URL}1`, threadId: 'T1', sendId, text: 'Because.' })).toEqual({ url: expect.stringContaining(`${URL}1#`) as string });
    expect(one.threads![0]!.comments).toHaveLength(2);
    expect(await wentOut(next, 'Because')).toEqual(['user: reply']);
  });

  test('a thread is solved and opened again, and says what it can', async () => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client } = await listed();
    expect((await read(client)).can).toEqual({ reply: true, solve: true, reopen: false });
    for (const isSolved of [true, false, true]) {
      await client.call(plugin, 'solve', { url: `${URL}1`, threadId: 'T1', isSolved });
      expect(one.threads![0]!.resolved).toBe(isSolved);
    }
    const asked = github.calls.length;
    await client.call(plugin, 'solve', { url: `${URL}1`, threadId: 'T1', isSolved: true });
    expect(github.calls.slice(asked).filter((name) => name !== 'Open')).toEqual(['Full']); // It is so already.
    expect((await read(client)).can).toEqual({ reply: true, solve: false, reopen: true });
    expect(await wentOut(client)).toEqual(['user: solve', 'user: reopen', 'user: solve']);
    expect(await refusal(client.call(plugin, 'solve', { url: `${URL}1`, threadId: 'T9', isSolved: true }))).toContain('not on GitHub any more');
  });

  test('it works while pull requests are paused, and the pause stays after a restart', async () => {
    const one = pull(1, { threads: [thread('T1')] });
    const { client, now } = await listed();
    await client.call(plugin, 'pausePulls', { isPaused: true });
    await eventually(() => expect(now().isPaused).toBe(true));
    await client.call(plugin, 'reply', { url: `${URL}1`, threadId: 'T1', sendId, text: 'Because.' });
    expect(one.threads![0]!.comments).toHaveLength(2);
    stop();
    await run();
    const values = await (await connected()).watch(plugin, 'allPulls', {});
    await eventually(() => expect(last(values)!.isPaused).toBe(true));
  });
});
