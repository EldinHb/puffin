import { expect, test } from 'vitest';
import type { Thread } from '../src/plugins/git/contract.ts';
import { allAsText, asText, readLink } from '../src/plugins/git/questions.ts';
import { eventually } from './engine-client.ts';
import type { Pull } from './github.ts';
import { git, home } from './worktree-client.ts';
import { AT, plugin, github, repo, opened, last } from './github-client.ts';

// GitHub as Puffin uses it, with a stand-in for `gh`: what it reads.

test('issues, pull requests and the account come from the repository, and again when they change', async () => {
  repo.issues.push({ number: 1, title: 'Too\u200b  cold', body: '', author: 'noor', comments: ['one'] });
  repo.pulls.push({ number: 38, title: 'Glass', body: '', state: 'OPEN', head: 'glass', headOid: 'a'.repeat(40), base: 'main', from: AT, draft: false, author: 'robot[bot]', reviews: [] });
  const { client, repositoryId } = await opened();
  const account = await client.watch(plugin, 'account', { repositoryId });
  const issues = await client.watch(plugin, 'issues', { repositoryId, text: '' });
  const pulls = await client.watch(plugin, 'pulls', { repositoryId });
  await eventually(() => expect([account.length, issues.length, pulls.length]).toEqual([1, 1, 1]));
  expect(account[0]).toEqual({ repository: AT, login: 'sam', isOnGitHub: true, problem: null });
  expect(issues[0]!.issues).toMatchObject([{ source: { kind: 'issue', repository: AT, number: 1, title: 'Too⟨U+200B⟩ cold', url: `https://github.com/${AT}/issues/1` }, author: { login: 'noor', isBot: false }, isMine: false, labels: ['bug'], comments: 1 }]);
  expect(pulls[0]!.pulls).toMatchObject([{ repositoryId, source: { number: 38 }, author: { isBot: true }, isMine: false, state: 'open', review: 'asked', checks: 'failed', openComments: 1 }]);
  repo.issues.push({ number: 2, title: 'Too "warm"', body: '', author: 'noor', comments: [] });
  await eventually(() => expect(last(issues)!.issues).toHaveLength(2));
  const found = await client.watch(plugin, 'issues', { repositoryId, text: 'warm" repo:other/one' });
  await eventually(() => expect(found).toHaveLength(1));
  expect(found[0]).toEqual({ issues: [], problem: null });
  // Away: what there was stays, with the reason, and it goes on when GitHub is back.
  github.fail(/Issues/, 'away', 3);
  await eventually(() => expect(issues.some(({ problem }) => problem)).toBe(true));
  await eventually(() => expect(last(issues)).toMatchObject({ problem: null }));
  expect(issues.every((one) => one.issues.length > 0)).toBe(true);
});

test.each([
  ['signed-out', /not signed in to GitHub/, /gh auth login/],
  [{ status: 401, body: { message: 'Bad credentials' } }, /does not take your login/, /gh auth login/],
  [{ status: 403, body: { message: 'API rate limit exceeded' } }, /fewer questions/, /few minutes/],
  [{ status: 502, body: {} }, /did not answer/, /online/],
  ['away', /did not answer/, /online/],
] as const)('what goes wrong with `gh` is said with what to do: %j', async (how, message, fix) => {
  github.fail(/Account/, how, 1000);
  const { client, repositoryId } = await opened();
  const account = await client.watch(plugin, 'account', { repositoryId });
  await eventually(() => expect(account).toHaveLength(1));
  expect(account[0]).toMatchObject({ repository: null, login: null, isOnGitHub: true, problem: { code: 'github-unavailable', message: expect.stringMatching(message) as string, fix: expect.stringMatching(fix) as string } });
});

test('of a repository that is not on GitHub it is known, whatever `gh` says', async () => {
  github.fail(/Account/, 'signed-out', 1000);
  const { client, repositoryId } = await opened();
  const isOnGitHub = async () => {
    const account = await client.watch(plugin, 'account', { repositoryId });
    await eventually(() => expect(account).toHaveLength(1));
    return account[0]!.isOnGitHub;
  };
  for (const [address, is] of [['git@github.com:sam/greenhouse.git', true], ['https://github.garden.example/sam/greenhouse', true], ['https://gitlab.com/sam/greenhouse.git', false], ['/somewhere/else.git', false]] as const) {
    git('remote', 'set-url', 'origin', address);
    expect(await isOnGitHub(), address).toBe(is);
  }
});

test('without a repository on GitHub, or one that the account may not see, the reason is there', async () => {
  const { client, repositoryId } = await opened();
  const problem = async () => (await client.request('callPlugin', { pluginId: 'git', name: 'read', params: { repositoryId, link: '3' } })) as unknown as { problem: { message: string } };
  expect((await problem()).problem.message).toBe(`${AT} has no issue or pull request 3.`);
  github.repos.clear();
  expect((await problem()).problem.message).toContain(`GitHub has no repository ${AT}`);
  git('remote', 'set-url', 'origin', '/somewhere/else.git');
  expect((await problem()).problem.message).toBe('No remote of this repository is on GitHub.');
  git('remote', 'remove', 'origin');
  expect((await problem()).problem.message).toBe('This repository has no remote yet.');
});

test('in a fork the issues are those of the original, unless the user chose another one', async () => {
  github.add(home, 'sam/greenhouse');
  const other = github.add(home, 'other/greenhouse');
  repo.issues.push({ number: 1, title: 'Of the original', body: '', author: 'noor', comments: [] });
  other.issues.push({ number: 1, title: 'Of another', body: '', author: 'noor', comments: [] });
  git('remote', 'set-url', 'origin', 'https://github.com/sam/greenhouse');
  git('remote', 'add', 'upstream', `ssh://git@github.com/${AT}.git`);
  const { client, repositoryId } = await opened();
  const title = async () => (await client.call(plugin, 'read', { repositoryId, link: '#1' })).source.title;
  expect(await title()).toBe('Of the original');
  git('config', 'remote.origin.gh-resolved', 'other/greenhouse');
  expect(await title()).toBe('Of another');
});

test('a link says which one is meant, and nothing else is one', () => {
  const known = { host: 'github.com', owner: 'garden', name: 'greenhouse' };
  expect(readLink(' https://github.com/a/b.c/pull/12/files#r1 ', null)).toEqual({ at: { host: 'github.com', owner: 'a', name: 'b.c' }, number: 12 });
  expect(readLink('https://code.example.com/a/b/issues/7?x=1', null).at.host).toBe('code.example.com');
  expect(readLink('a/b#5', null)).toEqual({ at: { host: 'github.com', owner: 'a', name: 'b' }, number: 5 });
  expect(readLink('#5', known)).toEqual({ at: known, number: 5 });
  for (const text of ['#5', 'https://github.com/a/b', 'https://github.com/a/b/pull/x', '--help', '']) expect(() => readLink(text, null)).toThrow('is not a link');
});

const remark = (id: string, author: string, body: string, day: number, more = {}) => ({ id, author, body, at: `2026-12-${day}T10:00:00Z`, ...more });
const pullWith = (threads: Pull['threads'], more: Partial<Pull> = {}) => {
  repo.pulls.push({ number: 38, title: 'Glass', body: 'Of glass.', state: 'MERGED', head: 'glass', headOid: 'a'.repeat(40), base: 'main', from: AT, draft: false, author: 'sam', reviews: [], ...(threads && { threads }), ...more });
};

test('a comment on code comes with its replies, among the others by when it began', async () => {
  pullWith([
    { id: 'T1', resolved: false, path: 'src/x.ts', line: 12, comments: [remark('r1', 'noor', 'Why?', 20), remark('r2', 'sam', 'Because.', 26), remark('r3', 'sam', 'Not sent yet.', 26, { pending: true })] },
    { id: 'T2', resolved: false, path: 'src/y.ts', line: 1, comments: [remark('r4', 'sam', 'Not sent either.', 26, { pending: true })] },
  ], { comments: [remark('c1', 'kim', 'Nice.', 22)], olderThreads: 3 });
  const { client, repositoryId } = await opened();
  const { author, isMine, at, threads, notShown } = await client.call(plugin, 'read', { repositoryId, link: '38' });
  // Its own page says who opened it, also when it is in no list any more.
  expect([author, isMine, at]).toEqual([{ login: 'sam', isBot: false }, true, Date.parse('2026-12-24T10:00:00Z')]);
  expect(threads.map(({ path, line, isSolved, said, more }) => [path, line, isSolved, more, said.map((one) => `${one.isMine ? 'you' : one.author.login}: ${one.text}`)])).toEqual([
    ['src/x.ts', 12, false, 0, ['noor: Why?', 'you: Because.']],
    [null, null, false, 0, ['kim: Nice.']],
    ['a.txt', 2, true, 0, ['noor: Why?']],
    [null, null, false, 0, ['robot[bot]: Looks fine.']],
  ]);
  expect(notShown).toEqual({ comments: 0, reviews: 0, threads: 3 });
});

test('of a thread with many replies the first comment and the newest replies are there, and how many are not', async () => {
  pullWith([{ id: 'T1', resolved: false, path: 'x.ts', line: 1, comments: Array.from({ length: 71 }, (_, index) => remark(`r${index}`, 'noor', `Word ${index}`, 20)) }]);
  const { client, repositoryId } = await opened();
  const [{ said, more }] = (await client.call(plugin, 'read', { repositoryId, link: '38' })).threads as [Thread];
  expect([said.length, said[0]!.text, said[1]!.text, said.at(-1)!.text, more]).toEqual([51, 'Word 0', 'Word 21', 'Word 70', 20]);
});

const aThread = (id: string, texts: string[], at: number, more: Partial<Thread> = {}): Thread => ({
  id, path: null, line: null, isSolved: false, more: 0, ...more,
  said: texts.map((text, index) => ({ id: `${id}-${index}`, author: { login: index % 2 ? 'sam' : 'noor', isBot: false }, isMine: index % 2 === 1, at: at + index, text })),
});
const talk = (threads: Thread[], text = 'Text.', threadsNotShown = 0) =>
  asText({ source: { kind: 'issue', url: '', repository: AT, number: 1, title: 'Long' }, author: { login: 'noor', isBot: false }, text, threads, notShown: { comments: 0, reviews: 0, threads: threadsNotShown } }).text;

test('an agent gets the same threads, with what is left out', () => {
  expect(talk([aThread('a', ['Why?', 'Because.'], 1, { path: 'src/x.ts', line: 12, isSolved: true, more: 2 }), aThread('b', ['Nice.'], 5)], 'Text.', 1)).toBe(
    'Long\n\nnoor wrote:\nText.\n\n---\n\n(One older comment is left out.)\n\n---\n\nnoor wrote about src/x.ts:12, solved:\nWhy?\n\n(2 replies are left out.)\n\nsam replied:\nBecause.\n\n---\n\nnoor wrote:\nNice.',
  );
});

test('a long talk is cut for the agent, and the newest stays', () => {
  const text = talk(Array.from({ length: 10 }, (_, index) => aThread(`${index}`, [`${index}`.repeat(15_000)], index)), 'x'.repeat(30_000));
  expect(text.length).toBeLessThan(81_000);
  expect(text).toContain('(7 older comments are left out.)');
  expect(text).toContain('(The rest is left out.)');
  expect(text).toContain('9'.repeat(15_000));
  // In one long thread, what it began with stays too.
  const long = talk([aThread('a', Array.from({ length: 10 }, (_, index) => `${index}`.repeat(15_000)), 1)]);
  expect(long.length).toBeLessThan(81_000);
  for (const one of ['0', '9', '8', '7', '6']) expect(long).toContain(one.repeat(15_000));
  expect(long).toContain('(5 replies are left out.)');
});

test('several together share the room: a short one stays whole, and the long ones get as much as each other', () => {
  const one = (number: number, text: string, threads: Thread[] = []) => ({ source: { kind: 'issue' as const, url: '', repository: AT, number, title: `Number ${number}` }, author: { login: 'noor', isBot: false }, text, threads, notShown: { comments: 0, reviews: 0, threads: 0 } });
  const long = (number: number) => one(number, 'x'.repeat(30_000), Array.from({ length: 20 }, (_, index) => aThread(`${number}-${index}`, [`${index % 10}`.repeat(9_000)], index)));
  const all = allAsText([long(1), one(2, 'Short.', [aThread('a', ['Yes.'], 1)]), long(3), ...Array.from({ length: 7 }, (_, index) => long(4 + index))]);
  expect(all.map(({ text }) => text.slice(0, 8))).toEqual(Array.from({ length: 10 }, (_, index) => `Number ${index + 1}`.slice(0, 8)));
  expect(all[1]).toEqual({ text: 'Number 2\n\nnoor wrote:\nShort.\n\n---\n\nnoor wrote:\nYes.', isCut: false });
  const lengths = all.filter(({ isCut }) => isCut).map(({ text }) => text.length);
  expect(lengths).toHaveLength(9);
  expect(all.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThan(83_000);
  expect(Math.min(...lengths)).toBeGreaterThan(5_000);
  // Alone it gets all of it.
  expect(allAsText([one(1, 'x'.repeat(15_000))])[0]).toMatchObject({ isCut: false });
  expect(allAsText([one(1, 'x'.repeat(15_000))], 5_000)[0]!.text.length).toBeLessThan(5_100);
});

test('what a message can be about is found by its words, its number or its address, in all repositories of the project', async () => {
  repo.issues.push({ number: 1, title: 'Too cold', body: '', author: 'noor', comments: [] });
  pullWith([]);
  repo.pulls[0]!.state = 'MERGED';
  const { client, repositoryId } = await opened();
  const find = async (text: string) => (await client.call(plugin, 'find', { repositoryIds: [repositoryId, repositoryId], text })).found.map(({ source: { kind, number }, isOpen }) => `${kind} ${number}${isOpen ? '' : ', closed'}`);
  expect(await find('')).toEqual(['issue 1']);
  for (const text of ['cold" repo:other/x', 'cold\\" repo:other/x']) expect(await client.call(plugin, 'find', { repositoryIds: [repositoryId], text }), text).toEqual({ found: [], problem: null });
  expect(await find('Too')).toEqual(['issue 1']);
  expect(await find('#38')).toEqual(['pull-request 38, closed']);
  expect(await find(`https://github.com/${AT}/pull/38`)).toEqual(['pull-request 38, closed']);
  expect(await find('https://github.com/elsewhere/x/issues/1')).toEqual([]);
  expect(await find('77')).toEqual([]);
  expect(github.calls.filter((name) => /^P(OST|ATCH)/.test(name))).toEqual([]);
  expect((await client.call(plugin, 'read', { repositoryId, link: '1' })).repositoryIds).toEqual([repositoryId]);
  github.faults.push({ at: /^Find$/, how: 'away', times: 1 });
  expect(await client.call(plugin, 'find', { repositoryIds: [repositoryId], text: '' })).toMatchObject({ found: [], problem: { code: 'github-unavailable' } });
});
