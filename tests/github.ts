import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { gitIn } from './git-in.ts';

// Plays GitHub behind a stand-in for `gh`. The answers have the shape of the real ones, as far as
// tests/fixtures/github and the published schema show it. It refuses what it does not know.

/** A comment, or what somebody wrote with a review. */
export interface Remark {
  id: string;
  author: string;
  body: string;
  editor?: string;
  /** The user did not send it yet. */
  pending?: boolean;
  at?: string;
}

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
  threads?: { id: string; resolved: boolean; path: string; line: number; comments: Remark[] }[];
  /** How many threads there are that it does not give. */
  olderThreads?: number;
  comments?: Remark[];
  verdicts?: Remark[];
  /** Whom GitHub asks for a review. Each request is noted in `requests`. */
  asked?: string[];
  requests?: string[];
  /** The state of its checks together, as GitHub calls it. */
  checks?: string;
  /** What GitHub makes of all reviews together. */
  decision?: string;
  reviews: { url: string; body: string; author: string; event: string; commit: string; comments: { path: string; line: number; side: string; body: string }[] }[];
}

export interface Repo {
  /** The bare repository on this disk. */
  git: string;
  pulls: Pull[];
  /** Who can write there, beside the user. */
  writers: string[];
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
  /** Where git reads that the address of GitHub leads to this disk. */
  settings = ['--global'];
  private constructor(private readonly server: Server) {}

  /** Puts its `gh` in this folder. */
  static async start(bin: string): Promise<GitHubStandIn> {
    const server = createServer((request, response) => {
      let text = '';
      request.setEncoding('utf8').on('data', (piece: string) => (text += piece));
      request.on('end', () => {
        const { args, input } = JSON.parse(text) as { args: string[]; input: string };
        // Something can still ask when its test is over and the folder is gone.
        const isOver = [...standIn.repos.values()].some((repo) => !existsSync(repo.git));
        response.end(JSON.stringify(isOver ? { code: 1, output: '', said: 'error connecting to api.github.com\n' } : standIn.answer(args, input)));
      });
    });
    const standIn = new GitHubStandIn(server);
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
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
    return standIn;
  }

  stop() {
    this.server.close();
  }

  /** With a bare repository on this disk, to which the address of GitHub leads in git. */
  add(home: string, name: string, place = home): Repo {
    const repo: Repo = { git: join(place, `${name.replace('/', '-')}.git`), pulls: [], writers: [], issues: [] };
    gitIn(home, 'init', '-q', '--bare', repo.git);
    gitIn(home, 'config', ...this.settings, '--add', `url.${repo.git}.insteadOf`, `git@github.com:${name}.git`);
    this.repos.set(name, repo);
    return repo;
  }

  fail(at: RegExp, how: Fault['how'], times = 1) {
    this.faults.push({ at, how, times });
  }

  private answer(args: string[], input: string): { code: number; output: string; said: string } {
    const body = JSON.parse(input) as Record<string, unknown>;
    const option = (name: string) => args[args.indexOf(name) + 1];
    if (args.includes('rate_limit')) return done({ resources: { graphql: { limit: 5000, remaining: 0, reset: Math.floor(Date.now() / 1000) } } });
    if (args[0] !== 'api' || option('--hostname') !== 'github.com' || option('--input') !== '-') return { code: 1, output: '', said: `The stand-in does not know ${args.join(' ')}.` };
    const isQuestion = args[1] === 'graphql';
    const name = isQuestion ? /^(?:query|mutation) (\w+)/.exec(body.query as string)![1]! : `${option('--method')} ${args[5]}`;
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
    if (name === 'Open') return this.open(given as never);
    if (name === 'Resolve' || name === 'Reopen') {
      const { thread } = given as unknown as { thread: string };
      const found = [...this.repos.values()].flatMap(({ pulls }) => pulls).flatMap(({ threads = [] }) => threads).find(({ id }) => id === thread)!;
      this.resolved.push(thread);
      found.resolved = name === 'Resolve';
      return done({ data: { [name === 'Resolve' ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id: thread, isResolved: found.resolved } } } });
    }
    if (name === 'Short') {
      const some = given as unknown as Record<string, string | number>;
      const count = Object.keys(some).length / 3;
      const pulls = Array.from({ length: count }, (_, n) => this.repos.get(`${some[`owner${n}`]}/${some[`name${n}`]}`)?.pulls.find(({ number }) => number === some[`number${n}`]));
      return done({ data: Object.fromEntries(pulls.map((one, n) => [`p${n}`, { pullRequest: one ? { updatedAt: this.changedAt(one), state: one.state, headRefOid: this.headOf(one) } : null }])) });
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
      case 'MayWrite': {
        const { login } = given as unknown as { login: string };
        return answer({ collaborators: { edges: repo.writers.filter((one) => one.startsWith(login)).map((one) => ({ permission: 'WRITE', node: { login: one } })) } });
      }
      case 'Full': return answer({ pullRequest: pull && this.whole(at, pull) }, { viewer: { login: this.me } });
      case 'Read': {
        const issue = repo.issues.find(({ number }) => number === given.number);
        const about = ({ body, author }: { body: string; author: string }) => ({ body, createdAt: AT, viewerDidAuthor: author === this.me, author: person(author) });
        const list = (nodes: object[], older = 0) => ({ totalCount: nodes.length + older, nodes });
        if (issue) return answer({ issueOrPullRequest: { __typename: 'Issue', number: issue.number, url: `${URL_OF}/${at}/issues/${issue.number}`, title: issue.title, ...about(issue), comments: list(issue.comments.map((body, index) => ({ id: `c${index}`, createdAt: AT, viewerDidAuthor: false, body, author: null }))) } });
        if (!pull) return answer({ issueOrPullRequest: null });
        const old = { id: 't1', createdAt: '2026-12-23T10:00:00Z', viewerDidAuthor: false, state: 'SUBMITTED', body: 'Why?', author: person('noor') };
        const remark = (one: Remark) => ({ ...about(one), id: one.id, createdAt: one.at ?? AT, state: one.pending ? 'PENDING' : 'SUBMITTED' });
        return answer({ issueOrPullRequest: {
          __typename: 'PullRequest', number: pull.number, url: urlOf(at, pull), title: pull.title, ...about(pull), state: pull.state, headRefOid: pull.headOid, baseRefName: pull.base, comments: list((pull.comments ?? []).map(remark)),
          reviews: list([{ ...about({ body: 'Looks fine.\r\n', author: 'robot[bot]' }), id: 'r1', submittedAt: AT }, { ...about({ body: 'Not sent yet', author: this.me }), id: 'r2', submittedAt: null }]),
          reviewThreads: list([{ id: 'T0', isResolved: true, viewerCanReply: true, viewerCanResolve: false, viewerCanUnresolve: true, path: 'a.txt', line: null, originalLine: 2, start: { nodes: [old] }, comments: list([old]) },
            ...(pull.threads ?? []).map((one) => ({ id: one.id, isResolved: one.resolved, viewerCanReply: true, viewerCanResolve: !one.resolved, viewerCanUnresolve: one.resolved, path: one.path, line: one.line, originalLine: one.line, start: { nodes: one.comments.slice(0, 1).map(remark) }, comments: { totalCount: one.comments.length, nodes: one.comments.slice(-50).map(remark) } }))], pull.olderThreads),
        } });
      }
    }
    return { code: 1, output: '', said: `The stand-in does not know the question ${name}.` };
  }

  /** All open pull requests of some repositories. A name with an @ is a team, and "@garden" is one of the user. */
  private open(given: { asks: string } & Record<string, string>) {
    const count = (Object.keys(given).length - 1) / 2;
    const names = Array.from({ length: count }, (_, n) => `${given[`owner${n}`]}/${given[`name${n}`]}`);
    const isAsked = (one: Pull) => (one.asked ?? []).some((name) => name === this.me || name === '@garden');
    const all = names.map((at) => ({ at, repo: this.repos.get(at) }));
    const asks = all.flatMap(({ at, repo }) => (repo?.pulls ?? []).filter((one) => one.state === 'OPEN' && isAsked(one) && given.asks.includes(`repo:${at}`)).map((one) => ({ url: urlOf(at, one) })));
    const about = (at: string, one: Pull) => ({
      number: one.number, url: urlOf(at, one), title: one.title, isDraft: one.draft, state: one.state, updatedAt: AT, headRefName: one.head, headRefOid: this.headOf(one), baseRefName: one.base, additions: 3, deletions: 1, changedFiles: 2,
      viewerDidAuthor: one.author === this.me, reviewDecision: one.decision ?? null, isInMergeQueue: false, author: person(one.author), headRepository: { nameWithOwner: one.from }, autoMergeRequest: null, assignees: { nodes: [] },
      reviewRequests: { nodes: (one.asked ?? []).map((name) => ({ requestedReviewer: name.startsWith('@') ? { __typename: 'Team', slug: name.slice(1) } : person(name) })) }, viewerLatestReview: null, latestOpinionatedReviews: { nodes: [] },
      reviewThreads: { nodes: (one.threads ?? []).map(({ resolved }) => ({ isResolved: resolved })) }, commits: { nodes: [{ commit: { statusCheckRollup: one.checks ? { state: one.checks } : null } }] },
    });
    return done({ data: { viewer: { login: this.me }, search: { nodes: asks }, ...Object.fromEntries(all.map(({ at, repo }, n) => [`r${n}`, repo ? { nameWithOwner: at, pullRequests: { nodes: repo.pulls.filter(({ state }) => state === 'OPEN').map((one) => about(at, one)) } } : null])) } });
  }

  readonly resolved: string[] = [];
  private headOf = ({ from, head, headOid }: Pull) => gitIn(this.repos.get(from)!.git, 'for-each-ref', '--format=%(objectname)', `refs/heads/${head}`) || headOid;
  /** Another one as soon as anything is different. */
  private changedAt = (one: Pull) => createHash('sha256').update(JSON.stringify([one, this.headOf(one)])).digest('hex');

  /** As GitHub gives the first and the last 60 of a thread. */
  private within = (all: object[]) => ({ start: { nodes: all.slice(0, 1) }, comments: { totalCount: all.length, nodes: all.slice(-60) } });

  private whole(at: string, one: Pull) {
    const page = (nodes: object[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
    const remark = ({ id, author, body, editor }: Remark) => ({ id, databaseId: Number(id.replace(/\D/g, '')), body, url: `${urlOf(at, one)}#${id}`, createdAt: AT, lastEditedAt: editor ? AT : null, viewerDidAuthor: author === this.me, author: person(author), editor: editor ? person(editor) : null });
    return {
      number: one.number, url: urlOf(at, one), title: one.title, state: one.state, updatedAt: this.changedAt(one), headRefName: one.head, headRefOid: this.headOf(one), baseRefName: one.base, viewerDidAuthor: one.author === this.me, headRepository: { nameWithOwner: one.from },
      reviewRequests: { nodes: (one.asked ?? []).map((login) => ({ requestedReviewer: { login } })) },
      reviewThreads: page((one.threads ?? []).map((thread) => ({ id: thread.id, isResolved: thread.resolved, viewerCanResolve: true, path: thread.path, line: thread.line, originalLine: thread.line, ...this.within(thread.comments.map((it) => ({ ...remark(it), state: 'SUBMITTED' }))) }))),
      comments: page((one.comments ?? []).map(remark)),
      reviews: page((one.verdicts ?? []).map((it) => ({ ...remark(it), state: 'COMMENTED', submittedAt: AT }))),
    };
  }

  /** What Puffin can write in a pull request that it watches. */
  private inPull(name: string, given: { body: string; reviewers: string[] }) {
    const [, at, number, comment] = /^POST repos\/([^/]+\/[^/]+)\/(?:pulls|issues)\/(\d+)\/(?:comments(?:\/(\d+)\/replies)?|requested_reviewers)$/.exec(name) ?? [];
    const pull = this.repos.get(at ?? '')?.pulls.find((one) => one.number === Number(number));
    if (!pull) return null;
    if (name.endsWith('requested_reviewers')) {
      if (!given.reviewers.every((one) => this.repos.get(at!)!.writers.includes(one))) return refused(422, { message: 'Reviews may only be requested from collaborators.' });
      (pull.requests ??= []).push(...given.reviewers);
      pull.asked = [...new Set([...(pull.asked ?? []), ...given.reviewers])];
      return done({ number: pull.number });
    }
    const made: Remark = { id: `c${++this.count}`, author: this.me, body: given.body };
    if (comment) {
      const thread = pull.threads?.find(({ comments: [first] }) => first!.id.replace(/\D/g, '') === comment); // Only the first one takes replies.
      if (!thread) return refused(404, { message: 'Not Found' });
      thread.comments.push(made);
    } else (pull.comments ??= []).push(made);
    return done({ id: this.count, html_url: `${urlOf(at!, pull)}#${made.id}` });
  }

  private issue = (at: string, one: Repo['issues'][number]) => ({
    number: one.number, url: `${URL_OF}/${at}/issues/${one.number}`, title: one.title, updatedAt: AT, viewerDidAuthor: one.author === this.me, author: person(one.author), labels: { nodes: [{ name: 'bug' }] }, comments: { totalCount: one.comments.length }, repository: { nameWithOwner: at },
  });

  private change(name: string, given: Record<string, never>) {
    const written = this.inPull(name, given as never);
    if (written) return written;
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
