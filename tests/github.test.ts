import { expect, test } from 'vitest';
import { asText, readLink } from '../src/plugins/git/questions.ts';
import { eventually } from './engine-client.ts';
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
  expect(issues[0]!.issues).toMatchObject([{ source: { kind: 'issue', repository: AT, number: 1, title: 'Too⟨U+200B⟩ cold', url: `https://github.com/${AT}/issues/1` }, author: { login: 'noor', isBot: false }, labels: ['bug'], comments: 1 }]);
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

test('a long talk is cut for the agent, and the newest stays', () => {
  const said = Array.from({ length: 10 }, (_, index) => ({ id: `${index}`, author: { login: 'noor', isBot: false }, at: index, text: `${index}`.repeat(15_000), path: null, line: null, isSolved: false }));
  const text = asText({ source: { kind: 'issue', url: '', repository: AT, number: 1, title: 'Long' }, author: { login: 'noor', isBot: false }, text: 'x'.repeat(30_000), said, pull: null });
  expect(text.length).toBeLessThan(81_000);
  expect(text).toContain('(7 older comments are left out.)');
  expect(text).toContain('(The rest is left out.)');
  expect(text).toContain('9'.repeat(15_000));
});
