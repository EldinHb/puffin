import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { vi } from 'vitest';
import { gitIn } from './worktree-client.ts';

// Plays GitHub behind a stand-in for `gh`. The answers have the shape of the real ones, as far as
// tests/fixtures/github and the published schema show it. It refuses what it does not know.

export interface Pull {
  number: number;
  title: string;
  body: string;
  state: string;
  head: string;
  headOid: string;
  base: string;
  from: string;
  draft: boolean;
  author: string;
  reviews: { url: string; body: string; author: string; event: string; commit: string; comments: { path: string; line: number; side: string; body: string }[] }[];
}

export interface Repo {
  /** The bare repository on this disk. */
  git: string;
  pulls: Pull[];
  issues: { number: number; title: string; body: string; author: string; comments: string[] }[];
}

/** What happens instead of the next answer to this kind of request. "lost": it is done, and nobody hears it. */
type Fault = { at: RegExp; how: 'lost' | 'away' | { status: number; body: object } | 'signed-out'; times: number };

const person = (login: string) => ({ login, __typename: login.endsWith('[bot]') ? 'Bot' : 'User' });
const URL_OF = 'https://github.com';
const AT = '2026-12-24T10:00:00Z';

export class GitHubStandIn {
  readonly repos = new Map<string, Repo>();
  readonly faults: Fault[] = [];
  /** What came in, such as `POST repos/garden/greenhouse/pulls`, or the name of a question. */
  readonly calls: string[] = [];
  me = 'sam';
  /** Runs when it did what was asked, and before anybody hears it. */
  after: (name: string) => void = () => {};
  private count = 50;
  private constructor(private readonly server: Server) {}

  static async start(home: string): Promise<GitHubStandIn> {
    const server = createServer((request, response) => {
      let text = '';
      request.setEncoding('utf8').on('data', (piece: string) => (text += piece));
      request.on('end', () => {
        const { args, input } = JSON.parse(text) as { args: string[]; input: string };
        response.end(JSON.stringify(standIn.answer(args, input)));
      });
    });
    const standIn = new GitHubStandIn(server);
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    const bin = join(home, 'stand-ins');
    mkdirSync(bin, { recursive: true });
    const program = `#!${process.execPath}
let input = '';
process.stdin.on('data', (piece) => (input += piece)).on('end', async () => {
  const answer = await fetch('http://127.0.0.1:${(server.address() as AddressInfo).port}', { method: 'POST', body: JSON.stringify({ args: process.argv.slice(2), input }) });
  const { code, output, said } = await answer.json();
  process.stdout.write(output);
  process.stderr.write(said);
  process.exitCode = code;
});
`;
    writeFileSync(join(bin, 'gh'), program, { mode: 0o755 });
    vi.stubEnv('PATH', [bin, process.env.PATH].join(delimiter));
    return standIn;
  }

  stop() {
    this.server.close();
  }

  /** With a bare repository on this disk, to which the address of GitHub leads in git. */
  add(home: string, name: string): Repo {
    const repo: Repo = { git: join(home, `${name.replace('/', '-')}.git`), pulls: [], issues: [] };
    gitIn(home, 'init', '-q', '--bare', repo.git);
    gitIn(home, 'config', '--global', '--add', `url.${repo.git}.insteadOf`, `git@github.com:${name}.git`);
    this.repos.set(name, repo);
    return repo;
  }

  fail(at: RegExp, how: Fault['how'], times = 1) {
    this.faults.push({ at, how, times });
  }

  private answer(args: string[], input: string): { code: number; output: string; said: string } {
    const body = JSON.parse(input) as Record<string, unknown>;
    const option = (name: string) => args[args.indexOf(name) + 1];
    if (args[0] !== 'api' || option('--hostname') !== 'github.com' || option('--input') !== '-') return { code: 1, output: '', said: `The stand-in does not know ${args.join(' ')}.` };
    const isQuestion = args[1] === 'graphql';
    const name = isQuestion ? /^query (\w+)/.exec(body.query as string)![1]! : `${option('--method')} ${args[5]}`;
    this.calls.push(name);
    const fault = this.faults.find(({ at }) => at.test(name));
    if (fault && --fault.times <= 0) this.faults.splice(this.faults.indexOf(fault), 1);
    if (fault?.how === 'away') return { code: 1, output: '', said: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n' };
    if (fault?.how === 'signed-out') return { code: 4, output: '', said: 'To get started with GitHub CLI, please run:  gh auth login\n' };
    if (typeof fault?.how === 'object') return refused(fault.how.status, fault.how.body);
    const answer = isQuestion ? this.question(name, body.variables as never) : this.change(name, body as never);
    this.after(name);
    return fault?.how === 'lost' ? { code: 1, output: '', said: 'error connecting to api.github.com\n' } : answer;
  }

  private question(name: string, given: { owner: string; name: string; number: number; branch: string; ref: string; text: string }) {
    if (name === 'Search') {
      const [, at, words] = /^repo:(\S+) is:issue is:open in:title,body "(.*)"$/.exec(given.text)!;
      return done({ data: { search: { nodes: this.repos.get(at!)!.issues.filter(({ title }) => title.includes(words!)).map((one) => this.issue(at!, one)) } } });
    }
    const at = `${given.owner}/${given.name}`;
    const repo = this.repos.get(at);
    if (!repo) return { code: 1, output: JSON.stringify({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: `Could not resolve to a Repository with the name '${at}'.` }] }), said: 'gh: Could not resolve to a Repository\n' };
    const branches = gitIn(repo.git, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
    const pull = repo.pulls.find(({ number }) => number === given.number);
    const answer = (repository: object, more = {}) => done({ data: { ...more, repository: { nameWithOwner: at, ...repository } } });
    switch (name) {
      case 'Account': return answer({}, { viewer: { login: this.me } });
      case 'Target': return answer({ isArchived: false, defaultBranchRef: { name: 'main' }, ref: branches.includes(given.ref.slice(11)) ? { name: given.ref.slice(11) } : null });
      case 'OfBranch': return answer({ pullRequests: { nodes: repo.pulls.filter(({ head }) => head === given.branch).map((one) => ({ number: one.number, url: urlOf(at, one), title: one.title, state: one.state, headRefOid: one.headOid, headRepository: { nameWithOwner: one.from } })) } });
      case 'Body': return answer({ pullRequest: pull && { body: pull.body } });
      case 'Reviews': return answer({ pullRequest: pull && { reviews: { nodes: pull.reviews.map(({ url, body, author }) => ({ url, body, viewerDidAuthor: author === this.me })) } } });
      case 'Issues': return answer({ issues: { nodes: repo.issues.map((one) => this.issue(at, one)) } });
      case 'Pulls': return answer({ pullRequests: { nodes: repo.pulls.filter(({ state }) => state === 'OPEN').map((one) => ({
        number: one.number, url: urlOf(at, one), title: one.title, isDraft: one.draft, state: one.state, updatedAt: AT, headRefName: one.head, baseRefName: one.base, viewerDidAuthor: one.author === this.me, reviewDecision: null,
        author: person(one.author), reviewRequests: { totalCount: 1 }, reviewThreads: { nodes: [{ isResolved: true }, { isResolved: false }] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
      })) } });
      case 'Read': {
        const issue = repo.issues.find(({ number }) => number === given.number);
        if (issue) return answer({ issueOrPullRequest: { __typename: 'Issue', number: issue.number, url: `${URL_OF}/${at}/issues/${issue.number}`, title: issue.title, body: issue.body, author: person(issue.author), comments: { nodes: issue.comments.map((body, index) => ({ id: `c${index}`, createdAt: AT, body, author: null })) } } });
        if (!pull) return answer({ issueOrPullRequest: null });
        return answer({ issueOrPullRequest: {
          __typename: 'PullRequest', number: pull.number, url: urlOf(at, pull), title: pull.title, body: pull.body, state: pull.state, headRefOid: pull.headOid, baseRefName: pull.base, author: person(pull.author), comments: { nodes: [] },
          reviews: { nodes: [{ id: 'r1', submittedAt: AT, body: 'Looks fine.\r\n', author: person('robot[bot]') }, { id: 'r2', submittedAt: null, body: 'Not sent yet', author: person(this.me) }] },
          reviewThreads: { nodes: [{ isResolved: true, path: 'a.txt', line: null, originalLine: 2, comments: { nodes: [{ id: 't1', createdAt: '2026-12-23T10:00:00Z', body: 'Why?', author: person('noor') }] } }] },
        } });
      }
    }
    return { code: 1, output: '', said: `The stand-in does not know the question ${name}.` };
  }

  private issue = (at: string, one: Repo['issues'][number]) => ({
    number: one.number, url: `${URL_OF}/${at}/issues/${one.number}`, title: one.title, updatedAt: AT, author: person(one.author), labels: { nodes: [{ name: 'bug' }] }, comments: { totalCount: one.comments.length }, repository: { nameWithOwner: at },
  });

  private change(name: string, given: Record<string, never>) {
    const [, at, number, kind] = /^(?:POST|PATCH) repos\/([^/]+\/[^/]+)\/pulls(?:\/(\d+))?(?:\/(reviews))?$/.exec(name) ?? [];
    const repo = this.repos.get(at ?? '');
    if (!repo) return refused(404, { message: 'Not Found' });
    const pull = repo.pulls.find((one) => one.number === Number(number));
    if (name.startsWith('PATCH')) {
      pull!.body = given.body!;
      return done({ number: pull!.number, html_url: urlOf(at!, pull!) });
    }
    if (kind) {
      const { event, body, commit_id: commit, comments } = given as unknown as { event: string; body: string; commit_id: string; comments: Pull['reviews'][number]['comments'] };
      const url = `${urlOf(at!, pull!)}#pullrequestreview-${++this.count}`;
      pull!.reviews.push({ url, body, author: this.me, event, commit, comments });
      return done({ id: this.count, html_url: url });
    }
    const { title, body, head, base, draft } = given as unknown as { title: string; body: string; head: string; base: string; draft: boolean };
    const [branch, owner] = head.split(':').reverse() as [string, string | undefined];
    const from = owner ? `${owner}/${at!.split('/')[1]}` : at!;
    const headOid = gitIn(this.repos.get(from)!.git, 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`);
    if (!headOid) return refused(422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', field: 'head', code: 'invalid' }] });
    if (repo.pulls.some((one) => one.head === branch && one.from === from && one.state === 'OPEN')) return refused(422, { message: 'Validation Failed', errors: [{ resource: 'PullRequest', code: 'custom', message: `A pull request already exists for ${from.split('/')[0]}:${branch}.` }] });
    const made: Pull = { number: ++this.count, title, body, state: 'OPEN', head: branch, headOid, base, from, draft, author: this.me, reviews: [] };
    repo.pulls.push(made);
    return done({ number: made.number, html_url: urlOf(at!, made), title });
  }
}

const urlOf = (at: string, { number }: { number: number }) => `${URL_OF}/${at}/pull/${number}`;
const done = (answer: object) => ({ code: 0, output: JSON.stringify(answer), said: '' });
const refused = (status: number, body: object) => ({ code: 1, output: JSON.stringify(body), said: `gh: ${(body as { message?: string }).message ?? 'No'} (HTTP ${status})\n` });
