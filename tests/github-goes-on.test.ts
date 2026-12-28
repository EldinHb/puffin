import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import type { ResultItem, TeamItem } from '../src/protocol/index.ts';
import { eventually, hire, naming, stop } from './engine-client.ts';
import { accepted, AT, connected, drafted, github, inputs, open, plugin, pullItems, refusal, repo, run, second, works } from './github-client.ts';
import type { Repo } from './github.ts';
import { doneOf, wentOut } from './went-out.ts';
import { git, gitIn, home, project, settled, write } from './worktree-client.ts';

// A chat goes on after its pull request is open: more work goes to it after a click, and a pull request comes from any branch.

const onGitHub = (branch = 'warm') => gitIn(repo.git, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
const here = (branch = 'warm') => git('rev-parse', branch);
const posts = () => github.calls.filter((name) => /^P(OST|ATCH)/.test(name)).length;

/** The pull request is open, and the next work of the chat is accepted on top of its branch. */
async function wentOn() {
  const made = await drafted();
  const { client, chatId } = made;
  await open(client, made.item);
  works((input) => writeFileSync(join(input.repositories[0].folder, 'more.txt'), 'more\n'));
  await client.ask('sendMessage', { chatId, text: 'Make it warmer' });
  await settled(client, chatId, 3);
  const result = client.chat(chatId).items.findLast((item): item is ResultItem => item.kind === 'result')!;
  await client.ask('acceptResult', naming(result));
  const { repositoryId } = result.repositories[0]!;
  const list = async () => (await client.ask('loadBranches', { chatId, looks: true })).repositories[0]!.branches.find(({ name }) => name === 'warm')!;
  const { pull, toPush } = await list();
  const params = { ...naming(result), repositoryId, url: pull!.url, commit: toPush!.commit, count: toPush!.count };
  return { ...made, result, list, params, push: (more: object = {}) => client.call(plugin, 'pushToPull', { ...params, ...more }), before: onGitHub() };
}

/** The remote is not in the temporary folder, where Puffin asks none. */
function asksRemote() {
  const base = join(import.meta.dirname, '../.test-work');
  mkdirSync(base, { recursive: true });
  const place = realpathSync.native(mkdtempSync(join(base, 'g-')));
  onTestFinished(() => rmSync(place, { recursive: true, force: true }));
  gitIn(home, 'config', '--global', '--remove-section', `url.${repo.git}`);
  Object.assign(repo, github.add(home, AT, place));
  github.repos.set(AT, repo);
  git('push', '-q', 'origin', 'main');
}

/** Somebody else has a clone. */
function other(work: (folder: string) => void) {
  const folder = join(home, 'other');
  gitIn(home, 'clone', '-q', '-b', 'warm', repo.git, folder);
  work(folder);
}
function commitIn(folder: string, path: string) {
  write(path, `${path}\n`, folder);
  gitIn(folder, 'add', path);
  gitIn(folder, 'commit', '-qm', path, '--', path);
}

test('the accepted work goes to its pull request after a click, once, and nothing that came later', async () => {
  const { client, list, params, push, before, commit } = await wentOn();
  expect([before, params.count, params.commit]).toEqual([commit, 1, here()]);
  expect((await list()).toPush!.result).toEqual({ turnId: params.turnId, itemId: params.itemId });
  // Accept alone sends nothing.
  expect(await wentOut(client)).toEqual(['yes: push', 'yes: open']);
  git('switch', '-q', 'warm');
  commitIn(project, 'later.txt');
  await push();
  expect([onGitHub(), git('log', '-1', '--format=%s', 'warm')]).toEqual([params.commit, 'later.txt']);
  await push(); // Twice is once.
  expect(await wentOut(client, 'more.txt')).toEqual(['yes: push', 'yes: open', 'yes: push']);
  expect((await doneOf(client)).at(-1)).toMatchObject({ commit: params.commit, about: 'warm', facts: ['You sent it to the pull request in the chat.', `It went to pull request ${repo.pulls[0]!.number} of ${AT}.`] });
  // Now what the user made themselves can go, and that is a click of its own.
  expect((await list()).toPush).toEqual({ commit: here(), count: 1, subjects: ['later.txt'] });
});

test('only what the user saw goes, and only to the pull request that they saw', async () => {
  const { push, before, params, commit } = await wentOn();
  const number = repo.pulls[0]!.number;
  expect(await refusal(push({ commit }))).toContain('not the work that was accepted');
  expect(await refusal(push({ url: params.url.replace(/\d+$/, String(number + 1)) }))).toContain('does not come from warm');
  expect(await refusal(push({ count: 2 }))).toContain('would send 1 commit, and not the 2 that you saw');
  for (const [state, words] of [['CLOSED', 'is closed by now'], ['MERGED', 'is merged by now']] as const) {
    repo.pulls[0]!.state = state;
    expect(await refusal(push())).toContain(words);
  }
  // From a fork, with a branch of the same name.
  Object.assign(repo.pulls[0]!, { state: 'OPEN', from: 'sam/greenhouse' });
  expect(await refusal(push())).toContain('does not come from warm');
  expect(onGitHub()).toBe(before);
});

test('it never takes anything away on the remote, also not when that moves at the last moment', async () => {
  const { push, params } = await wentOn();
  other((folder) => {
    commitIn(folder, 'theirs.txt');
    gitIn(folder, 'push', '-q', 'origin', 'warm');
  });
  const theirs = onGitHub();
  expect(await refusal(push())).toContain(`Somebody pushed to pull request ${repo.pulls[0]!.number} since. Nothing was sent.`);
  expect(onGitHub()).toBe(theirs);
  git('fetch', '-q', 'origin'); // Known here changes nothing.
  expect(await refusal(push())).toContain('Somebody pushed to pull request');
  expect(onGitHub()).toBe(theirs);
  gitIn(repo.git, 'update-ref', '-d', 'refs/heads/warm');
  expect(await refusal(push())).toContain('has no branch warm any more');
  expect([onGitHub(), here()]).toEqual(['', params.commit]);
});

test('a key in the messages is asked about first', async () => {
  const { client, chatId, before } = await wentOn();
  works((input) => writeFileSync(join(input.repositories[0].folder, 'third.txt'), 'third\n'));
  await client.ask('sendMessage', { chatId, text: 'And more' });
  await settled(client, chatId, 4);
  const result = client.chat(chatId).items.findLast((item): item is ResultItem => item.kind === 'result')!;
  const { repositoryId } = result.repositories[0]!;
  await client.ask('acceptResult', { ...naming(result), messages: [{ repositoryId, message: 'With PASSWORD=mice-and-cheese' }] });
  const params = { ...naming(result), repositoryId, url: `https://github.com/${AT}/pull/${repo.pulls[0]!.number}`, commit: here(), count: 2 };
  expect(await client.call(plugin, 'pushToPull', params).then(() => '', (error: { problem?: { code: string }; message: string }) => error.problem?.code ?? error.message)).toMatch(/key/);
  expect(onGitHub()).toBe(before);
  await client.call(plugin, 'pushToPull', { ...params, isMeant: true });
  expect(onGitHub()).toBe(params.commit);
});

/** Another branch of the chat, apart from "warm", that was never pushed; the chat stands there. */
async function secondBranch() {
  const { client, chatId } = await accepted();
  const { repositoryId } = client.chat(chatId).chat.repositories[0]!;
  works((input) => writeFileSync(join(input.repositories[0].folder, 'cold.txt'), 'cold\n'));
  expect(await client.ask('chooseBranch', { chatId, places: [{ repositoryId, branch: null }] })).toEqual({ buildsOn: [] });
  await client.ask('sendMessage', { chatId, text: 'Make it cold' });
  await settled(client, chatId, 2);
  const result = client.chat(chatId).items.findLast((item): item is ResultItem => item.kind === 'result')!;
  await client.ask('acceptResult', { ...naming(result), newBranch: 'cold' });
  const draft = (branch: string) => client.call(plugin, 'draftBranchPulls', { chatId, places: [{ repositoryId, branch }] });
  return { client, chatId, draft };
}

test('a pull request from another branch than the chat stands on has exactly the commits that the user saw', async () => {
  const { client, chatId, draft } = await secondBranch();
  // The user added one themselves, and that belongs to the branch.
  git('switch', '-q', 'warm');
  commitIn(project, 'mine.txt');
  const head = here();
  await draft('warm');
  await draft('warm'); // Twice is once.
  await eventually(() => expect(pullItems(client, chatId)).toHaveLength(1));
  const [item] = pullItems(client, chatId);
  expect(item).toMatchObject({ state: 'open', drafts: [{ branch: 'warm', base: 'main', commits: { count: 2, subjects: ['mine.txt', 'Make it warm'] }, opened: null }] });
  expect(inputs.at(-1)!.prompt).toContain(`git log ${here('main').slice(0, 12)}..${head.slice(0, 12)}`);
  expect([posts(), onGitHub()]).toEqual([0, '']); // Until the user says so.
  commitIn(project, 'later.txt');
  await open(client, item!);
  expect([onGitHub(), onGitHub('cold')]).toEqual([head, '']);
  expect(repo.pulls).toMatchObject([{ head: 'warm', base: 'main', headOid: head }]);
  expect(client.chat(chatId).chat.repositories[0]!.worktree!.target).toBe('cold');
  expect(client.chat(chatId).chat.repositories[0]!.branches).toMatchObject([{ name: 'warm', pull: { number: repo.pulls[0]!.number } }, { name: 'cold' }]);
  expect(await refusal(draft('warm'))).toContain('is open already');
  repo.pulls[0]!.state = 'MERGED';
  expect(await refusal(draft('warm'))).toContain('is merged already');
});

test('a pull request comes only from a branch of the chat that is there and has something', async () => {
  const { draft, client, chatId } = await secondBranch();
  git('branch', 'mine', 'warm');
  expect(await refusal(draft('mine'))).toContain('mine is not a branch of this chat');
  expect(await refusal(draft('main'))).toContain('main is not a branch of this chat');
  git('branch', '-f', 'warm', 'main');
  expect(await refusal(draft('warm'))).toContain('warm has nothing that main does not have');
  git('branch', '-D', 'warm');
  expect(await refusal(draft('warm'))).toContain('not there any more');
  expect([posts(), pullItems(client, chatId).length]).toEqual([0, 0]);
});

test('a branch on a merged one goes to where that one went', async () => {
  const { client, chatId, item, repositoryId } = await wentOn().then((one) => ({ ...one, repositoryId: one.params.repositoryId }));
  works((input) => writeFileSync(join(input.repositories[0].folder, 'top.txt'), 'top\n'));
  await client.ask('sendMessage', { chatId, text: 'On top' });
  await settled(client, chatId, 4);
  const result = client.chat(chatId).items.findLast((one): one is ResultItem => one.kind === 'result')!;
  await client.ask('acceptResult', { ...naming(result), newBranch: 'top', buildsOn: ['warm'] });
  const draft = () => client.call(plugin, 'draftBranchPulls', { chatId, places: [{ repositoryId, branch: 'top' }] });
  await draft();
  const drafts = () => pullItems(client, chatId).filter(({ id }) => id !== item.id);
  await eventually(() => expect(drafts()).toHaveLength(1));
  expect(drafts()[0]).toMatchObject({ drafts: [{ branch: 'top', base: 'warm' }] });
  await client.call(plugin, 'drop', naming(drafts()[0]!));
  repo.pulls[0]!.state = 'MERGED';
  await client.ask('loadBranches', { chatId, looks: true });
  await draft();
  await eventually(() => expect(drafts()).toHaveLength(2));
  expect(drafts()[1]).toMatchObject({ drafts: [{ branch: 'top', base: 'main' }] });
});

test('the engine stops right after it sent to the pull request: it is there once, and once in the record', async () => {
  const { client, params } = await wentOn();
  const hook = join(repo.git, 'hooks/post-receive');
  const flag = join(home, 'received');
  writeFileSync(hook, `#!/bin/sh\ntouch '${flag}'\nsleep 1\n`, { mode: 0o755 });
  void client.call(plugin, 'pushToPull', params).catch(() => {});
  await eventually(() => expect(existsSync(flag)).toBe(true));
  stop();
  await run();
  const again = await connected();
  await eventually(() => expect(onGitHub()).toBe(params.commit));
  await again.call(plugin, 'pushToPull', params);
  expect(await wentOut(again)).toEqual(['yes: push', 'yes: open', 'yes: push']);
});

test.each([true, false])('after a merge the copy begins on what the remote has, and what the project allows and starts counts there only when the user follows that branch: %s', async (isFollowed) => {
  asksRemote();
  write('.claude/settings.json', JSON.stringify({ permissions: { allow: ['Bash(ls)'], deny: ['Bash(rm)'] } }));
  write('.mcp.json', JSON.stringify({ mcpServers: { notes: { command: 'notes' } } }));
  git('add', '.');
  git('commit', '-qm', 'settings');
  git('push', '-q', ...(isFollowed ? ['-u'] : []), 'origin', 'main');
  const { client, chatId, item } = await drafted();
  await open(client, item);
  const permissions = () => inputs.at(-1)!.repositories[0].settings.map((text) => (JSON.parse(text) as { permissions: object }).permissions);
  const servers = () => inputs.at(-1)!.repositories[0].servers.length;
  expect([permissions(), servers()]).toEqual([[{ allow: ['Bash(ls)'], deny: ['Bash(rm)'] }], 1]);
  const theirs = join(home, 'theirs');
  gitIn(home, 'clone', '-q', repo.git, theirs);
  gitIn(theirs, 'merge', '-q', '--squash', 'origin/warm');
  gitIn(theirs, 'commit', '-qm', 'Warm (#1)');
  gitIn(theirs, 'push', '-q', 'origin', 'main');
  repo.pulls[0]!.state = 'MERGED';
  const before = [git('rev-parse', 'main'), git('status', '--porcelain')];
  const { repositoryId } = client.chat(chatId).chat.repositories[0]!;
  expect(await client.ask('chooseBranch', { chatId, places: [{ repositoryId, branch: null }] })).toEqual({ buildsOn: [] });
  works((input) => writeFileSync(join(input.repositories[0].folder, 'next.txt'), 'next\n'));
  await client.ask('sendMessage', { chatId, text: 'Go on' });
  await settled(client, chatId, 3);
  const counts = [[{ ...(isFollowed && { allow: ['Bash(ls)'] }), deny: ['Bash(rm)'] }], isFollowed ? 1 : 0];
  expect([permissions(), servers()]).toEqual(counts);
  expect(client.chat(chatId).items.some((one) => one.kind === 'step' && one.about?.includes('allow rules'))).toBe(!isFollowed);
  expect(inputs.at(-1)!.about).toMatch(/This chat has the branch warm in the user's repository[^]*Since your last turn it was put on main/);
  expect(gitIn(inputs.at(-1)!.repositories[0].folder, 'log', '--format=%s', '-2')).toBe('Warm (#1)\nsettings');
  const result = client.chat(chatId).items.findLast((one): one is ResultItem => one.kind === 'result')!;
  expect(result.repositories[0]!.files.map(({ path }) => path)).toEqual(['next.txt']);
  await client.ask('acceptResult', { ...naming(result), newBranch: 'next' });
  expect(git('log', '--format=%s', '-3', 'next')).toBe('Go on\nWarm (#1)\nsettings');
  expect([git('rev-parse', 'main'), git('status', '--porcelain')]).toEqual(before);

  // Who works for it gets what it has itself.
  await hire(client, ['Ada']);
  works(async ({ team }) => {
    if (team?.role === 'worker') team.handIn('Done.');
    else if (inputs.every((one) => one.team?.role !== 'worker')) await team!.propose({ reason: 'Apart.', userWords: 'With a team', tasks: [{ title: 'One', text: 'Look.', worker: 'Ada', after: [] }] });
  });
  await client.ask('sendMessage', { chatId, text: 'With a team' });
  const card = () => client.chat(chatId).items.find((one): one is TeamItem => one.kind === 'team');
  await eventually(() => expect(card()?.state).toBe('open'));
  const { workers, mode } = card()!;
  await client.ask('answerTeam', { ...naming(card()!), answer: { workers: workers.map(({ name, agentId, modelId, effortId }) => ({ name, agentId, modelId, effortId })), mode, withReview: false }, text: null });
  const worker = () => inputs.find(({ team }) => team?.role === 'worker')?.repositories[0];
  await eventually(() => expect(worker()).toBeDefined());
  expect([worker()!.settings.map((text) => (JSON.parse(text) as { permissions: object }).permissions), worker()!.servers.length]).toEqual(counts);
  await eventually(() => expect(client.chat(chatId).chat.team?.state).toBe('done'));
});

test('commits of the user, or of another chat, go to the pull request too when they click, exactly those that they saw', async () => {
  const { client, chatId, item } = await drafted();
  await open(client, item);
  git('switch', '-q', 'warm');
  commitIn(project, 'mine.txt');
  const { repositoryId } = item.drafts[0]!;
  const seen = async () => (await client.ask('loadBranches', { chatId, looks: true })).repositories[0]!.branches.find(({ name }) => name === 'warm')!;
  const { pull, toPush } = await seen();
  expect(toPush).toEqual({ commit: here(), count: 1, subjects: ['mine.txt'] });
  const before = onGitHub();
  const params = { chatId, repositoryId, url: pull!.url, commit: toPush!.commit, count: 1 };
  const push = (more: object) => client.call(plugin, 'pushToPull', { ...params, ...more });
  expect(await refusal(push({}))).toContain('not a branch of this chat');
  git('branch', 'other', 'warm');
  expect(await refusal(push({ branch: 'other' }))).toContain('other is not a branch of this chat');
  commitIn(project, 'later.txt');
  expect(await refusal(push({ branch: 'warm' }))).toContain('another last commit by now than the one that you saw');
  expect(onGitHub()).toBe(before);
  const next = (await seen()).toPush!;
  await push({ branch: 'warm', commit: next.commit, count: next.count });
  expect([next.count, onGitHub(), (await seen()).toPush]).toEqual([2, here(), undefined]);
});

/** Somebody opened it on GitHub, or with `gh`. */
const byHand = (more: Partial<Repo['pulls'][number]> = {}) => {
  const pull = { number: 7, title: 'By hand', body: 'Theirs', state: 'OPEN' as const, head: 'warm', headOid: onGitHub(), base: 'main', from: AT, draft: false, author: 'sam', reviews: [], ...more };
  repo.pulls.push(pull);
  return pull;
};

test('a pull request that somebody made by hand is found before the agent writes one, and the work can go to it', async () => {
  const { client, chatId, result } = await accepted();
  const { repositoryId } = client.chat(chatId).chat.repositories[0]!;
  git('push', '-q', 'origin', 'main:refs/heads/warm');
  byHand();
  const turns = inputs.length;
  expect(await refusal(client.call(plugin, 'draftPulls', naming(result)))).toBe('Pull request 7 of warm is open already.');
  expect(await refusal(client.call(plugin, 'draftBranchPulls', { chatId, places: [{ repositoryId, branch: 'warm' }] }))).toBe('Pull request 7 of warm is open already.');
  expect([inputs.length, posts(), pullItems(client, chatId)]).toEqual([turns, 0, []]);
  const { pull, toPush } = (await client.ask('loadBranches', { chatId, looks: true })).repositories[0]!.branches.find(({ name }) => name === 'warm')!;
  await client.call(plugin, 'pushToPull', { ...toPush!.result, chatId, repositoryId, url: pull!.url, commit: toPush!.commit, count: toPush!.count });
  expect([onGitHub(), posts(), repo.pulls.length]).toEqual([here(), 0, 1]);
});

/** The branch goes there from another clone, so this computer never saw it on the remote. */
function pushedElsewhere(work: (folder: string) => void = () => {}) {
  const folder = join(home, 'elsewhere');
  gitIn(home, 'clone', '-q', repo.git, folder);
  gitIn(folder, 'switch', '-qc', 'warm');
  work(folder);
  gitIn(folder, 'push', '-q', 'origin', 'warm');
}
const listedIn = async ({ client, chatId }: Pick<Awaited<ReturnType<typeof accepted>>, 'client' | 'chatId'>, looks = true) =>
  (await client.ask('loadBranches', { chatId, looks })).repositories[0]!.branches.find(({ name }) => name === 'warm')!;

test('the work can go to a pull request of a branch that this computer never saw on the remote', async () => {
  asksRemote();
  const made = await accepted();
  const { client, chatId } = made;
  const { repositoryId } = client.chat(chatId).chat.repositories[0]!;
  pushedElsewhere();
  byHand();
  expect(git('for-each-ref', 'refs/remotes/origin/warm')).toBe('');
  const { pull, toPush, state, isOnRemote } = await listedIn(made);
  expect({ state, isOnRemote, toPush }).toMatchObject({ state: 'ahead', isOnRemote: true, toPush: { commit: here(), count: 1 } });
  expect((await listedIn(made, false)).toPush).toEqual(toPush); // And it stays, without asking again.
  await client.call(plugin, 'pushToPull', { ...toPush!.result, chatId, repositoryId, url: pull!.url, commit: toPush!.commit, count: toPush!.count });
  expect([onGitHub(), posts(), git('rev-parse', 'refs/remotes/origin/warm')]).toEqual([here(), 0, here()]);
  expect(await listedIn(made)).not.toHaveProperty('toPush');
});

test('what somebody else has on such a branch is never offered to be written over', async () => {
  asksRemote();
  const made = await accepted();
  const { client, chatId } = made;
  const { repositoryId } = client.chat(chatId).chat.repositories[0]!;
  pushedElsewhere((folder) => commitIn(folder, 'theirs.txt'));
  byHand();
  const mine = here();
  expect(await listedIn(made)).toMatchObject({ pull: { number: 7 }, isOnRemote: true, state: 'behind' });
  expect(await listedIn(made)).not.toHaveProperty('toPush');
  expect(await refusal(client.ask('getNewerCommits', { chatId, repositoryId, branch: 'warm' }))).toContain('warm has other commits on the remote than here. Nothing was changed.');
  expect(here()).toBe(mine);
});

test('when the remote does not answer, nobody says that such a pull request has the work', async () => {
  const made = await accepted(); // Its remote is in the temporary folder, and Puffin asks none there.
  pushedElsewhere();
  byHand();
  const { problem, branches } = (await made.client.ask('loadBranches', { chatId: made.chatId, looks: true })).repositories[0]!;
  expect(problem).not.toBeNull();
  const branch = branches.find(({ name }) => name === 'warm')!;
  expect(branch).toMatchObject({ pull: { number: 7 }, isOnRemote: false });
  expect(branch).not.toHaveProperty('toPush');
});

test('a pull request from a fork that is no remote here gives nothing to push', async () => {
  asksRemote();
  const made = await accepted();
  pushedElsewhere();
  byHand({ from: 'sam/greenhouse' });
  const branch = await listedIn(made);
  expect(branch).toMatchObject({ state: 'here', isOnRemote: false });
  expect(branch).not.toHaveProperty('toPush');
  expect(branch).not.toHaveProperty('pull');
});

test('one that came while the user read the draft: nothing is sent, the draft stays, and the chat knows the other one', async () => {
  const { client, chatId, item } = await drafted();
  git('push', '-q', 'origin', 'main:refs/heads/warm');
  const before = onGitHub();
  const pull = byHand();
  const now = () => pullItems(client, chatId)[0]!;
  await open(client, item);
  expect(now()).toMatchObject({ state: 'open', drafts: [{ opened: null }], problem: { code: 'already-answered', message: expect.stringMatching(/^Pull request 7 of warm is open already. Nothing was sent/) as string, fix: 'Push this work to pull request 7.' } });
  expect([onGitHub(), posts(), await wentOut(client), pull.title]).toEqual([before, 0, [], 'By hand']);
  await eventually(() => expect(client.chat(chatId).chat.repositories[0]!.branches![0]!.pull).toMatchObject({ number: 7 }));
  // Also when it has all of this already, or is closed with it.
  git('push', '-q', 'origin', 'warm');
  pull.headOid = onGitHub();
  await open(client, item);
  expect(now().problem!.fix).toContain('It has this work already');
  Object.assign(pull, { state: 'CLOSED' });
  await open(client, item);
  expect(now().problem!.message).toContain('has this work already, and is closed');
  expect([posts(), now().drafts[0]!.opened]).toEqual([0, null]);
});

test('of two repositories none goes when one has a pull request already', async () => {
  const { folder, shed } = second();
  const { client, chatId, item } = await drafted([project, folder]);
  gitIn(folder, 'push', '-q', 'origin', 'main:refs/heads/warm');
  shed.pulls.push({ ...byHand(), from: 'garden/shed', headOid: gitIn(folder, 'rev-parse', 'main') });
  repo.pulls.length = 0;
  await open(client, item);
  expect(pullItems(client, chatId)[0]).toMatchObject({ drafts: [{ opened: null }, { opened: null }], problem: { code: 'already-answered' } });
  expect([posts(), onGitHub(), gitIn(shed.git, 'rev-parse', 'warm')]).toEqual([0, '', gitIn(folder, 'rev-parse', 'main')]);
});

test('one that comes right before ours: it says what went and what did not', async () => {
  const { client, chatId, item } = await drafted();
  github.after = (name) => {
    if (name === 'OfBranch' && !repo.pulls.length) byHand({ headOid: here() });
  };
  await open(client, item);
  expect(pullItems(client, chatId)[0]).toMatchObject({ state: 'open', drafts: [{ opened: null }], problem: { code: 'already-answered', message: 'Somebody just opened pull request 7 from warm. Your commits are in it, and your title and text are not.' } });
  expect([onGitHub(), repo.pulls.length, await wentOut(client)]).toEqual([here(), 1, ['yes: push']]);
});

test('an old pull request with the name of a new branch says nothing about that one', async () => {
  const { client, chatId, result } = await accepted();
  byHand({ state: 'MERGED', headOid: here('main') });
  const listed = async () => (await client.ask('loadBranches', { chatId, looks: true })).repositories[0]!.branches.find(({ name }) => name === 'warm')!;
  expect(await listed()).not.toHaveProperty('pull');
  await client.call(plugin, 'draftPulls', naming(result));
  await eventually(() => expect(pullItems(client, chatId)).toHaveLength(1));
  repo.pulls[0]!.headOid = here();
  expect((await listed()).pull).toMatchObject({ number: 7, state: 'merged' });
});
