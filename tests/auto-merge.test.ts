import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { AutoMerging } from '../src/plugins/git/auto-merge.ts';
import type { AnyPull, AutoMerge } from '../src/plugins/git/contract.ts';
import type { Tools } from '../src/plugins/git/shared.ts';
import { eventually, online, stop, type TestClient } from './engine-client.ts';
import { AT, last, opened, refusal } from './github-client.ts';
import { github, held, plugin, pull, pushByOther, repo, run, tip } from './watch-client.ts';
import { doneOf, wentOut } from './went-out.ts';

// Auto merge for one pull request: by GitHub where the repository allows it, and else by Puffin with all its rules.

const URL = `https://github.com/${AT}/pull/7`;
const puts = () => github.calls.filter((name) => /\/merge$/.test(name)).length;
const approves = (author = 'noor', commit = tip()) => pull.reviews.push({ url: `r${pull.reviews.length}`, body: '', author, event: 'APPROVE', commit, at: new Date().toISOString(), comments: [] });

interface On {
  client: TestClient;
  repositoryId: string;
  projectId: string;
  one: () => AnyPull | undefined;
}
async function follow(client: TestClient) {
  const all = await client.watch(plugin, 'allPulls', {});
  return () => last(all)?.pulls.find(({ source }) => source.number === 7);
}
/** Agents are off, unless a test turns them on. */
async function shown(): Promise<On> {
  const { client, repositoryId, projectId } = await opened();
  const one = await follow(client);
  await eventually(() => expect(one()?.autoMerge).toBeDefined());
  return { client, repositoryId, projectId, one };
}
/** What the window shows is what it names. */
const set = ({ client, one }: On, isOn: boolean, more: object = {}) => {
  const { commit, base, way, by } = one()!.autoMerge!;
  return refusal(client.call(plugin, 'setAutoMerge', { url: URL, commit, base, way, by, isOn, ...more }));
};
const auto = (on: On, value: Partial<AutoMerge>) => eventually(() => expect(on.one()?.autoMerge).toMatchObject(value));
const byGitHub = () => {
  repo.allowsAuto = true;
  pull.mergeState = 'BLOCKED';
};
async function looked() {
  const looks = () => github.calls.filter((name) => name === 'Open').length;
  const before = looks();
  await eventually(() => expect(looks()).toBeGreaterThan(before + 3));
}
const again = async () => {
  await run();
  const client = await online();
  return { client, one: await follow(client) };
};

test('it is off until the user turns it on, and Puffin does it where GitHub does not', async () => {
  const on = await shown();
  expect(on.one()!.autoMerge).toEqual({ commit: tip(), base: 'main', way: 'squash', ways: ['squash'], isOn: false, by: 'puffin', can: ['puffin'], waitsFor: { approval: true, checks: true }, removes: false, who: null, not: null });
  expect(await set(on, true, { by: 'github' })).toBe('Look at it again, it changed.'); // Nothing of GitHub's own rules holds it.
  expect(await set(on, true)).toBe('It was done.');
  await auto(on, { isOn: true, by: 'puffin' });
  // Nobody approved it yet, and then not the last commit, and then no check ran.
  await looked();
  approves('noor', 'a'.repeat(40));
  pull.checks = 'SUCCESS';
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
  approves();
  await eventually(() => expect(on.one()?.status).toMatchObject({ is: 'merged', at: expect.any(Number) as number }));
  expect(on.one()).not.toHaveProperty('autoMerge');
  expect([puts(), await wentOut(on.client)]).toEqual([1, ['itself: merge']]);
  expect((await doneOf(on.client))[0]!.facts).toEqual(expect.arrayContaining(['You turned on auto merge for it.', 'noor approved exactly this commit.']));
});

test.each(['ask', 'never'] as const)('it is about this one only, also when the project says “%s” and nobody looks at the list', async (merge) => {
  const on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'nothing', merge });
  await set(on, true);
  await auto(on, { isOn: true });
  repo.pulls.push({ ...pull, number: 8, reviews: [], threads: [], comments: [], verdicts: [] });
  on.client.close();
  for (const one of repo.pulls) Object.assign(one, { checks: 'SUCCESS', reviews: [{ url: 'r', body: '', author: 'noor', event: 'APPROVE', commit: tip(), comments: [] }] });
  await eventually(() => expect(pull.state).toBe('MERGED'));
  await sleep(300);
  expect(repo.pulls.map(({ state }) => state)).toEqual(['MERGED', 'OPEN']);
});

test('a later commit has to be approved too; paused, turned off, or “Not this one” it does not merge', async () => {
  const on = await shown();
  await set(on, true);
  pushByOther();
  pull.checks = 'SUCCESS';
  approves('noor', pull.headOid);
  await on.client.call(plugin, 'pausePulls', { isPaused: true });
  await looked();
  approves();
  await looked();
  expect(pull.state).toBe('OPEN');
  await on.client.call(plugin, 'leaveMerge', { url: URL, commit: tip() });
  await on.client.call(plugin, 'pausePulls', { isPaused: false });
  await looked();
  expect([pull.state, on.one()!.status.is, on.one()!.autoMerge!.isOn]).toEqual(['OPEN', 'left-ready', false]);
  // It can be merged now, so there is nothing to wait for.
  expect(await set(on, true)).toBe('Nothing is in the way, so you can merge it now.');
});

test('somebody asks for changes after the yes: Puffin does not merge, also with an approval beside it', async () => {
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true });
  approves('kim');
  pull.reviews.push({ url: 'no', body: '', author: 'kim', event: 'REQUEST_CHANGES', commit: tip(), at: new Date().toISOString(), comments: [] });
  approves();
  pull.checks = 'SUCCESS';
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
  // Once they are content it goes.
  approves('kim');
  await eventually(() => expect(pull.state).toBe('MERGED'));
});

test('turned off while Puffin asks right before the merge: nothing is merged, also when GitHub does not answer', async () => {
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true });
  const holds = held('Now', () => pull.reviews.length > 0);
  approves();
  pull.checks = 'SUCCESS';
  await holds.isThere;
  github.fail(/./, 'away', 5);
  // It is off whatever GitHub says, and it claims no more than that.
  expect(await set(on, false, { commit: 'an old one' })).toContain('Puffin no longer merges it. Whether auto merge is on at GitHub is not known');
  holds.go();
  await looked();
  await auto(on, { isOn: false });
  expect(puts()).toBe(0);
});

test('another branch to go into, or another way, is not what the user said yes to: it goes off and says why', async () => {
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true });
  repo.ways = ['MERGE'];
  pull.checks = 'SUCCESS';
  approves();
  await auto(on, { isOn: false, ended: 'The repository merges in another way now, so Puffin turned auto merge off.' });
  pull.threads!.push({ id: 'T1', resolved: false, path: 'a.txt', line: 1, comments: [{ id: 'r1', author: 'kim', body: 'Wait.' }] });
  await auto(on, { not: null, way: 'merge' });
  await set(on, true);
  await auto(on, { isOn: true });
  expect(on.one()!.autoMerge).not.toHaveProperty('ended');
  Object.assign(pull, { base: 'release', baseChangedAt: '2026-12-24T10:00:00Z' });
  await auto(on, { isOn: false, ended: 'It goes into another branch now, so Puffin turned auto merge off.' });
  pull.threads![0]!.resolved = true;
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
});

test('turned off while somebody had turned on GitHub’s own meanwhile: it does not say that nothing merges, and that one can be turned off too', async () => {
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true, by: 'puffin' });
  const list = held('Open'); // The list is from before.
  await list.isThere;
  pull.auto = { by: 'sam', way: 'MERGE' };
  expect(await set(on, false)).toBe('Puffin no longer merges it, but sam turned on auto merge at GitHub, so GitHub can still merge it.');
  list.go();
  await auto(on, { isOn: true, by: 'github', who: 'sam' });
  expect(await set(on, false)).toBe('It was done.');
  await auto(on, { isOn: false });
  expect(pull.auto).toBeFalsy();
});

test.each<[string, () => unknown]>([
  ['the repository merges in another way', () => (repo.ways = ['MERGE'])],
  ['it goes into another branch', () => Object.assign(pull, { base: 'release', baseChangedAt: '2026-12-24T10:00:00Z' })],
  ['it was opened again', () => (pull.reopened = 'RE_2')],
])('after a yes for this one, %s: a project that merges by itself keeps away from it', async (_, change) => {
  const on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'nothing', merge: 'by-itself' });
  await auto(on, { isOn: true });
  await set(on, false);
  await auto(on, { isOn: false });
  expect(await set(on, true)).toBe('It was done.');
  await auto(on, { isOn: true });
  change();
  pull.checks = 'SUCCESS';
  approves();
  await auto(on, { isOn: false, ended: expect.stringContaining('so Puffin turned auto merge off') as string });
  const waits = () => on.client.state.plugins.flatMap((one) => one.waits ?? []).filter(({ group }) => group === 'to-merge');
  await eventually(() => expect(waits()).toHaveLength(1)); // It asks, in place of doing it.
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
});

test('GitHub does it where it can: exactly this commit, once, and in the record', async () => {
  byGitHub();
  const on = await shown();
  await auto(on, { isOn: false, by: 'github', can: ['github', 'puffin'], not: null });
  expect(await set(on, true, { commit: 'a'.repeat(40) })).toBe('Look at it again, it changed.');
  expect(await Promise.all([set(on, true), set(on, true)])).toEqual(['It was done.', 'It was done.']);
  await auto(on, { isOn: true, by: 'github', who: 'sam', way: 'squash' });
  expect(pull.auto).toEqual({ by: 'sam', way: 'SQUASH' });
  expect(await set(on, false)).toBe('It was done.');
  await auto(on, { isOn: false });
  expect(pull.auto).toBeNull();
  expect(github.calls.filter((name) => /AutoMerge/.test(name))).toEqual(['AutoMerge', 'NoAutoMerge']);
  expect(await doneOf(on.client)).toMatchObject([
    { what: 'auto-merge', by: 'yes', commit: tip(), url: URL, source: { title: 'Pull request 7' }, facts: ['GitHub merges it into main, as one commit, once the rules of the repository allow it.', 'It went out as sam.'] },
    { what: 'no-auto-merge', by: 'yes', facts: ['GitHub does not merge it by itself any more.', 'It went out as sam.'] },
  ]);
});

test('one that somebody turned on on GitHub is shown, asks nothing of the user, and can be turned off', async () => {
  Object.assign(pull, { auto: { by: 'kim', way: 'MERGE' }, checks: 'SUCCESS', mergeState: 'BLOCKED' });
  approves();
  const on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true });
  await auto(on, { isOn: true, by: 'github', who: 'kim', way: 'merge' });
  await looked();
  expect(on.client.state.plugins.flatMap(({ waits = [] }) => waits).filter(({ group }) => group === 'to-merge')).toEqual([]);
  expect(await wentOut(on.client)).toEqual([]);
  expect(await set(on, false)).toBe('It was done.');
  await auto(on, { isOn: false });
});

test.each<[string, () => void, string]>([
  ['a draft', () => (pull.draft = true), 'It is still a draft.'],
  ['no right to merge', () => (repo.permission = 'READ'), 'The repository does not allow you to merge it.'],
  ['a merge queue', () => (repo.hasQueue = true), 'This branch has a merge queue. Add it to that on GitHub.'],
  ['a clash', () => (pull.mergeState = 'DIRTY'), 'It clashes with the branch that it goes into.'],
  ['nothing in the way', () => {
    pull.checks = 'SUCCESS';
    approves();
  }, 'Nothing is in the way, so you can merge it now.'],
])('it says why it cannot be turned on: %s', async (_, change, not) => {
  change();
  const on = await shown();
  await auto(on, { isOn: false, not });
  expect(await set(on, true)).toBe(not);
  await looked();
  expect([puts(), pull.auto]).toEqual([0, undefined]);
});

test('never for one of somebody else', async () => {
  pull.author = 'kim';
  const { client } = await opened();
  const one = await follow(client);
  await eventually(() => expect(one()).toBeDefined());
  expect(one()).not.toHaveProperty('autoMerge');
  for (const isOn of [true, false]) expect(await refusal(client.call(plugin, 'setAutoMerge', { url: URL, commit: tip(), base: 'main', way: 'squash', by: 'puffin', isOn }))).toBe('Look at it again, it changed.');
});

test.each(['on', 'off'])('turned %s and nobody hears it, or the engine ends: it is not sent again, and it is in the record once', async (to) => {
  const name = to === 'on' ? /^AutoMerge$/ : /^NoAutoMerge$/;
  const word = to === 'on' ? 'yes: auto-merge' : 'yes: no-auto-merge';
  byGitHub();
  if (to === 'off') pull.auto = { by: 'sam', way: 'SQUASH' };
  const on = await shown();
  await auto(on, { isOn: to === 'off' });
  github.fail(name, 'lost');
  expect(await set(on, to === 'on')).toBe('It was done.'); // It looked, and it was there.
  expect(await wentOut(on.client)).toEqual([word]);
  await auto(on, { isOn: to === 'on' });
  pull.auto = to === 'on' ? null : { by: 'sam', way: 'SQUASH' };
  await auto(on, { isOn: to === 'off' });
  github.after = (one) => {
    if (!name.test(one)) return;
    github.after = () => {};
    stop();
  };
  void set(on, to === 'on').catch(() => {});
  await eventually(() => expect(pull.auto).toEqual(to === 'on' ? { by: 'sam', way: 'SQUASH' } : null));
  await sleep(100);
  const { client } = await again();
  await eventually(async () => expect(await wentOut(client)).toEqual([word, word]));
  expect(github.calls.filter((one) => name.test(one))).toHaveLength(2);
});

test('GitHub does not answer or says no: it says so, and nothing is on', async () => {
  byGitHub();
  const on = await shown();
  await auto(on, { by: 'github' });
  github.fail(/^AutoMerge$/, 'away');
  expect(await set(on, true)).toContain('GitHub did not say whether it took this');
  github.fail(/^AutoMerge$/, { says: { data: { enablePullRequestAutoMerge: null }, errors: [{ message: 'Pull request is in clean status' }] } });
  expect(await set(on, true)).toBe('GitHub says: Pull request is in clean status');
  await looked();
  expect([on.one()!.autoMerge!.isOn, await wentOut(on.client)]).toEqual([false, []]);
});

test.each(['closed', 'merged'])('%s while Puffin was off, and open again: it is off', async (how) => {
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true });
  stop();
  pull.state = how.toUpperCase();
  const { one } = await again();
  await eventually(() => expect(github.calls.slice(github.calls.lastIndexOf('Open')).length).toBeGreaterThan(0));
  await looked();
  Object.assign(pull, { state: 'OPEN', checks: 'SUCCESS' });
  approves();
  await eventually(() => expect(one()?.status.is).toBe('to-merge'));
  await looked();
  expect([one()!.autoMerge!.isOn, puts()]).toEqual([false, 0]);
});

test.each([
  { since: 'closed and opened again', after: 'RE_2', isOn: false, merged: 0 },
  { since: 'only opened again before the yes', after: 'RE_1', isOn: true, merged: 1 },
])('$since, while Puffin was off', async ({ after, isOn, merged }) => {
  pull.reopened = 'RE_1';
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true });
  stop();
  Object.assign(pull, { reopened: after, checks: 'SUCCESS' }); // Both happened before Puffin looked, so it is just open.
  approves();
  const { one } = await again();
  if (isOn) await eventually(() => expect(pull.state).toBe('MERGED'));
  else await eventually(() => expect(one()?.autoMerge).toMatchObject({ isOn, ended: 'It was closed and opened again, so Puffin turned auto merge off.' }));
  await looked();
  expect(puts()).toBe(merged);
});

test.each(['refuses', 'does not answer'])('GitHub %s: a project that merges by itself still does not merge the one that was taken out', async (how) => {
  byGitHub();
  const on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'nothing', merge: 'by-itself' });
  await auto(on, { isOn: true });
  await set(on, false);
  await auto(on, { isOn: false, by: 'github' });
  github.fail(/^AutoMerge$/, how === 'refuses' ? { says: { data: { enablePullRequestAutoMerge: null }, errors: [{ message: 'Not now' }] } } : 'away');
  expect(await set(on, true)).not.toBe('It was done.');
  pull.checks = 'SUCCESS';
  pull.mergeState = 'CLEAN';
  approves();
  const waits = () => on.client.state.plugins.flatMap((one) => one.waits ?? []).filter(({ group }) => group === 'to-merge');
  await eventually(() => expect(waits()).toHaveLength(1)); // It asks, in place of doing it.
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
});

test('GitHub’s auto merge is not turned off with another account that is signed in by then', async () => {
  byGitHub();
  pull.auto = { by: 'sam', way: 'SQUASH' };
  const on = await shown();
  await auto(on, { isOn: true, by: 'github' });
  github.holds = (name) => (name === 'Open' ? new Promise(() => {}) : undefined); // The list still has it as the user's own.
  github.me = 'kim';
  expect(await set(on, false)).toBe('Look at it again, it changed.');
  expect([github.calls.filter((name) => name === 'NoAutoMerge'), pull.auto]).toEqual([[], { by: 'sam', way: 'SQUASH' }]);
  github.holds = () => undefined;
});

test('it is there after a restart, and goes with the project', async () => {
  const on = await shown();
  await set(on, true);
  await auto(on, { isOn: true });
  stop();
  const { client, one } = await again();
  await eventually(() => expect(one()?.autoMerge).toMatchObject({ isOn: true, by: 'puffin' }));
  await client.ask('removeProject', { projectId: on.projectId });
  await client.ask('restoreProject', { projectId: on.projectId });
  await eventually(() => expect(one()?.autoMerge).toMatchObject({ isOn: false }));
});

test('when GitHub refuses the merge itself, that comes to the user, also where agents are off', async () => {
  const on = await shown();
  await set(on, true);
  github.fail(/^PUT .*\/merge$/, { status: 405, body: { message: 'Merging is blocked.' } }, 99);
  pull.checks = 'SUCCESS';
  approves();
  await eventually(() => expect(on.client.state.plugins.flatMap(({ waits = [] }) => waits)).toMatchObject([{ group: 'to-merge', problem: { message: 'GitHub says: Merging is blocked.' } }]));
  await looked();
  expect(puts()).toBe(1);
});

test('where the project merges by itself it shows as on, and turning it off takes this one out of that', async () => {
  const on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'nothing', merge: 'by-itself' });
  await auto(on, { isOn: true, by: 'puffin', who: null, not: null });
  expect(await set(on, false)).toBe('It was done.');
  await auto(on, { isOn: false, by: 'puffin', not: null });
  pull.checks = 'SUCCESS';
  approves();
  const waits = () => on.client.state.plugins.flatMap((one) => one.waits ?? []).filter(({ group }) => group === 'to-merge');
  await eventually(() => expect(waits()).toHaveLength(1)); // It asks, in place of doing it.
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
  // Nothing of it was at GitHub to turn off.
  expect([github.calls.filter((name) => /AutoMerge/.test(name)), await wentOut(on.client)]).toEqual([[], []]);
});

test.each([
  { chosen: 'on', isAway: false },
  { chosen: 'on', isAway: true },
  { chosen: 'off', isAway: false },
])('turned $chosen for this one and then closed, also while Puffin was off ($isAway): open again, a project that merges by itself keeps away from it', async ({ chosen, isAway }) => {
  let on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'nothing', merge: 'by-itself' });
  await auto(on, { isOn: true });
  await set(on, false);
  await auto(on, { isOn: false });
  if (chosen === 'on') {
    await set(on, true);
    await auto(on, { isOn: true });
  }
  if (isAway) stop();
  pull.state = 'CLOSED';
  if (isAway) on = { ...on, ...(await again()) };
  await eventually(() => expect(github.calls.slice(github.calls.lastIndexOf('Open')).length).toBeGreaterThan(0));
  await looked();
  Object.assign(pull, { state: 'OPEN', checks: 'SUCCESS', mergeState: 'CLEAN' });
  approves();
  const waits = () => on.client.state.plugins.flatMap((one) => one.waits ?? []).filter(({ group }) => group === 'to-merge');
  await eventually(() => expect(waits()).toHaveLength(1)); // It asks, in place of doing it.
  await looked();
  expect([on.one()!.autoMerge!.isOn, puts(), pull.state]).toEqual([false, 0, 'OPEN']);
});

test('turned off and on again where the project merges by itself: Puffin merges it', async () => {
  const on = await shown();
  await on.client.call(plugin, 'setPulls', { repositoryId: on.repositoryId, isOn: true, own: 'nothing', merge: 'by-itself' });
  await auto(on, { isOn: true });
  await set(on, false);
  await auto(on, { isOn: false });
  expect(await set(on, true)).toBe('It was done.');
  await auto(on, { isOn: true });
  pull.checks = 'SUCCESS';
  approves();
  await eventually(() => expect(pull.state).toBe('MERGED'));
});

const sameRepo = () => {
  repo.ways = ['SQUASH', 'MERGE'];
};

test('without waiting for an approval it merges once the checks passed, the way that was chosen, and a request for changes still holds it', async () => {
  sameRepo();
  const on = await shown();
  await auto(on, { ways: ['squash', 'merge'], can: ['puffin'] });
  expect(await set(on, true, { way: 'rebase' })).toBe('Look at it again, it changed.'); // The repository does not allow it.
  expect(await set(on, true, { waitsFor: { approval: false, checks: false } })).toContain('It has to wait for an approval, for the checks, or for both.');
  approves('noor', tip());
  pull.reviews[0]!.event = 'REQUEST_CHANGES';
  expect(await set(on, true, { way: 'merge', waitsFor: { approval: false, checks: true } })).toBe('It was done.');
  await auto(on, { isOn: true, way: 'merge', waitsFor: { approval: false, checks: true } });
  pull.checks = 'SUCCESS';
  await looked();
  expect([puts(), pull.state]).toEqual([0, 'OPEN']);
  pull.reviews.length = 0;
  await eventually(() => expect(pull.state).toBe('MERGED'));
  expect(pull.merged!.way).toBe('merge');
  await eventually(async () => expect((await doneOf(on.client))[0]!.facts).toContain('You did not make it wait for this: Nobody else who can write there approved exactly the last commit. Your own approval and that of a bot do not count.'));
  expect((await doneOf(on.client))[0]!.facts).not.toContain('All checks passed on it, and no comment was open.');
});

test('without waiting for the checks it merges once it is approved, also while one failed, and ticking them again holds it', async () => {
  Object.assign(pull, { checks: 'FAILURE', mergeState: 'BLOCKED' }); // A rule of the repository holds it, which nothing goes over.
  const on = await shown();
  expect(await set(on, true)).toBe('It was done.');
  approves();
  await looked();
  expect(puts()).toBe(0);
  expect(await set(on, true, { waitsFor: { approval: true, checks: false } })).toBe('It was done.');
  await looked();
  expect(puts()).toBe(0);
  pull.mergeState = 'UNSTABLE';
  await on.client.call(plugin, 'refreshPull', { url: URL });
  await eventually(() => expect(pull.state).toBe('MERGED'));
  expect(puts()).toBe(1);
});

test('a yes from before the user could choose what it waits for means both', () => {
  const kept = { repositoryId: 'r', base: 'main', way: 'squash', reopened: null };
  const store = { get: (key: string) => (key === `auto-merge:${URL}` ? kept : undefined) };
  const merging = new AutoMerging({ host: { store } } as unknown as Tools, () => ({}) as never, () => Promise.resolve(null), () => false, {} as never);
  expect([merging.isOn(URL), merging.waitsFor(URL), merging.wayOf(URL)]).toEqual([true, { approval: true, checks: true }, 'squash']);
});
