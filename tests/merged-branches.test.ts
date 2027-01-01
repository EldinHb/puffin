import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect } from 'vitest';
import type { AnyPull, EndedPull } from '../src/plugins/git/contract.ts';
import { Ended } from '../src/plugins/git/ended.ts';
import { eventually, folder, online, openTrusted, stop, type TestClient } from './engine-client.ts';
import { AT, asksRemote, drafted, github, last, open, opened, plugin, refusal, repo, run } from './github-client.ts';
import type { Pull } from './github.ts';
import { inParts } from './parts.ts';
import { doneOf } from './went-out.ts';
import { git, gitIn, home, project, write } from './worktree-client.ts';

// What becomes of a pull request of the user after it ends: what stays to be seen, and the removal of its branch when
// they chose that, whoever merged it. With the stand-in for GitHub and real git.
const { test } = inParts(4);

const URL = (number: number) => `https://github.com/${AT}/pull/${number}`;
const CHOSEN = 'Its pull request was merged, and you chose that its branch is removed then.';
const BOTH: ('here' | 'there')[] = ['here', 'there'];

async function follow(client: TestClient, url: string) {
  const all = await client.watch(plugin, 'allPulls', {});
  return () => last(all)?.pulls.find(({ source }) => source.url === url);
}
async function endedIn(client: TestClient, chatId: string) {
  const all = await client.watch(plugin, 'endedPulls', { chatId });
  return () => last(all)?.pulls;
}
const after = (one: () => AnyPull | undefined, value: Partial<NonNullable<AnyPull['after']>>) => eventually(() => expect(one()?.after).toMatchObject(value));
const ends = (ended: () => EndedPull[] | undefined, value: object) => eventually(() => expect(ended()).toMatchObject([value]));

/** A chat of which the work went into a pull request from the branch "warm". */
async function pulled() {
  asksRemote();
  const made = await drafted();
  await open(made.client, made.item);
  await eventually(() => expect(repo.pulls).toHaveLength(1));
  const pull = repo.pulls[0]!;
  const url = URL(pull.number);
  const one = await follow(made.client, url);
  await eventually(() => expect(one()?.after).toEqual({ removes: false, byGitHub: false, not: null }));
  return { ...made, pull, url, one };
}
const choose = (client: TestClient, url: string, removes = true) => client.call(plugin, 'setRemoves', { url, removes });
const onRemote = () => gitIn(repo.git, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
const here = () => git('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
/** As somebody who clicks "Squash and merge" on the website. */
function merged(pull: Pull, by = 'noor') {
  const tip = gitIn(repo.git, 'rev-parse', pull.head);
  const oid = gitIn(repo.git, 'commit-tree', `${tip}^{tree}`, '-p', gitIn(repo.git, 'rev-parse', 'main'), '-m', 'Squashed');
  gitIn(repo.git, 'update-ref', 'refs/heads/main', oid);
  Object.assign(pull, { state: 'MERGED', mergedBy: by, merged: { oid, way: 'squash' }, mergedHead: tip });
  return { tip, oid };
}
/** Pushed to the pull request after it was merged, or before nobody looked. */
function pushed(branch: string) {
  const other = join(home, 'other');
  gitIn(home, 'clone', '-q', '-b', branch, repo.git, other);
  write('other.txt', 'x\n', other);
  gitIn(other, 'add', '.');
  gitIn(other, 'commit', '-qm', 'Other');
  gitIn(other, 'push', '-q', 'origin', branch);
}
const again = async () => {
  await run();
  return online();
};

test('merged on the website while Puffin was off, the branch goes here and on the remote, its commits stay, and it stays to be seen', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  const { repositoryId } = one()!;
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  const { tip, oid } = merged(pull);
  const next = await again();
  const ended = await endedIn(next, chatId);
  await ends(ended, { repositoryId, state: 'merged', by: 'noor', byPuffin: false, commit: oid, base: 'main', branch: 'warm', source: { url, number: pull.number }, there: { is: 'removed' }, here: { is: 'removed' } });
  expect([onRemote(), here()]).toEqual([['main'], ['main']]);
  expect(gitIn(project, 'for-each-ref', '--format=%(objectname)', 'refs/puffin/removed/')).toContain(tip);
  const removals = (await doneOf(next)).filter(({ facts }) => facts.includes(CHOSEN));
  expect(removals.map(({ what, by, commit }) => [what, by, commit])).toEqual([['push', 'yes', tip], ['push', 'yes', tip]].slice(0, removals.length));
  expect(removals.length).toBeGreaterThan(0);
  // Also the next day, after a restart.
  stop();
  const later = await again();
  await ends(await endedIn(later, chatId), { state: 'merged', there: { is: 'removed' }, here: { is: 'removed' } });
});

test('a side that cannot go stays with why, the other still goes, and the click removes it once it can', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  git('switch', '-q', 'warm');
  merged(pull);
  const ended = await endedIn(client, chatId);
  await ends(ended, { there: { is: 'removed' }, here: { is: 'stays', why: 'It is open in your folder. Switch to another branch first.', canRemove: true } });
  expect(here()).toContain('warm');
  // Switching does not remove it by itself: what stayed waits for the click.
  git('switch', '-q', 'main');
  await client.call(plugin, 'removeMerged', { url, sides: BOTH });
  await ends(ended, { there: { is: 'removed' }, here: { is: 'removed' } });
  expect(here()).toEqual(['main']);
});

test('a branch with newer commits than were merged stays, and without the choice nothing goes', async () => {
  const { chatId, pull } = await pulled();
  stop();
  merged(pull);
  pushed('warm');
  const next = await again();
  const ended = await endedIn(next, chatId);
  await ends(ended, { there: { is: 'stays', why: 'warm has other commits on origin than those that were merged, so it stays there.', canRemove: false }, here: { is: 'stays', why: null, canRemove: true } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
  // The click removes what is safe, and only that.
  await next.call(plugin, 'removeMerged', { url: URL(pull.number), sides: BOTH });
  await ends(ended, { there: { is: 'stays' }, here: { is: 'removed' } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main']]);
});

test('closed without a merge, the choice is gone and both sides stay', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  pull.state = 'CLOSED';
  const ended = await endedIn(client, chatId);
  await ends(ended, { state: 'closed', by: null, there: { is: 'stays', canRemove: false }, here: { is: 'stays', canRemove: false } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
  expect(await refusal(client.call(plugin, 'removeMerged', { url, sides: BOTH }))).toBe('It was closed without being merged, so Puffin does not remove its branch.');
  // Opened again, the choice does not come back by itself.
  Object.assign(pull, { state: 'OPEN', reopened: 'RE_1', reopenedAt: new Date().toISOString() });
  await client.call(plugin, 'refreshPull', { url });
  await after(one, { removes: false });
});

test('a pause holds what goes by itself, also over a restart, and one that was begun before a crash is finished without a second removal', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  await client.call(plugin, 'pausePulls', { isPaused: true });
  merged(pull);
  const ended = await endedIn(client, chatId);
  const waits = { is: 'going', why: 'Waits while pull requests are paused.', canRemove: true };
  await ends(ended, { there: waits, here: waits });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
  stop();
  // As after an engine that ended right after the removal on the remote, before it wrote that down.
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.prepare(`update setting set value = json_set(value, '$.isBegunThere', json('true')) where name like '%ended:%'`).run();
  db.close();
  gitIn(repo.git, 'update-ref', '-d', 'refs/heads/warm');
  const next = await again();
  const later = await endedIn(next, chatId);
  await ends(later, { there: { is: 'removed' }, here: waits });
  await next.call(plugin, 'pausePulls', { isPaused: false });
  await ends(later, { there: { is: 'removed' }, here: { is: 'removed' } });
  expect(here()).toEqual(['main']);
  const removals = (await doneOf(next)).filter(({ what, facts }) => what === 'push' && facts.includes(CHOSEN));
  expect(new Set(removals.map(({ id }) => id)).size).toBe(removals.length);
  expect(removals.length).toBeGreaterThan(0);
});

test('a branch into which another open pull request goes cannot be chosen, and stays on the remote when that came later', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  const onTop: Pull = { ...pull, number: 900, title: 'On top', head: 'main', base: 'warm', headOid: gitIn(repo.git, 'rev-parse', 'main'), author: 'noor', reviews: [] };
  repo.pulls.push(onTop);
  await client.call(plugin, 'refreshPull', { url });
  await after(one, { removes: false, not: 'Pull request #900 is open and goes into it, so it stays.' });
  expect(await refusal(choose(client, url))).toBe('Pull request #900 is open and goes into it, so it stays.');
  merged(pull);
  const ended = await endedIn(client, chatId);
  await ends(ended, { there: { is: 'unknown' }, here: { is: 'unknown' } });
  await client.call(plugin, 'removeMerged', { url, sides: BOTH });
  await ends(ended, { there: { is: 'stays', why: 'Pull request #900 is open and goes into it, so it stays.' }, here: { is: 'removed' } });
  expect(onRemote()).toContain('warm');
});

test('GitHub removed it by itself, and one that ended before Puffin kept track is removed with the click', async () => {
  asksRemote();
  repo.deletesBranch = true;
  git('switch', '-q', '-c', 'old', 'main');
  write('old.txt', 'old\n');
  git('add', '.');
  git('commit', '-qm', 'Old');
  git('push', '-q', 'origin', 'old');
  git('switch', '-q', 'main');
  const pull: Pull = { number: 5, title: 'Old', body: '', state: 'OPEN', head: 'old', headOid: git('rev-parse', 'old'), base: 'main', from: AT, draft: false, author: 'sam', reviews: [] };
  repo.pulls.push(pull);
  merged(pull, 'sam');
  gitIn(repo.git, 'update-ref', '-d', 'refs/heads/old');
  const { client } = await opened();
  expect(here()).toContain('old');
  await client.call(plugin, 'removeMerged', { url: URL(5), sides: BOTH });
  await eventually(() => expect(here()).toEqual(['main']));
  expect(github.calls).toContain('Now');
});

test('a removal that ran is not claimed again for a branch that somebody else removed later', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  git('switch', '-q', 'warm');
  merged(pull);
  const ended = await endedIn(client, chatId);
  await ends(ended, { there: { is: 'removed' }, here: { is: 'stays' } });
  git('switch', '-q', 'main');
  git('branch', '-q', '-D', 'warm');
  const removals = async (next: TestClient) => (await doneOf(next)).filter(({ facts }) => facts.includes(CHOSEN)).length;
  const before = await removals(client);
  stop();
  const later = await again();
  await ends(await endedIn(later, chatId), { there: { is: 'removed' }, here: { is: 'none' } });
  expect(await removals(later)).toBe(before);
});

test('closed, then opened again and merged while Puffin was off, it shows as merged and nothing goes unasked', async () => {
  const { client, chatId, url, pull } = await pulled();
  pull.state = 'CLOSED';
  await ends(await endedIn(client, chatId), { state: 'closed' });
  stop();
  merged(pull);
  const next = await again();
  await ends(await endedIn(next, chatId), { state: 'merged', by: 'noor', source: { url }, there: { is: 'stays', canRemove: true }, here: { is: 'stays', canRemove: true } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
});

test('the choice taken back while it waits: nothing goes, and it does not go on saying that it will', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  await client.call(plugin, 'pausePulls', { isPaused: true });
  merged(pull);
  const ended = await endedIn(client, chatId);
  const waits = { is: 'going', why: 'Waits while pull requests are paused.' };
  await ends(ended, { there: waits, here: waits });
  await choose(client, url, false);
  await ends(ended, { there: { is: 'stays', why: null, canRemove: true }, here: { is: 'stays', why: null, canRemove: true } });
  await client.call(plugin, 'pausePulls', { isPaused: false });
  await ends(ended, { there: { is: 'stays' }, here: { is: 'stays' } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
});

test('the engine ends between the merge and the removal: it is Puffin’s merge, and the branch goes after the restart', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  Object.assign(pull, { checks: 'SUCCESS', reviews: [{ url: 'r', body: '', author: 'noor', event: 'APPROVE', commit: pull.headOid, comments: [] }] });
  await client.call(plugin, 'refreshPull', { url });
  await eventually(() => expect(one()?.merge?.stops).toEqual([]));
  const { commit, base, way } = one()!.merge!;
  github.after = (name) => {
    if (!/^PUT .*\/merge$/.test(name)) return;
    github.after = () => {};
    stop();
  };
  void client.call(plugin, 'mergePull', { url, commit, base, way, removes: true }).catch(() => {});
  await eventually(() => expect(pull.state).toBe('MERGED'));
  expect(onRemote()).toContain('warm');
  const next = await again();
  await ends(await endedIn(next, chatId), { state: 'merged', byPuffin: true, there: { is: 'removed' }, here: { is: 'removed' } });
  expect([onRemote(), here()]).toEqual([['main'], ['main']]);
  expect(github.calls.filter((name) => /^PUT .*\/merge$/.test(name))).toHaveLength(1);
});

test('commits here that were never pushed stay, also with the choice', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  merged(pull);
  git('switch', '-q', 'warm');
  write('later.txt', 'later\n');
  git('add', '.');
  git('commit', '-qm', 'Later');
  const later = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  const next = await again();
  await ends(await endedIn(next, chatId), { there: { is: 'removed' }, here: { is: 'stays', why: 'warm on this computer is not at what was merged, so it stays.', canRemove: false } });
  expect(git('rev-parse', 'warm')).toBe(later);
});

test('from a fork, the branch on GitHub’s side stays, and the one on this computer can go', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  github.repos.set('kim/greenhouse', { ...repo, pulls: [] });
  pull.from = 'kim/greenhouse';
  await client.call(plugin, 'refreshPull', { url });
  await after(one, { removes: false, not: 'Its branch is in another repository, so Puffin does not remove it.' });
  merged(pull);
  const ended = await endedIn(client, chatId);
  await ends(ended, { state: 'merged' });
  await client.call(plugin, 'removeMerged', { url, sides: BOTH });
  await ends(ended, { there: { is: 'stays', canRemove: false }, here: { is: 'removed' } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main']]);
});

test.each(['develop', 'release/2'])('a branch that people share, “%s”, is never chosen and never removed', async (branch) => {
  asksRemote();
  git('switch', '-q', '-c', branch, 'main');
  write('shared.txt', 'x\n');
  git('add', '.');
  git('commit', '-qm', 'Shared');
  git('push', '-q', 'origin', branch);
  git('switch', '-q', 'main');
  const pull: Pull = { number: 5, title: 'Shared', body: '', state: 'OPEN', head: branch, headOid: git('rev-parse', branch), base: 'main', from: AT, draft: false, author: 'sam', reviews: [] };
  repo.pulls.push(pull);
  const { client } = await opened();
  const url = URL(5);
  const one = await follow(client, url);
  await after(one, { removes: false, not: 'Puffin does not remove the default branch or a branch that people share.' });
  expect(await refusal(choose(client, url))).toBe('Puffin does not remove the default branch or a branch that people share.');
  merged(pull, 'noor');
  await client.call(plugin, 'removeMerged', { url, sides: BOTH });
  expect([onRemote().includes(branch), here().includes(branch)]).toEqual([true, true]);
});

test('one that ended before Puffin wrote down how: the card does not go on looking for ever', async () => {
  const { chatId, url, pull } = await pulled();
  stop();
  merged(pull);
  const next = await again();
  await ends(await endedIn(next, chatId), { state: 'merged' });
  await eventually(() => {
    const db = new DatabaseSync(join(folder, 'puffin.db'), { readOnly: true });
    const chats = db.prepare('select body from chat').all();
    db.close();
    expect(JSON.stringify(chats)).toContain('endedAt\\":');
  });
  stop();
  // As stored by a version from before: the chat knows that it was merged, and there is no record of it.
  const db = new DatabaseSync(join(folder, 'puffin.db'));
  db.prepare(`delete from setting where name like '%ended:%' or name like '%mine:%'`).run();
  db.close();
  const later = await again();
  const ended = await endedIn(later, chatId);
  await ends(ended, { state: 'merged', source: { url }, there: { is: 'stays', canRemove: true }, here: { is: 'stays', canRemove: true } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]); // Nothing goes unasked.
});

test('a branch on this computer that is not exactly at what was merged stays, behind it or ahead of it, and a click removes only what it names', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  pushed('warm'); // A commit on the pull request that this computer does not have.
  merged(pull);
  const next = await again();
  const ended = await endedIn(next, chatId);
  await ends(ended, { there: { is: 'removed' }, here: { is: 'stays', canRemove: false, hasMore: false } });
  git('switch', '-q', 'warm');
  write('later.txt', 'later\n');
  git('add', '.');
  git('commit', '-qm', 'Never pushed');
  git('switch', '-q', 'main');
  await next.call(plugin, 'removeMerged', { url, sides: ['here'] });
  await ends(ended, { there: { is: 'removed' }, here: { is: 'stays', hasMore: true } });
  expect(here()).toEqual(['main', 'warm']);
});

test('what a push goes to has to be the remote of the pull request itself, so a mirror on this computer is left alone', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  const mirror = join(home, 'mirror.git');
  gitIn(home, 'clone', '-q', '--mirror', repo.git, mirror);
  git('remote', 'rename', 'origin', 'upstream');
  git('remote', 'add', 'origin', mirror);
  merged(pull);
  const next = await again();
  await ends(await endedIn(next, chatId), { there: { is: 'stays', why: `What you push to is not ${AT}, where the branch of this pull request is, so it stays there.` }, here: { is: 'removed' } });
  expect(gitIn(mirror, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')).toContain('warm');
});

test('where GitHub removes branches by itself, the choice is only about this computer, also when that setting goes off again', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  repo.deletesBranch = true;
  await client.call(plugin, 'refreshPull', { url });
  await after(one, { byGitHub: true });
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  repo.deletesBranch = false;
  merged(pull);
  const next = await again();
  await ends(await endedIn(next, chatId), { there: { is: 'stays', why: null, canRemove: true }, here: { is: 'removed' } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main']]);
});

test('closed and opened again while Puffin was off, the choice from before removes nothing', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  Object.assign(pull, { reopened: 'RE_1', reopenedAt: '2099-01-01T00:00:00Z' });
  merged(pull);
  const next = await again();
  await ends(await endedIn(next, chatId), { state: 'merged', there: { is: 'stays', canRemove: true }, here: { is: 'stays', canRemove: true } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
});

test('a side that was removed stays removed while the remote cannot be reached for the other one', async () => {
  const { client, chatId, url, pull } = await pulled();
  merged(pull);
  const ended = await endedIn(client, chatId);
  await ends(ended, { there: { is: 'stays' }, here: { is: 'stays' } });
  await client.call(plugin, 'removeMerged', { url, sides: ['there'] });
  await ends(ended, { there: { is: 'removed' }, here: { is: 'stays' } });
  expect(here()).toContain('warm');
  renameSync(repo.git, `${repo.git}.away`);
  try {
    await client.call(plugin, 'removeMerged', { url, sides: ['here'] });
    await ends(ended, { there: { is: 'removed' }, here: { is: 'removed' } });
    expect(here()).toEqual(['main']);
  } finally {
    renameSync(`${repo.git}.away`, repo.git);
  }
});

test('with two folders of the repository, the branch goes in the one that it was opened from', async () => {
  asksRemote();
  const twin = join(home, 'twin');
  gitIn(home, 'clone', '-q', repo.git, twin);
  gitIn(twin, 'remote', 'set-url', 'origin', `git@github.com:${AT}.git`);
  await opened(twin); // The folder that Puffin looks at first.
  const made = await drafted();
  await open(made.client, made.item);
  await eventually(() => expect(repo.pulls).toHaveLength(1));
  const url = URL(repo.pulls[0]!.number);
  gitIn(twin, 'fetch', '-q', 'origin', 'warm:warm');
  const one = await follow(made.client, url);
  await after(one, { removes: false });
  await choose(made.client, url);
  await after(one, { removes: true });
  merged(repo.pulls[0]!);
  await ends(await endedIn(made.client, made.chatId), { there: { is: 'removed' }, here: { is: 'removed' } });
  expect(here()).toEqual(['main']);
  expect(gitIn(twin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')).toContain('warm');
});

test('one that was opened elsewhere, with two folders of the repository: nothing goes on this computer', async () => {
  asksRemote();
  git('switch', '-q', '-c', 'old', 'main');
  write('old.txt', 'old\n');
  git('add', '.');
  git('commit', '-qm', 'Old');
  git('push', '-q', 'origin', 'old');
  git('switch', '-q', 'main');
  git('worktree', 'add', '-q', '../again');
  const pull: Pull = { number: 5, title: 'Old', body: '', state: 'OPEN', head: 'old', headOid: git('rev-parse', 'old'), base: 'main', from: AT, draft: false, author: 'sam', reviews: [] };
  repo.pulls.push(pull);
  const { client } = await opened();
  await openTrusted(client, `${project}/../again`);
  const one = await follow(client, URL(5));
  await after(one, { removes: false });
  merged(pull, 'sam');
  await client.call(plugin, 'removeMerged', { url: URL(5), sides: BOTH });
  await eventually(() => expect(onRemote()).toEqual(['main']));
  expect(here()).toContain('old');
  // What the other folder has says nothing of this one, also after the one on the remote went.
  const db = new DatabaseSync(join(folder, 'puffin.db'), { readOnly: true });
  const records = db.prepare(`select value from setting where name like '%ended:%'`).all().map(({ value }) => JSON.parse(String(value)) as object);
  db.close();
  expect(records).toMatchObject([{ there: { is: 'removed' }, here: { is: 'stays', canRemove: false, why: expect.stringContaining('cannot tell in which of your folders') as string } }]);
});

test('without a remote that can be chosen nobody says that the branch on GitHub is gone, and it goes once there is one', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  stop();
  git('remote', 'rename', 'origin', 'upstream');
  git('remote', 'add', 'backup', join(home, 'nowhere.git'));
  merged(pull);
  const next = await again();
  const ended = await endedIn(next, chatId);
  await ends(ended, { there: { is: 'unknown', canRemove: true }, here: { is: 'removed' } });
  expect(onRemote()).toContain('warm');
  git('config', 'remote.pushDefault', 'upstream');
  await next.call(plugin, 'removeMerged', { url, sides: ['there'] });
  await ends(ended, { there: { is: 'removed' }, here: { is: 'removed' } });
  expect(onRemote()).toEqual(['main']);
});

test('the choice can be taken back while GitHub has not said yet how it ended', async () => {
  const { client, chatId, url, pull, one } = await pulled();
  await choose(client, url);
  await after(one, { removes: true });
  let answer = () => {};
  const held = new Promise<void>((go) => (answer = go));
  github.holds = (name) => (name === 'Now' ? held : undefined);
  merged(pull);
  await client.call(plugin, 'refreshPull', { url });
  await eventually(() => expect(one()?.state).not.toBe('open'));
  await choose(client, url, false);
  answer();
  await ends(await endedIn(client, chatId), { there: { is: 'stays' }, here: { is: 'stays' } });
  expect([onRemote(), here()]).toEqual([['main', 'warm'], ['main', 'warm']]);
});

test('a merge that GitHub refuses takes back only its own choice, not one that was made meanwhile', async () => {
  const { client, url, pull, one } = await pulled();
  await choose(client, url);
  Object.assign(pull, { checks: 'SUCCESS', reviews: [{ url: 'r', body: '', author: 'noor', event: 'APPROVE', commit: pull.headOid, comments: [] }] });
  await client.call(plugin, 'refreshPull', { url });
  await eventually(() => expect(one()?.merge?.stops).toEqual([]));
  const { commit, base, way } = one()!.merge!;
  const PUT = /^PUT .*\/merge$/;
  let answer = () => {};
  const held = new Promise<void>((go) => (answer = go));
  github.holds = (name) => (PUT.test(name) ? held : undefined);
  github.fail(PUT, { status: 405, body: { message: 'Merging is blocked.' } });
  const asked = refusal(client.call(plugin, 'mergePull', { url, commit, base, way, removes: true }));
  await eventually(() => expect(github.calls.some((name) => PUT.test(name))).toBe(true));
  await choose(client, url, false);
  answer();
  expect(await asked).toContain('Merging is blocked.');
  await after(one, { removes: false });
});

test.each(['mergePull', 'setAutoMerge'] as const)('the branch is kept after all while %s still asks GitHub: the older yes does not delete it', async (call) => {
  const { client, url, pull, one } = await pulled();
  if (call === 'mergePull') Object.assign(pull, { checks: 'SUCCESS', reviews: [{ url: 'r', body: '', author: 'noor', event: 'APPROVE', commit: pull.headOid, comments: [] }] });
  await choose(client, url);
  await client.call(plugin, 'refreshPull', { url });
  await eventually(() => expect(call === 'mergePull' ? one()?.merge?.stops : one()?.autoMerge?.not).toEqual(call === 'mergePull' ? [] : null));
  const { commit, base, way } = one()!.autoMerge!;
  let answer = () => {};
  const held = new Promise<void>((go) => (answer = go));
  let isAsked = false;
  github.holds = (name) => {
    if (name !== 'Now') return undefined;
    isAsked = true;
    return held;
  };
  const asked = refusal(call === 'mergePull' ? client.call(plugin, call, { url, commit, base, way, removes: true }) : client.call(plugin, call, { url, commit, base, way, by: 'puffin', isOn: true, removes: true }));
  await eventually(() => expect(isAsked).toBe(true));
  await choose(client, url, false);
  answer();
  expect(await asked).toContain('Look at it again, it changed.');
  await after(one, { removes: false });
  expect([pull.state, one()?.autoMerge?.isOn]).toEqual(['OPEN', false]);
});

test('a choice that was only about this computer does not grow to the remote for the next pull request', async () => {
  const { client, url, one } = await pulled();
  repo.deletesBranch = true;
  await client.call(plugin, 'refreshPull', { url });
  await after(one, { byGitHub: true });
  await choose(client, url);
  await after(one, { removes: true });
  repo.deletesBranch = false;
  repo.pulls.push({ number: 900, title: 'Next', body: '', state: 'OPEN', head: 'warm', headOid: gitIn(repo.git, 'rev-parse', 'warm'), base: 'main', from: AT, draft: false, author: 'sam', reviews: [] });
  await client.call(plugin, 'refreshPull', { url });
  await after(await follow(client, URL(900)), { removes: false, byGitHub: false });
});

test('a chat that has the branch in another folder does not hear that it was removed there', () => {
  const url = URL(1);
  const gone = { is: 'removed', why: null, canRemove: false };
  const kept = { source: { kind: 'pull-request', url }, repositoryId: 'one', hereId: 'one', state: 'merged', at: 1, by: 'noor', byPuffin: false, commit: null, base: 'main', branch: 'warm', there: gone, here: gone, chatId: null, due: [] };
  const chat = (repositoryId: string, isGone?: boolean) => ({ repositories: [{ repositoryId, branches: [{ name: 'warm', base: 'main', isGone, pull: { url, number: 1 } }] }] });
  const chats: Record<string, ReturnType<typeof chat>> = { same: chat('one'), other: chat('two'), without: chat('two', true) };
  const store = { get: (key: string) => (key === `ended:${url}` ? kept : undefined), list: (prefix: string) => (prefix === 'ended:' ? [{ key: `ended:${url}`, value: kept }] : []), write: () => {} };
  const ended = new Ended({ host: { store, chats: { get: (id: string) => chats[id] } }, goOn: () => {} } as never, () => ({ find: () => undefined, wake: () => {} }) as never, () => Promise.reject(new Error('not asked')), { madeIn: () => null, foldersOf: () => Promise.resolve([]) });
  const hereIn = (chatId: string) => {
    let said: EndedPull | undefined;
    ended.follow(chatId, ({ pulls }) => (said = pulls[0]))();
    return said!.here;
  };
  expect(hereIn('same')).toEqual(gone);
  expect(hereIn('other')).toMatchObject({ is: 'stays', canRemove: false, why: expect.stringContaining('another one') as string });
  expect(hereIn('without')).toMatchObject({ is: 'none' });
});
