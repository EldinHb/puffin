import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';
import { takesBack } from '../src/plugins/git/approvals.ts';
import { PullSettings } from '../src/plugins/git/contract.ts';
import type { ReviewItem } from '../src/protocol/index.ts';
import { eventually, folder, online, stop, type TestClient } from './engine-client.ts';
import { agentIds, AT, callTool, last, opened, refusal } from './github-client.ts';
import type { Pull } from './github.ts';
import { commits, follow, is, old, reads, review, theirs, turnedOn, type On } from './theirs.ts';
import { github, plugin, repo, run, works } from './watch-client.ts';
import { doneOf, wentOut } from './went-out.ts';
import { gitIn, home, write } from './worktree-client.ts';

// Approving by itself: exactly what the agent read, only when all rules hold right before, once, and never past the limit of a day.

const POST = /^POST .*\/reviews$/;
const sent = () => github.calls.filter((name) => POST.test(name)).length;
const approvals = (one: Pull) => one.reviews.filter(({ event, author }) => event === 'APPROVE' && author === 'sam');
const byItself = (more: Partial<PullSettings> = {}) => turnedOn({ approve: 'by-itself', ...more });
const place = async (client: TestClient) => {
  const all = await client.watch(plugin, 'allPulls', {});
  return () => last(all)!.places[0]!;
};
/** Two more looks at the list, and nothing went out. */
async function nothing(one: Pull) {
  const before = github.calls.filter((name) => name === 'Open').length;
  await eventually(() => expect(github.calls.filter((name) => name === 'Open').length).toBeGreaterThan(before + 3));
  expect(approvals(one)).toEqual([]);
}
const set = (on: On, more: Partial<PullSettings>) => on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, ...more });

test('it approves exactly the commit that the agent read, once, with no word of the agent, and it is in the record', async () => {
  const one = theirs(38);
  reads();
  const on = await byItself();
  await eventually(() => expect(on.row(38)?.status.is).toBe('approved'));
  expect(approvals(one)).toMatchObject([{ commit: one.headOid, comments: [] }]);
  // The line that the user chose, and the mark.
  expect(one.reviews[0]!.body).toMatch(new RegExp(`^🤖 Written by an AI agent[^\\n]*\\n\\n<!-- puffin: approved by itself ${one.headOid} -->$`));
  expect(await wentOut(on.client, 'I read it', 'Work 38')).toEqual(['itself: approve']);
  expect(await doneOf(on.client)).toMatchObject([{ commit: one.headOid, url: one.reviews[0]!.url, source: { number: 38 }, facts: ['1 line, only documentation.', 'The agent read all of it and found nothing.', 'All checks passed on this commit.', expect.any(String), 'It went out as sam.'] }]);
  expect(on.trial().today).toBe(1);
  // It says nothing of what the user thinks.
  expect(on.one(38)).toMatchObject({ is: 'alone', you: null });
  expect(on.trial().counts).toMatchObject({ agreed: 0, would: 1 });
  const { chatId } = on.row(38)!.chat!;
  await on.client.ask('loadChat', { chatId });
  expect(on.client.chat(chatId).items.find((item): item is ReviewItem => item.kind === 'review')).toMatchObject({ state: 'done', posted: { url: one.reviews[0]!.url } });
  stop();
  await run();
  const again = await follow(await online(), on.repositoryId);
  await eventually(() => expect(again.row(38)?.status.is).toBe('approved'));
  await sleep(300);
  expect(approvals(one)).toHaveLength(1);
  expect(await wentOut(again.client)).toEqual(['itself: approve']);
});

test.each<[string, (one: Pull) => void, string?]>([
  ['another commit', (one) => commits(one, 'two\n')],
  ['another target', (one) => (one.base = 'warm')],
  ['a draft', (one) => (one.draft = true)],
  ['a check that fails', (one) => (one.checks = 'FAILURE')],
  ['a comment', (one) => (one.threads = [{ id: 'T1', resolved: false, path: 'docs/setup/38.md', line: 1, comments: [{ id: 'c1', author: 'tom', body: 'Wait.' }] }])],
  ['somebody who asks for changes', (one) => review(one, 'REQUEST_CHANGES', 'tom')],
  ['somebody else who pushed', (one) => (one.pushedBy = ['mallory'])],
  ['a merge by GitHub itself', (one) => (one.mergesItself = true)],
  ['that it is closed', (one) => (one.state = 'CLOSED')],
  ['an approval of the user', (one) => review(one, 'APPROVE')],
])('it asks everything again right before, and does not approve with %s that the list did not have yet', async (_, change) => {
  const one = theirs(38);
  reads();
  const on = await turnedOn();
  await is(on, 38, 'alone');
  // It comes in between the look at the list and the approval.
  github.after = (name) => {
    if (name !== 'Accounts') return;
    github.after = () => {};
    change(one);
  };
  const before = one.reviews.length;
  await set(on, { approve: 'by-itself' });
  await eventually(() => expect(github.calls).toContain('Now'));
  await sleep(300);
  expect(sent()).toBe(0);
  expect(one.reviews.length - before).toBeLessThanOrEqual(1);
});

test('nothing is read or approved until the user turns it on, and then approving is only tried', async () => {
  old();
  const one = theirs(38);
  let turns = 0;
  works((input) => {
    turns++;
    return callTool(input, 'propose_review', { text: 'I read it.', comments: [], isFine: true });
  });
  const { client, repositoryId } = await opened();
  await client.call(plugin, 'setPullsForAll', { leavesPart: false, reviewer: agentIds });
  const at = await place(client);
  await eventually(() => expect(at().settings).toMatchObject({ isOn: false, approve: 'try', merge: 'ask', comments: 'ask', own: 'prepare' }));
  await nothing(one);
  expect(turns).toBe(0);
  // What is not stored is the careful choice, also of an older version.
  expect([PullSettings.parse({}), PullSettings.parse({ isOn: true })]).toMatchObject([{ isOn: false, approve: 'try', merge: 'ask' }, { isOn: true, approve: 'try', merge: 'ask' }]);
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true });
  const on = await follow(client, repositoryId);
  await is(on, 38, 'alone');
  await nothing(one);
  expect(await wentOut(client)).toEqual([]);
});

/** One that goes into a side branch with this text, or into main. The first reading is over, and the second one waits for `go`. */
function readInto(base: string, unread: string | null) {
  theirs(37); // For the folder of the other person.
  const other = join(home, 'theirs');
  gitIn(other, 'switch', '-qC', 'side', 'origin/main');
  if (unread !== null) {
    write('docs/setup/unread.md', unread, other);
    gitIn(other, 'add', '.');
    gitIn(other, 'commit', '-qm', 'Side');
  }
  gitIn(other, 'push', '-q', 'origin', 'side');
  repo.pulls.length = 0;
  gitIn(other, 'switch', '-qC', 'work-38', 'side');
  const one: Pull = { number: 38, title: 'Work 38', body: '', state: 'OPEN', head: 'work-38', headOid: '', base, from: AT, draft: false, author: 'noor', asked: ['sam'], checks: 'SUCCESS', reviews: [] };
  commits(one, 'one\n');
  repo.pulls.push(one);
  let readings = 0;
  let go = () => {};
  works(async (input) => {
    if (++readings > 1) await new Promise<void>((over) => (go = over));
    return callTool(input, 'propose_review', { text: 'I read it.', comments: [], isFine: true });
  });
  return { one, other, readings: () => readings, go: () => go() };
}

test.each<[string, string | null, number]>([['brings more there', 'one\ntwo\n', 3], ['brings the same there', null, 1]])('one that goes into another branch after it was read is read again first, also when it %s', async (_, unread, lines) => {
  const { one, readings, go } = readInto('side', unread);
  const on = await byItself();
  await is(on, 38, 'target');
  one.base = 'main';
  await eventually(() => expect(readings()).toBe(2));
  await nothing(one);
  go();
  await eventually(() => expect(approvals(one)).toHaveLength(1));
  await eventually(async () => expect((await doneOf(on.client))[0]?.facts[0]).toBe(`${lines} ${lines === 1 ? 'line' : 'lines'}, only documentation.`));
  expect(readings()).toBe(2);
});

test('one that leaves its branch at another place now is read again first, although it is the same commit and the same branch', async () => {
  const { one, other, readings, go } = readInto('main', 'one\n');
  const on = await turnedOn();
  await is(on, 38, 'alone');
  gitIn(other, 'push', '-q', 'origin', 'side:main');
  await set(on, { approve: 'by-itself' });
  await eventually(() => expect(readings()).toBe(2));
  await nothing(one);
  go();
  await eventually(() => expect(approvals(one)).toHaveLength(1));
  await eventually(async () => expect((await doneOf(on.client))[0]?.facts[0]).toBe('1 line, only documentation.'));
});

test('what cannot be asked does not hold', async () => {
  const one = theirs(38);
  reads();
  const on = await turnedOn();
  await is(on, 38, 'alone');
  github.fail(/^Now$/, { says: { data: { viewer: { login: 'sam' }, repository: null }, errors: [{ message: 'Something went wrong.' }] } }, 99);
  await set(on, { approve: 'by-itself' });
  await eventually(() => expect(github.calls).toContain('Now'));
  await nothing(one);
  expect(await wentOut(on.client)).toEqual([]);
});

test('no more in a day than the rules allow, also after a restart, and with what is not sure counted', async () => {
  const all = [38, 39, 40].map((number) => theirs(number));
  reads();
  const on = await turnedOn();
  await on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, perDay: 2 });
  for (const { number } of all) await eventually(() => expect(on.one(number)).toBeDefined());
  // GitHub takes the first, and nobody hears it.
  github.fail(POST, 'lost');
  await set(on, { approve: 'by-itself' });
  await eventually(() => expect(all.flatMap(approvals)).toHaveLength(2));
  await eventually(() => expect(all.flatMap(({ number }) => on.row(number)?.stops ?? []).map(({ rule }) => rule)).toEqual(['day']));
  stop();
  await run();
  const again = await follow(await online(), on.repositoryId);
  await eventually(() => expect(again.trial()?.today).toBe(2));
  await sleep(300);
  expect(all.flatMap(approvals)).toHaveLength(2);
  expect(await wentOut(again.client)).toEqual(['itself: approve', 'itself: approve']);
  const sentAt = (at: number) => {
    const db = new DatabaseSync(join(folder, 'puffin.db'));
    const { changes } = db.prepare(`update setting set value = json_set(value, '$.at', ?) where name like '%out:approve:%'`).run(at);
    expect(changes).toBe(2);
    db.close();
  };
  const HOUR = 60 * 60_000;
  // Another day by the clock, but not a day later. And a clock that was set back.
  for (const at of [Date.now() - 23.9 * HOUR, Date.now() + 48 * HOUR]) {
    stop();
    sentAt(at);
    await run();
    const later = await follow(await online(), on.repositoryId);
    await eventually(() => expect(later.trial()?.today).toBe(2));
    await sleep(300);
    expect(all.flatMap(approvals)).toHaveLength(2);
  }
  stop();
  sentAt(Date.now() - 24 * HOUR);
  await run();
  await eventually(() => expect(all.flatMap(approvals)).toHaveLength(3));
});

test('paused nothing goes out, and after it all is judged as it is then', async () => {
  const one = theirs(38);
  reads();
  const on = await turnedOn();
  await is(on, 38, 'alone');
  await on.client.call(plugin, 'pausePulls', { isPaused: true });
  await set(on, { approve: 'by-itself' });
  await nothing(one);
  one.checks = 'FAILURE';
  await on.client.call(plugin, 'pausePulls', { isPaused: false });
  await nothing(one);
  one.checks = 'SUCCESS';
  await eventually(() => expect(approvals(one)).toHaveLength(1));
});

test.each(['paused', 'turned off', 'other rules', 'another choice'])('%s while it is asked again: nothing goes', async (how) => {
  const one = theirs(38);
  reads();
  const on = await turnedOn();
  await is(on, 38, 'alone');
  let isThere = () => {};
  const there = new Promise<void>((go) => (isThere = go));
  let go = () => {};
  github.holds = (name) => {
    if (name !== 'Now') return undefined;
    github.holds = () => undefined;
    isThere();
    return new Promise<void>((over) => (go = over));
  };
  await set(on, { approve: 'by-itself' });
  await there;
  if (how === 'paused') await on.client.call(plugin, 'pausePulls', { isPaused: true });
  if (how === 'turned off') await set(on, { isOn: false });
  if (how === 'other rules') await on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, lines: 99 });
  if (how === 'another choice') await set(on, { approve: 'try' });
  go();
  await nothing(one);
  expect(sent()).toBe(0);
  expect(await wentOut(on.client)).toEqual([]);
});

test.each([false, true])('GitHub took it and the engine ended: it is not sent again, and it is in the record. The list does not show it yet: %s', async (isBehind) => {
  const one = theirs(38);
  reads();
  const on = await turnedOn();
  await is(on, 38, 'alone');
  github.after = (name) => {
    if (!POST.test(name)) return;
    github.after = () => {};
    stop();
  };
  await set(on, { approve: 'by-itself' });
  await eventually(() => expect(approvals(one)).toHaveLength(1));
  await sleep(100);
  repo.isBehind = isBehind;
  await run();
  const again = await follow(await online(), on.repositoryId);
  await eventually(async () => expect(await wentOut(again.client)).toEqual(['itself: approve']));
  repo.isBehind = false;
  await eventually(() => expect(again.row(38)?.status.is).toBe('approved'));
  await sleep(300);
  expect([approvals(one).length, sent()]).toEqual([1, 1]);
});

test('a review that the user asked for waits for them, and so does one that they decided about', async () => {
  const one = theirs(38, { asked: [] });
  reads();
  const on = await byItself();
  await eventually(() => expect(on.row(38)).toBeDefined());
  await on.client.call(plugin, 'reviewPull', { url: on.row(38)!.source.url });
  await is(on, 38, 'alone');
  await eventually(() => expect(on.row(38)?.status).toEqual({ is: 'reviewed', comments: 0 }));
  await nothing(one);
});

describe('it goes back to the trial', () => {
  async function approved(): Promise<[Pull, On, Awaited<ReturnType<typeof place>>]> {
    const one = theirs(38);
    reads();
    const on = await byItself();
    await eventually(() => expect(on.row(38)?.status.is).toBe('approved'));
    return [one, on, await place(on.client)];
  }
  const waits = (on: On) => on.client.state.plugins.flatMap(({ waits: some = [] }) => some).filter(({ group }) => group === 'went-back');

  test('when somebody asks for changes, until the user turns it on again', async () => {
    const [one, on, at] = await approved();
    review(one, 'REQUEST_CHANGES', 'ravi');
    await eventually(() => expect(at()).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'changes-asked', who: 'ravi', source: { number: 38 } } }));
    await eventually(() => expect(waits(on)).toMatchObject([{ title: 'Puffin stopped approving', source: { number: 38 } }]));
    const next = theirs(39);
    await is(on, 39, 'alone');
    await nothing(next);
    // Once: for the same no it does not go back again.
    await set(on, { approve: 'by-itself' });
    expect(at().wentBack).toBeNull();
    await eventually(() => expect(approvals(next)).toHaveLength(1));
    expect(at().settings.approve).toBe('by-itself');
  });

  test.each(['by its number', 'by its commit'])('when it is taken back, %s, also after a restart', async (how) => {
    const [one, on] = await approved();
    Object.assign(one, { state: 'MERGED', mergedBy: 'noor', merged: { oid: 'd'.repeat(40), way: 'squash' } });
    await eventually(() => expect(on.row(38)?.status.is).toBe('merged'));
    await eventually(() => expect(github.calls).toContain('Lately'));
    stop();
    await run();
    const again = await follow(await online(), on.repositoryId);
    const at = await place(again.client);
    await eventually(() => expect(at().lookedAt).toBeTruthy());
    expect(at().settings.approve).toBe('by-itself');
    repo.history = ['Something else (#12)', how === 'by its number' ? `Undo it (#44)\n\nReverts ${AT}#38` : `Revert "x"\n\nThis reverts commit ${'d'.repeat(40)}.`];
    await eventually(() => expect(at()).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'reverted', source: { number: 38 } } }));
  });

  const dismissed = (on: On, at: Awaited<ReturnType<typeof place>>, who: string | null) => eventually(() => {
    expect(at()).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'dismissed', who, source: { number: 38 } } });
    expect(on.row(38)?.status.is).not.toBe('approved');
  });
  test.each(['nobody can say who', 'the user wrote a comment after it', 'as it is'])('when somebody takes the approval back: %s', async (how) => {
    const [one, on, at] = await approved();
    if (how === 'nobody can say who') github.fail(/^Dismissed$/, 'away', 99);
    if (how === 'the user wrote a comment after it') one.reviews.push({ url: 'later', body: 'Nice.', author: 'sam', event: 'COMMENT', commit: one.headOid, at: new Date(Date.now() + 1000).toISOString(), comments: [] });
    one.reviews[0]!.dismissed = { by: 'ravi' };
    await dismissed(on, at, how === 'nobody can say who' ? null : 'ravi');
    // The user can turn it on again, and this commit is not approved a second time.
    await set(on, { approve: 'by-itself' });
    await sleep(300);
    expect(at().settings.approve).toBe('by-itself');
    expect(one.reviews.filter(({ event }) => event === 'APPROVE')).toHaveLength(1);
  });

  test('but not when GitHub takes it back because of a new commit: then only the row is another one', async () => {
    const [one, on, at] = await approved();
    one.draft = true; // So that nobody reads it again now.
    commits(one, 'x\n', 'src/b.ts');
    one.reviews[0]!.dismissed = { commit: one.headOid };
    await eventually(() => expect(github.calls).toContain('Dismissed'));
    one.draft = false;
    await eventually(() => expect(on.row(38)).toMatchObject({ head: one.headOid, stops: [{ rule: 'kinds' }] }));
    expect(on.row(38)?.status.is).toBe('reviewed');
    expect(at()).toMatchObject({ settings: { approve: 'by-itself' }, wentBack: null });
    expect(github.calls.filter((name) => name === 'Dismissed')).toHaveLength(1);
  });

  test('when so much came in after it that nobody can say whether it was taken back', async () => {
    const [one, on, at] = await approved();
    Object.assign(repo, { isEndless: true, history: ['Something else (#12)'] });
    Object.assign(one, { state: 'MERGED', mergedBy: 'noor', merged: { oid: 'd'.repeat(40), way: 'squash' } });
    await eventually(() => expect(at()).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'not-read', source: { number: 38 } } }));
    const looks = () => github.calls.filter((name) => name === 'Lately').length;
    const before = looks();
    await set(on, { approve: 'by-itself' });
    await sleep(300);
    expect([looks(), at().settings.approve]).toEqual([before, 'by-itself']);
  });

  test('one that is open and further down than Puffin reads is not asked about at every look', async () => {
    const [, on, at] = await approved();
    stop();
    repo.tooFar = [38];
    await run();
    const again = await follow(await online(), on.repositoryId);
    github.calls.length = 0;
    await eventually(() => expect(github.calls.filter((name) => name === 'Open').length).toBeGreaterThan(5));
    expect(github.calls.filter((name) => name === 'Now').length).toBeLessThanOrEqual(2); // One is about whether the user can merge their own.
    expect(again.trial()).toBeDefined();
    expect(at().settings.approve).toBe('by-itself');
  });

  test('when it was merged and taken back while Puffin was off', async () => {
    const [one, on] = await approved();
    stop();
    Object.assign(one, { state: 'MERGED', mergedBy: 'noor', merged: { oid: 'd'.repeat(40), way: 'squash' } });
    repo.history = [`Undo it (#44)\n\nReverts ${AT}#38`];
    await run();
    const at = await place((await follow(await online(), on.repositoryId)).client);
    await eventually(() => expect(at()).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'reverted', source: { number: 38 } } }));
  });

  test('when the rules change, and not when they stay the same', async () => {
    const [, on, at] = await approved();
    await on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, lines: 100 });
    expect(at().settings.approve).toBe('by-itself');
    await on.client.call(plugin, 'setRules', { repositoryId: on.repositoryId, lines: 500 });
    await eventually(() => expect(at()).toMatchObject({ settings: { approve: 'try' }, wentBack: { is: 'rules', source: null } }));
  });

  test('new commits that are not safe wait for the user, and safe ones are approved too', async () => {
    const [one, on] = await approved();
    commits(one, 'two\n');
    await eventually(() => expect(approvals(one)).toHaveLength(2));
    expect(approvals(one)[1]!.commit).toBe(one.headOid);
    commits(one, 'x\n', 'src/b.ts');
    await eventually(() => expect(on.row(38)).toMatchObject({ head: one.headOid, status: { is: 'changed-after' }, stops: [{ rule: 'kinds' }] }));
    expect(approvals(one)).toHaveLength(2);
  });
});

test('whom Puffin approved by itself is not known by that', async () => {
  const [old] = [theirs(37, { author: 'tom', state: 'MERGED', at: new Date(Date.now() - 24 * 60 * 60_000).toISOString() })];
  old.reviews.push({ url: 'y', body: `<!-- puffin: approved by itself ${old.headOid} -->`, author: 'sam', event: 'APPROVE', commit: old.headOid, comments: [] });
  const one = theirs(38, { author: 'tom' });
  reads();
  const on = await byItself();
  await is(on, 38, 'people');
  await nothing(one);
  expect(on.trial().people).toEqual(['noor']);
});

test('Puffin starts with trying it out, and only the user turns more on', async () => {
  const one = theirs(38);
  reads();
  const on = await turnedOn();
  const at = await place(on.client);
  await is(on, 38, 'alone');
  expect(at().settings).toMatchObject({ approve: 'try', merge: 'ask' });
  await nothing(one);
  expect(await refusal(on.client.call(plugin, 'setPulls', { repositoryId: 'other', approve: 'by-itself' }))).toBe('You do not trust this folder.');
  expect(existsSync(folder)).toBe(true);
});

test.each([
  ['Revert "Work 38" (#40)\n\nReverts garden/greenhouse#38', true],
  ['Revert "Work 38"', true],
  ['Revert "Work 38 (#38)"', true],
  ['Revert "Work 38 degrees"', false],
  ['Revert "Work 38 (#381)"', false],
  [`Undo\n\nThis reverts commit ${'d'.repeat(40)}.`, true],
  ['Reverts #38', true],
  ['Reverts garden/greenhouse#381', false],
  ['Reverts garden/shed#38', false],
  [`Mentions ${'d'.repeat(40)} and #38`, false],
  ['Revert "Something else" (#40)', false],
])('what takes back pull request 38: %j', (message, is) => {
  expect(takesBack(message, { number: 38, title: 'Work 38', merged: 'd'.repeat(40), commit: 'a'.repeat(40) }, { host: 'github.com', owner: 'garden', name: 'greenhouse' })).toBe(is);
});
