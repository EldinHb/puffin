import { expect, onTestFinished, test, vi } from 'vitest';
import { asksRemote, AT, github, opened, repo } from './github-client.ts';
import type { Pull } from './github.ts';
import { git, gitIn, home, write } from './worktree-client.ts';

// Removing old branches of a repository on GitHub: what the Git plugin knows about its pull requests, with a stand-in for `gh`.

test('a branch stays on GitHub while a pull request comes from it or goes into it, and goes when its own is merged', async () => {
  asksRemote();
  github.add(home, 'sam/greenhouse');
  for (const name of ['from', 'into', 'merged', 'forked', 'busy']) {
    git('switch', '-q', '-c', name, 'main');
    write(`${name}.txt`, `${name}\n`);
    git('add', '.');
    git('commit', '-qm', name);
    git('push', '-q', 'origin', name);
  }
  git('switch', '-q', 'main');
  const pull = (number: number, head: string, more: Partial<Pull> = {}): Pull => ({ number, title: head, body: '', state: 'OPEN', head, headOid: more.headOid ?? git('rev-parse', head), base: 'main', from: AT, draft: false, author: 'sam', reviews: [], ...more });
  // The one from a fork has a branch of the same name, which is another one.
  repo.pulls.push(pull(1, 'from'), pull(2, 'merged', { state: 'MERGED', merged: { oid: git('rev-parse', 'main'), way: 'SQUASH' } }), pull(3, 'elsewhere', { base: 'into', headOid: 'a'.repeat(40) }), pull(4, 'forked', { from: 'sam/greenhouse' }));
  // Many newer ones from a fork, with the same branch name, do not hide the open one of the user's own, also when they are open and fill a page.
  const ofFork = (head: string, first: number, count: number) => {
    const headOid = git('rev-parse', head);
    repo.pulls.push(...Array.from({ length: count }, (_, at) => pull(first + at, head, { from: 'sam/greenhouse', headOid })));
  };
  ofFork('from', 10, 150);
  // Behind more than are looked through, one of the user's own could be.
  ofFork('busy', 1000, 1001);

  const { client, repositoryId } = await opened();
  const shown = await client.ask('loadOldBranches', { repositoryId });
  expect(shown.problem).toBeNull();
  const rows = Object.fromEntries(shown.branches.map((row) => [row.name, row]));
  expect(rows.from).toMatchObject({ there: { isIn: false, stays: 'Pull request #1 is open, and removing the branch there would close it.' }, pull: { number: 1, state: 'open', url: `https://github.com/${AT}/pull/1` } });
  expect(rows.into!.there!.stays).toBe('Pull request #3 is open and goes into it, so it stays there.');
  expect(rows.merged).toMatchObject({ there: { isIn: true, stays: null }, here: { isIn: true }, pull: { number: 2, state: 'merged' } });
  expect(rows.forked).toMatchObject({ there: { stays: null } });
  expect(rows.forked!.pull).toBeUndefined();
  expect(rows.busy!.there!.stays).toBe('Too many open pull requests come from branches with this name to see whether one is yours, so it stays there.');
  expect(github.calls.filter((name) => name === 'PullsOfBranches')).toHaveLength(1); // One question for all of them.
  expect(github.calls.filter((name) => name === 'OlderPullsOfBranch')).toHaveLength(10); // One back for "from", nine for "busy".
  repo.pulls.splice(repo.pulls.findIndex(({ number }) => number === 10), repo.pulls.length);

  const side = (name: string) => ({ commit: rows[name]!.there!.commit, isIn: rows[name]!.there!.isIn });
  const { branches } = await client.ask('removeBranches', { repositoryId, address: shown.remote!.address, branches: ['from', 'merged'].map((name) => ({ name, here: null, there: side(name) })) });
  expect(branches).toMatchObject([{ there: 'stays', problem: { code: 'invalid' } }, { there: 'removed', problem: null, kept: [expect.stringMatching(/\/merged$/)] }]);
  expect(gitIn(repo.git, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n')).toEqual(['busy', 'forked', 'from', 'into', 'main']);

  // GitHub cannot be asked: then nothing goes there.
  github.faults.push({ at: /PullsOfBranches/, how: 'away', times: 1 });
  const away = await client.ask('loadOldBranches', { repositoryId });
  expect(away.problem).toMatchObject({ code: 'github-unavailable' });
  expect(away.branches.find(({ name }) => name === 'forked')!.there!.stays).toBe('Puffin could not ask GitHub about pull requests, so it stays there.');
});

test('a fork without a remote for its original keeps a branch with an open pull request there, and signed out nothing goes on GitHub', async () => {
  asksRemote();
  const original = github.add(home, 'kim/greenhouse');
  github.repos.set('kim/greenhouse', original);
  repo.parent = 'kim/greenhouse';
  git('push', '-q', 'origin', 'main:refs/heads/offered');
  // Made on GitHub itself, from the fork into the original.
  original.pulls.push({ number: 7, title: 'offered', body: '', state: 'OPEN', head: 'offered', headOid: git('rev-parse', 'main'), base: 'main', from: AT, draft: false, author: 'sam', reviews: [] });

  const { client, repositoryId } = await opened();
  const shown = await client.ask('loadOldBranches', { repositoryId });
  expect(shown.branches.find(({ name }) => name === 'offered')!.there!.stays).toBe('Pull request #7 is open, and removing the branch there would close it.');

  github.faults.push({ at: /PullsOfBranches/, how: 'signed-out', times: 1 });
  const out = await client.ask('loadOldBranches', { repositoryId });
  expect(out.problem).not.toBeNull();
  expect(out.branches.find(({ name }) => name === 'offered')!.there!.stays).toBe('Puffin could not ask GitHub about pull requests, so it stays there.');
});

test('a GitHub of a company keeps its branches while it cannot be asked, and another server has no pull requests to lose', async () => {
  asksRemote();
  git('push', '-q', 'origin', 'main:refs/heads/old');
  const address = 'git@git.corp.test:garden/greenhouse.git';
  gitIn(home, 'config', '--global', '--add', `url.${repo.git}.insteadOf`, address);
  git('remote', 'set-url', 'origin', address);
  let serves: () => Response = () => new Response(null, { status: 401, headers: { 'x-github-enterprise-version': '3.15' } });
  const asked: string[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(url);
    return new Promise<Response>((answered) => answered(serves()));
  });
  onTestFinished(() => void vi.unstubAllGlobals());
  github.elsewhere = 'gh: Bad credentials (HTTP 401)\n';
  const { client, repositoryId } = await opened();
  const look = async () => {
    const list = await client.ask('loadOldBranches', { repositoryId });
    return { problem: list.problem, stays: list.branches.find(({ name }) => name === 'old')!.there!.stays };
  };
  const blind = 'Puffin could not ask GitHub about pull requests, so it stays there.';
  expect(await look()).toMatchObject({ stays: blind, problem: { message: 'git.corp.test does not take your login any more.' } });
  // It turned the login away, so it is not taken for something else, whatever answers there.
  serves = () => new Response(null, { status: 404 });
  expect((await look()).stays).toBe(blind);
  expect(asked).toEqual([]);
  github.elsewhere = 'gh: Not Found (HTTP 404)\n';
  // It does not answer, or refuses the connection while SSH still takes pushes: nobody can tell.
  for (const cause of [undefined, { code: 'ECONNREFUSED' }]) {
    serves = () => {
      throw new TypeError('fetch failed', { cause });
    };
    expect((await look()).stays).toBe(blind);
  }
  expect(asked).toContain('https://git.corp.test/api/v3/meta');
  // It answers, and not as a GitHub does.
  serves = () => new Response(null, { status: 404 });
  expect(await look()).toEqual({ stays: null, problem: null });

  // It is a GitHub that answered, and then did not: what it did not say can be a pull request.
  github.hosts.push('git.corp.test');
  github.add(home, 'sam/greenhouse');
  const headOid = git('rev-parse', 'main');
  repo.pulls.push(...Array.from({ length: 101 }, (_, at): Pull => ({ number: 10 + at, title: 'old', body: '', state: 'OPEN', head: 'old', headOid, base: 'main', from: 'sam/greenhouse', draft: false, author: 'sam', reviews: [] })));
  github.faults.push({ at: /OlderPullsOfBranch/, how: 'away', times: 1 });
  expect((await look()).stays).toBe(blind);
});

test('a base on another computer than the branches go to is not told their names', async () => {
  asksRemote();
  git('push', '-q', 'origin', 'main:refs/heads/private');
  git('remote', 'add', 'upstream', 'git@git.corp.test:garden/greenhouse.git');
  const { client, repositoryId } = await opened();
  const shown = await client.ask('loadOldBranches', { repositoryId });
  expect(shown.problem).toBeNull();
  expect(shown.branches.find(({ name }) => name === 'private')!.there!.stays).toBeNull();
  expect(github.calls).toContain('PullsOfBranches');
  expect(github.others).toEqual([]);
});
