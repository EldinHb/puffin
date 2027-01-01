import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { asKept, settingsIn, type AnyPull, type PullSettings } from '../src/plugins/git/contract.ts';
import { judgeMerge } from '../src/plugins/git/merges.ts';
import type { Now } from '../src/plugins/git/pull-facts.ts';
import { eventually, folder, online, stop, type TestClient } from './engine-client.ts';
import { AT, last, opened, refusal } from './github-client.ts';
import type { Pull } from './github.ts';
import { github, held, plugin, pull, pushByOther, repo, run, tip } from './watch-client.ts';
import { gitIn, project } from './worktree-client.ts';
import { doneOf, wentOut } from './went-out.ts';

// Merging the user's own: only what somebody else approved, exactly that commit, once, and never around a rule of the repository.

const PUT = /^PUT .*\/merge$/;
const sent = () => github.calls.filter((name) => PUT.test(name)).length;
const review = (event: string, author = 'noor', commit = tip(), to: Pull = pull) => to.reviews.push({ url: `r${to.reviews.length}`, body: '', author, event, commit, comments: [] });
const URL = `https://github.com/${AT}/pull/7`;

interface On {
  client: TestClient;
  repositoryId: string;
  one: () => AnyPull | undefined;
}
async function follow(client: TestClient, repositoryId: string): Promise<On> {
  const all = await client.watch(plugin, 'allPulls', {});
  return { client, repositoryId, one: () => last(all)?.pulls.find(({ source }) => source.number === 7) };
}
async function turnedOn(more: Partial<PullSettings>): Promise<On> {
  const { client, repositoryId } = await opened();
  await client.call(plugin, 'setPulls', { repositoryId, isOn: true, ...more });
  return follow(client, repositoryId);
}
const ready = () => {
  pull.checks = 'SUCCESS';
  review('APPROVE');
};
const set = (on: On, more: Partial<PullSettings>) => on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, ...more });
const click = (on: On, more: object = {}) => refusal(on.client.call(plugin, 'mergePull', { url: URL, commit: tip(), base: 'main', way: 'squash', ...more }));
/** The next looks at the list bring nothing. */
async function nothing() {
  const looks = () => github.calls.filter((name) => name === 'Open').length;
  const before = looks();
  await eventually(() => expect(looks()).toBeGreaterThan(before + 3));
  expect([sent(), pull.state]).toEqual([0, 'OPEN']);
}

test('until the user chooses something it asks, and merges nothing by itself', async () => {
  ready();
  const on = await turnedOn({});
  await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, merge: { stops: [] } }));
  await nothing();
  expect(await wentOut(on.client)).toEqual([]);
});

test.each<[string, (on: On) => Promise<unknown>]>([
  ['“Never”', (on) => set(on, { merge: 'never' })],
  ['Pause', (on) => on.client.call(plugin, 'pausePulls', { isPaused: true })],
])('the click of the user works with %s, and still only for exactly what they saw', async (_, chooses) => {
  ready();
  const on = await turnedOn({});
  await eventually(() => expect(on.one()).toBeDefined());
  await chooses(on);
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  await nothing();
  for (const other of [{ commit: 'a'.repeat(40) }, { base: 'release' }, { way: 'merge' }]) expect(await click(on, other)).toBe('Look at it again, it changed.');
  expect(sent()).toBe(0);
  expect(await click(on)).toBe('It was done.');
  expect(await wentOut(on.client)).toEqual(['yes: merge']);
});

const thread = () => pull.threads!.push({ id: 'T1', resolved: false, path: 'a.txt', line: 1, comments: [{ id: 'r1', author: 'kim', body: 'Wait.' }] });
test.each<[string, string, () => void]>([
  ['nobody approved it', 'waits-review', () => (pull.checks = 'SUCCESS')],
  ['a check failed that need not pass', 'check-failed', () => {
    ready();
    Object.assign(pull, { checks: 'FAILURE', mergeState: 'UNSTABLE' });
  }],
  ['a comment is open', 'comments', () => {
    ready();
    thread();
  }],
])('%s, and GitHub allows it: only a click that names that goes over it', async (_, status, change) => {
  change();
  const on = await turnedOn({ isOn: false, merge: 'by-itself' });
  await eventually(() => expect(on.one()).toMatchObject({ status: { is: status } }));
  await eventually(() => expect(on.one()?.merge?.stops.length).toBeGreaterThan(0));
  const { stops } = on.one()!.merge!;
  expect(stops.every(({ isForUser }) => isForUser)).toBe(true);
  expect(await click(on)).toBe('Look at it again, it changed.');
  expect(await click(on, { over: stops.map((stop) => ({ ...stop, why: 'Something else.' })) })).toBe('Look at it again, it changed.');
  await set(on, { isOn: true, own: 'nothing' });
  await nothing(); // Not by itself.
  expect(await click(on, { over: stops })).toBe('It was done.');
  expect((await doneOf(on.client))[0]!.facts).toEqual(expect.arrayContaining(stops.map(({ why }) => `You merged it although: ${why}`)));
  expect((await doneOf(on.client))[0]!.facts).not.toContain('All checks passed on it, and no comment was open.');
});

test('something new in the way since the user looked is not gone over, and neither is what GitHub does not allow', async () => {
  ready();
  thread();
  const on = await turnedOn({ isOn: false });
  await eventually(() => expect(on.one()?.merge?.stops).toHaveLength(1));
  const over = on.one()!.merge!.stops;
  pull.checks = 'FAILURE';
  expect(await click(on, { over })).toBe('Look at it again, it changed.');
  Object.assign(pull, { checks: 'SUCCESS', mergeState: 'BLOCKED' });
  const blocked = { rule: 'allowed', why: 'The rules of the repository do not allow it yet.', about: null };
  for (const isForUser of [false, true]) expect(await click(on, { over: [...over, { ...blocked, isForUser }] })).toBe('Look at it again, it changed.');
  await eventually(() => expect(on.one()).not.toHaveProperty('merge'));
  expect(sent()).toBe(0);
});

test('“never” counts when the user chose it, and not when it is only what an earlier version stored', () => {
  const old = { isOn: true, own: 'by-itself', merge: 'never' };
  expect([settingsIn(undefined).merge, settingsIn(old), settingsIn({ ...old, merge: 'by-itself' }).merge]).toEqual(['ask', { ...settingsIn({}), isOn: true, own: 'by-itself', merge: 'ask' }, 'by-itself']);
  const other = asKept(old, { approve: 'never' });
  expect([settingsIn(other).merge, settingsIn(asKept(other, { merge: 'never' })).merge, settingsIn(asKept(asKept(other, { merge: 'never' }), { approve: 'try' })).merge]).toEqual(['ask', 'never', 'never']);
});

test('it asks, and merges exactly what the user saw', async () => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, merge: { commit: tip(), base: 'main', way: 'squash', approvedBy: ['noor'], stops: [] } }));
  await nothing();
  for (const other of [{ commit: 'a'.repeat(40) }, { base: 'release' }, { way: 'merge' }]) expect(await click(on, other)).toBe('Look at it again, it changed.');
  expect([sent(), await wentOut(on.client)]).toEqual([0, []]);
  // Also while everything is paused, because this is the user.
  await on.client.call(plugin, 'pausePulls', { isPaused: true });
  expect(await click(on)).toBe('It was done.');
  expect(pull).toMatchObject({ state: 'MERGED', merged: { way: 'squash' } });
  await eventually(() => expect(on.one()?.status).toEqual({ is: 'merged' }));
  expect(await wentOut(on.client, 'Keep it warm')).toEqual(['yes: merge']);
  expect(await doneOf(on.client)).toMatchObject([{ commit: tip(), source: { number: 7 }, facts: ['noor approved exactly this commit.', 'All checks passed on it, and no comment was open.', 'It went into main, as one commit.', 'It went out as sam.'] }]);
});

test('by itself it merges once, and says when', async () => {
  ready();
  const on = await turnedOn({ merge: 'by-itself' });
  await eventually(() => expect(on.one()?.status).toEqual({ is: 'merged', at: expect.any(Number) as number }));
  expect(sent()).toBe(1);
  expect(await wentOut(on.client)).toEqual(['itself: merge']);
});

test.each<[string, () => void]>([
  ['another commit', () => pushByOther()],
  ['another target', () => Object.assign(pull, { base: 'release', baseChangedAt: new Date().toISOString() })],
  ['a merge by GitHub itself', () => (pull.mergesItself = true)],
])('everything is asked again right before: with %s nothing is merged, by itself and by a click', async (_, change) => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  const commit = tip();
  // In between the last look at the list and the merge.
  let isChanged = false;
  github.holds = (name) => {
    if (name === 'Open' && !isChanged) {
      isChanged = true;
      change();
    }
    return undefined;
  };
  await eventually(() => expect(isChanged).toBe(true));
  expect(await click(on, { commit })).toBe('Look at it again, it changed.');
  await set(on, { merge: 'by-itself' });
  await nothing();
  expect(await wentOut(on.client)).toEqual([]);
});

test.each<[string, () => void]>([
  ['only a bot approved it', () => review('APPROVE', 'robot[bot]')],
  ['an earlier commit was approved', () => review('APPROVE', 'noor', 'a'.repeat(40))],
])('%s: that does not count, and it waits for the user with the reason', async (_, change) => {
  pull.checks = 'SUCCESS';
  pull.decision = 'APPROVED';
  change();
  const on = await turnedOn({ merge: 'by-itself' });
  await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, merge: { approvedBy: [], stops: [{ rule: 'approval' }] } }));
  await nothing();
  expect(await click(on)).toBe('Look at it again, it changed.');
});

test('“Not this one” is quiet until something changes in it', async () => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge).toBeDefined());
  expect(await refusal(on.client.call(plugin, 'leaveMerge', { url: URL, commit: 'a'.repeat(40) }))).toBe('Look at it again, it changed.');
  await on.client.call(plugin, 'leaveMerge', { url: URL, commit: tip() });
  await eventually(() => expect(on.one()?.status.is).toBe('left-ready'));
  // Also not by itself.
  await set(on, { merge: 'by-itself' });
  await nothing();
  expect(on.one()?.status.is).toBe('left-ready');
  await set(on, { merge: 'ask' });
  review('APPROVE', 'kim');
  await eventually(() => expect(on.one()?.status.is).toBe('to-merge'));
});

test('“Nothing” for this one, “Never” and paused: nothing is merged by itself', async () => {
  ready();
  const on = await turnedOn({ merge: 'never' });
  await eventually(() => expect(on.one()?.status.is).toBe('to-merge'));
  await nothing();
  await on.client.call(plugin, 'pausePulls', { isPaused: true });
  await set(on, { merge: 'by-itself' });
  await nothing();
  await on.client.call(plugin, 'setPull', { url: URL, own: 'nothing' });
  await on.client.call(plugin, 'pausePulls', { isPaused: false });
  await nothing();
  await on.client.call(plugin, 'setPull', { url: URL, own: null });
  await eventually(() => expect(pull.state).toBe('MERGED'));
});

test.each(['nobody hears it', 'the engine ends'])('GitHub merged it and %s: it is not sent again, and it is in the record once', async (how) => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  if (how === 'nobody hears it') github.fail(PUT, 'lost');
  else github.after = (name) => {
    if (!PUT.test(name)) return;
    github.after = () => {};
    stop();
  };
  await set(on, { merge: 'by-itself' }).catch(() => {});
  await eventually(() => expect(pull.state).toBe('MERGED'));
  let { client } = on;
  if (how === 'the engine ends') {
    await sleep(100);
    await run();
    client = await online();
  }
  await eventually(async () => expect(await wentOut(client)).toEqual(['itself: merge']));
  await sleep(200);
  expect(sent()).toBe(1);
});

test('when GitHub refuses, it comes to the user with the reason and is not tried again and again', async () => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  github.fail(PUT, { status: 405, body: { message: 'Merging is blocked.' } }, 99);
  await set(on, { merge: 'by-itself' });
  await eventually(() => expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, problem: { message: 'GitHub says: Merging is blocked.' } }));
  await sleep(500);
  expect(sent()).toBe(1);
  expect(await wentOut(on.client)).toEqual([]);
});

test.each<PullSettings['merge']>(['never', 'by-itself'])('with “%s” the Inbox says why it cannot be merged, and says it again when it can', async (merge) => {
  ready();
  pull.mergeState = 'BLOCKED';
  const on = await turnedOn({ merge });
  const wait = () => on.client.state.plugins.flatMap(({ waits = [] }) => waits).find(({ group }) => group === 'to-merge');
  const why = 'The rules of the repository do not allow it yet.';
  // Not once it says that it is ready.
  const titles = () => on.client.messages.flatMap((one) => (one.type === 'change' && one.change.type === 'plugin' ? (one.change.plugin.waits ?? []) : [])).filter(({ group }) => group === 'to-merge').map(({ title }) => title);
  await eventually(() => expect(wait()).toMatchObject({ title: 'Cannot be merged yet', blocked: why }));
  expect(on.one()).toMatchObject({ status: { is: 'to-merge' }, blocked: why });
  expect(new Set(titles())).toEqual(new Set(['Cannot be merged yet']));
  if (merge === 'by-itself') return;
  const { version } = wait()!;
  pull.mergeState = 'CLEAN';
  review('APPROVE', 'kim'); // Something is different, so it is asked again.
  await eventually(() => expect(wait()).toMatchObject({ title: 'Ready to merge' }));
  expect(wait()).not.toHaveProperty('blocked');
  expect(wait()!.version).not.toBe(version);
});

test.each<[string, (on: On) => Promise<unknown>]>([
  ['“Never”', (on) => set(on, { merge: 'never' })],
  ['“Not this one”', (on) => on.client.call(plugin, 'leaveMerge', { url: URL, commit: tip() })],
])('%s while it is asked right before: nothing is merged', async (_, stops) => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  const holds = held('Now');
  await set(on, { merge: 'by-itself' });
  await holds.isThere;
  await stops(on);
  holds.go();
  await nothing();
});

test.each(['merged by somebody else', 'another commit'])('a merge that nobody knows about, and then %s: it is over, and nothing says that Puffin did it', async (how) => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  const kept = () => {
    const db = new DatabaseSync(join(folder, 'puffin.db'), { readOnly: true });
    const all = db.prepare(`select name from setting where name like '%out:merge:%' or name like '%note:merge:%'`).all();
    db.close();
    return all.length;
  };
  github.fail(PUT, 'away');
  expect(await click(on)).toContain('GitHub did not say whether it took the merge');
  expect(kept()).toBe(2);
  if (how === 'another commit') pushByOther();
  else Object.assign(pull, how === 'closed' ? { state: 'CLOSED' } : { state: 'MERGED', mergedBy: 'noor', merged: { oid: 'd'.repeat(40), way: 'squash' } });
  await eventually(() => expect(kept()).toBe(0));
  expect(await wentOut(on.client)).toEqual([]);
});

test('the project was removed while GitHub is asked: nothing is merged, and it is no fault', async () => {
  ready();
  const on = await turnedOn({ merge: 'ask' });
  await eventually(() => expect(on.one()?.merge?.stops).toEqual([]));
  const holds = held('Now');
  const answer = click(on);
  await holds.isThere;
  await on.client.ask('removeProject', { projectId: on.client.state.projects[0]!.id });
  holds.go();
  expect(await answer).toBe('Look at it again, it changed.');
  expect(sent()).toBe(0);
});

const now: Now = {
  id: 'PR_7', allowsAuto: false, words: [], login: 'sam', state: 'OPEN', mergedBy: null, merged: null, endedAt: null, canWrite: true, way: 'squash', ways: ['squash'], mergeState: 'CLEAN', hasQueue: false, baseChangedAt: null, reopened: null, reopenedAt: null,
  facts: {
    repository: AT, number: 7, url: URL, title: '', author: { login: 'sam', isBot: false }, isMine: true, isDraft: false, createdAt: 0, updatedAt: 0, branch: 'b', base: 'main', trunk: 'main', deletesBranch: false, head: 'c', from: AT, lines: { added: 1, removed: 1 }, files: 1,
    review: 'approved', checks: 'passed', hasRun: true, checkCounts: { passed: 0, running: 0, failed: 0 }, needsReview: false, failedChecks: '', openThreads: 0, hasMoreThreads: false, asked: [], asksYou: false, yours: null, verdicts: [{ login: 'noor', isBot: false, isYes: true, canWrite: true, commit: 'c', at: 10 }], hasMoreVerdicts: false, mergesItself: false, auto: null,
  },
};
const facts = (more: Partial<Now['facts']>): Partial<Now> => ({ facts: { ...now.facts, ...more } });
const [yes] = now.facts.verdicts;
test.each<[string, Partial<Now>, string[]]>([
  ['all is fine', {}, []],
  ['with hooks on their server', { mergeState: 'HAS_HOOKS' }, []],
  ['an approval of the author by another name', facts({ verdicts: [{ ...yes!, login: 'SAM' }] }), ['approval']],
  ['more reviews than Puffin reads', facts({ hasMoreVerdicts: true }), ['approval']],
  ['a no beside the yes', facts({ verdicts: [yes!, { ...yes!, login: 'kim', isYes: false }] }), ['approval']],
  ['more threads than Puffin reads', facts({ hasMoreThreads: true }), ['comments']],
  ['no check', facts({ checks: 'none', hasRun: false }), ['checks']],
  ['checks that were all skipped', facts({ hasRun: false }), ['checks']],
  ['another target since the approval', { baseChangedAt: 20 }, ['target']],
  ['another target before the approval', { baseChangedAt: 5 }, []],
  ['a draft', facts({ isDraft: true }), ['allowed']],
  ['of somebody else', facts({ isMine: false }), ['allowed']],
  ['no way to merge', { way: null }, ['allowed']],
  ['not known yet', { mergeState: 'UNKNOWN' }, ['allowed']],
  ['a state that nobody knew', { mergeState: 'NEW' }, ['allowed']],
  ['behind', { mergeState: 'BEHIND' }, ['allowed']],
  ['a merge queue', { hasQueue: true }, ['allowed']],
  ['no right to write there', { canWrite: false }, ['allowed']],
  ['a rule of the repository', { mergeState: 'BLOCKED' }, ['allowed']],
])('the rules of a merge: %s', (_, more, rules) => {
  expect(judgeMerge({ ...now, ...more }).stops.map(({ rule }) => rule)).toEqual(rules);
});

test('only what is not there yet can be gone over by auto merge, never a no, a comment or a rule of the repository', () => {
  const waits = (more: Partial<Now>) => judgeMerge({ ...now, ...more }).stops.map((stop) => stop.waits ?? null);
  expect(waits(facts({ verdicts: [], checks: 'failed' }))).toEqual(['approval', 'checks']);
  expect(waits({ mergeState: 'UNSTABLE' })).toEqual(['checks']);
  expect(waits(facts({ verdicts: [yes!, { ...yes!, login: 'kim', isYes: false }] }))).toEqual([null]);
  expect(waits(facts({ openThreads: 1 }))).toEqual([null]);
  expect(waits({ mergeState: 'BLOCKED' })).toEqual([null]);
});

test('the click takes any way that the repository allows, and its removal of the branch is stored before the merge goes', async () => {
  repo.ways = ['SQUASH', 'MERGE'];
  ready();
  const on = await turnedOn({ merge: 'ask' });
  const { client } = on;
  await eventually(() => expect(on.one()?.merge).toMatchObject({ way: 'squash', ways: ['squash', 'merge'], stops: [] }));
  expect(await click(on, { way: 'rebase' })).toBe('Look at it again, it changed.');
  github.fail(PUT, { status: 405, body: { message: 'Pull Request is not mergeable' } });
  expect(await click(on, { way: 'merge', removes: true })).toContain('not mergeable');
  await eventually(() => expect(on.one()?.after).toMatchObject({ removes: false })); // It did not go, so the choice is as before.
  expect(await click(on, { way: 'merge', removes: true })).toBe('It was done.');
  expect(pull.merged!.way).toBe('merge');
  const ended = await client.watch(plugin, 'endedPulls', { chatId: 'none' });
  const left = () => [gitIn(repo.git, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), gitIn(project, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')];
  await eventually(() => expect(left()).toEqual(['main', 'main']));
  expect(last(ended)).toEqual({ pulls: [] }); // Of another chat.
});

test('the card says how it stands, and a draft can be made ready and a branch that is behind updated', async () => {
  Object.assign(pull, { draft: true, runs: [{ name: 'test', conclusion: 'SUCCESS' }, { name: 'lint', conclusion: 'FAILURE' }] });
  const { client, repositoryId } = await opened();
  const on = await follow(client, repositoryId);
  await eventually(() => expect(on.one()).toMatchObject({ standing: { commit: tip(), base: 'main', not: 'draft', approvedBy: [], needsReview: false, onlyBot: false }, checkCounts: { passed: 1, running: 0, failed: 1 } }));
  const call = (name: 'readyPull' | 'updatePull', commit = tip()) => refusal(client.call(plugin, name, { url: URL, commit }));
  expect(await call('readyPull', 'a'.repeat(40))).toBe('Look at it again, it changed.');
  expect(await call('readyPull')).toBe('It was done.');
  expect(pull.draft).toBe(false);
  // The default branch goes on.
  const other = gitIn(repo.git, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Newer');
  gitIn(repo.git, 'update-ref', 'refs/heads/main', other);
  pull.mergeState = 'BEHIND';
  await client.call(plugin, 'refreshPull', { url: URL });
  await eventually(() => expect(on.one()?.standing).toMatchObject({ not: 'behind' }));
  const before = tip();
  expect(await call('updatePull')).toBe('It was done.');
  expect(tip()).not.toBe(before);
  expect(await call('updatePull', before)).toBe('Look at it again, it changed.');
  await eventually(() => expect(on.one()?.standing).toMatchObject({ commit: tip(), not: null }));
  expect((await doneOf(client)).map(({ what, by }) => `${by}: ${what}`)).toEqual(['user: ready', 'user: update-branch']);
});
