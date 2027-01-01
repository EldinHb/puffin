import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
  threads?: { id: string; resolved: boolean; /** The code changed since. */ outdated?: boolean; /** It came with a review of this kind. */ with?: string; path: string; line: number; comments: Remark[] }[];
  /** How many threads there are that it does not give. */
  olderThreads?: number;
  comments?: Remark[];
  /** What somebody wrote with a review. `state` as GitHub calls it, and else only a comment. */
  verdicts?: (Remark & { state?: string })[];
  /** Whom GitHub asks for a review. Each request is noted in `requests`. */
  asked?: string[];
  requests?: string[];
  /** When it was opened. */
  at?: string;
  /** The state of its checks together, as GitHub calls it. "SKIPPED": all of them were, which it calls a success. */
  checks?: string;
  /** Those of its newest commit, or of the commit `of`. */
  runs?: Check[];
  /** What GitHub makes of all reviews together. */
  decision?: string;
  /** GitHub merges it by itself once it is approved. */
  mergesItself?: boolean;
  /** The same, with who turned it on and how it will merge. */
  auto?: { by: string; way: string } | null;
  /** How GitHub calls whether it can be merged. "CLEAN" without it. */
  mergeState?: string;
  /** When it got another branch to go into. */
  baseChangedAt?: string;
  /** The name of the last time that it was opened again. */
  reopened?: string;
  /** When that was. */
  reopenedAt?: string;
  mergedBy?: string;
  /** The commit that was merged, which stays the head of it whatever the branch does after. */
  mergedHead?: string;
  /** When it was merged or closed. */
  endedAt?: string;
  /** The commit that it became, and how. */
  merged?: { oid: string; way: string };
  /** Who pushed, the newest first, when that is not its author. */
  pushedBy?: string[];
  reviews: { url: string; body: string; author: string; event: string; commit: string; /** When, or else long ago. */ at?: string; /** Who took it back, or the commit that made it out of date. */ dismissed?: { by?: string; commit?: string }; comments: { path: string; line: number; side: string; body: string }[] }[];
}

export interface Check {
  name: string;
  conclusion: string;
  /** What it printed. */
  log?: string;
  /** When it was over. */
  at?: string;
  /** Not of GitHub's own. */
  isOther?: boolean;
  of?: string;
}

export interface Repo {
  /** The bare repository on this disk. */
  git: string;
  /** The repository that this one is a fork of. */
  parent?: string;
  pulls: Pull[];
  /** The checks of its branch main. */
  runs?: Check[];
  /** Who can write there, beside the user. */
  writers: string[];
  /** Those whose reviews do not count there, because they cannot write. */
  strangers?: string[];
  /** What came into main lately. */
  history?: string[];
  /** There is always one page more of it. */
  isEndless?: boolean;
  /** The facts of its pull requests do not have the newest reviews of the user yet. */
  isBehind?: boolean;
  ways?: ('MERGE' | 'SQUASH' | 'REBASE')[];
  hasQueue?: boolean;
  /** Pull requests can be merged by GitHub itself there. */
  allowsAuto?: boolean;
  /** GitHub removes the branch of a pull request by itself there after a merge. */
  deletesBranch?: boolean;
  /** What the user may do there, when it is less than writing. */
  permission?: string;
  /** Numbers of open ones that are further down than Puffin reads. */
  tooFar?: number[];
  issues: { number: number; title: string; body: string; author: string; comments: string[] }[];
}

/** What happens instead of the next answer to this kind of request. "lost": it is done, and nobody hears it. */
type Fault = { at: RegExp; how: 'lost' | 'away' | { status: number; body: object } | /** An answer that nobody expects. */ { says: object } | 'signed-out'; times: number };

/**
 * The commit of a branch in a repository, read from its files. Every answer asks this for every pull
 * request, and a git for each would hold up the engine, which runs in the same process.
 */
function branchIn(repository: string, branch: string) {
  const text = (path: string) => (existsSync(join(repository, path)) ? readFileSync(join(repository, path), 'utf8') : '');
  const ref = `refs/heads/${branch}`;
  return text(ref).trim() || text('packed-refs').split('\n').find((line) => line.endsWith(` ${ref}`))?.split(' ')[0];
}

const person = (login: string) => ({ login, __typename: login.endsWith('[bot]') ? 'Bot' : 'User' });
const STATES: Record<string, string> = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' };
const stateOf = ({ event, dismissed }: Pick<Pull['reviews'][number], 'event' | 'dismissed'>) => (dismissed ? 'DISMISSED' : STATES[event]);
const URL_OF = 'https://github.com';
const AT = '2026-12-24T10:00:00Z';

export class GitHubStandIn {
  readonly repos = new Map<string, Repo>();
  readonly faults: Fault[] = [];
  /** What came in, such as `POST repos/garden/greenhouse/pulls`, or the name of a question. */
  readonly calls: string[] = [];
  /** How often `gh` was started at all, also for a computer that this one does not play. */
  starts = 0;
  /** What `gh` says for a computer that it does not play. */
  elsewhere: string | null = null;
  /** The computers that it plays, and those that it was asked about beside them. */
  readonly hosts = ['github.com'];
  readonly others: string[] = [];
  me = 'sam';
  /** Runs when it did what was asked, and before anybody hears it. */
  after: (name: string) => void = () => {};
  /** The answer is made, and goes out when this is over. */
  holds: (name: string) => Promise<void> | undefined = () => undefined;
  /** Everything changed in this second, as GitHub says it. */
  moment: Date | null = null;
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
        const answer = isOver ? { code: 1, output: '', said: 'error connecting to api.github.com\n' } : standIn.answer(args, input);
        void Promise.resolve(standIn.holds(standIn.calls.at(-1)!)).then(() => response.end(JSON.stringify(answer)));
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
    this.starts++;
    const body = JSON.parse(input || '{}') as Record<string, unknown>;
    const option = (name: string) => args[args.indexOf(name) + 1];
    if (args.includes('rate_limit')) return done({ resources: { graphql: { limit: 5000, remaining: 0, reset: Math.floor(Date.now() / 1000) } } });
    const log = /^repos\/(.+?)\/actions\/jobs\/(\d+)\/logs$/.exec(args.at(-1)!);
    if (log) {
      this.calls.push('Log');
      const run = this.allRuns(log[1]!)[Number(log[2]) - 1];
      return run?.log === undefined ? refused(404, { message: 'Not Found' }) : { code: 0, output: run.log, said: '' };
    }
    const activity = /^repos\/(.+?)\/activity\?per_page=100&ref=refs%2Fheads%2F(.+)$/.exec(args.at(-1)!);
    if (activity) {
      this.calls.push('Activity');
      const pull = this.repos.get(activity[1]!)?.pulls.find(({ head }) => head === decodeURIComponent(activity[2]!));
      return pull ? { code: 0, output: JSON.stringify((pull.pushedBy ?? [pull.author]).map((login) => ({ after: this.headOf(pull), actor: { login }, timestamp: AT }))), said: '' } : refused(404, { message: 'Not Found' });
    }
    const isPlayed = this.hosts.includes(option('--hostname')!);
    if (!isPlayed) this.others.push(option('--hostname')!);
    if (args[0] !== 'api' || !isPlayed || option('--input') !== '-') return { code: 1, output: '', said: this.elsewhere ?? `The stand-in does not know ${args.join(' ')}.` };
    const isQuestion = args[1] === 'graphql';
    const name = isQuestion ? /^(?:query|mutation) (\w+)/.exec(body.query as string)![1]! : `${option('--method')} ${args[5]}`;
    this.calls.push(name);
    const fault = this.faults.find(({ at }) => at.test(name));
    if (fault && --fault.times <= 0) this.faults.splice(this.faults.indexOf(fault), 1);
    if (fault?.how === 'away') return { code: 1, output: '', said: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n' };
    if (fault?.how === 'signed-out') return { code: 4, output: '', said: 'To get started with GitHub CLI, please run:  gh auth login\n' };
    if (typeof fault?.how === 'object' && 'says' in fault.how) return done(fault.how.says);
    if (typeof fault?.how === 'object') return refused(fault.how.status, fault.how.body);
    const answer = isQuestion ? this.question(name, body.variables as never) : this.change(name, body as never);
    this.after(name);
    return fault?.how === 'lost' ? { code: 1, output: '', said: 'error connecting to api.github.com\n' } : answer;
  }

  private ofBranch(at: string, one: Pull) {
    return { number: one.number, url: urlOf(at, one), state: one.state, headRefOid: this.headOf(one), baseRefName: one.base, mergeCommit: one.merged ? { oid: one.merged.oid } : null, headRepository: { nameWithOwner: one.from } };
  }

  /** As GitHub pages them: the last 100 of the open ones among the first `end`, and where those begin. */
  private openFrom(at: string, all: Pull[], end: number) {
    const open = all.slice(0, end).flatMap((one, index) => (one.state === 'OPEN' ? [{ one, index }] : []));
    const page = open.slice(-100);
    return { pageInfo: { hasPreviousPage: open.length > page.length, startCursor: page.length ? String(page[0]!.index) : null }, nodes: page.map(({ one }) => this.ofBranch(at, one)) };
  }

  private question(name: string, given: { owner: string; name: string; number: number; branch: string; ref: string; text: string }) {
    if (name === 'Search') {
      const [, at, words] = /^repo:(\S+) is:issue is:open in:title,body "([^"\\]*)"$/.exec(given.text)!;
      return done({ data: { search: { nodes: this.repos.get(at!)!.issues.filter(({ title }) => title.includes(words!)).map((one) => this.issue(at!, one)) } } });
    }
    if (name === 'Find') {
      const [, places, , words] = /^((?:repo:\S+ )+)is:open (in:title,body "([^"\\]*)"|sort:updated-desc)$/.exec(given.text)!;
      const all = [...places!.matchAll(/repo:(\S+)/g)].flatMap(([, at]) => this.findables(at!));
      return done({ data: { search: { nodes: all.filter(({ title, state }) => state === 'OPEN' && title.includes(words ?? '')) } } });
    }
    if (name === 'Open') return this.open(given as never);
    if (name === 'Approved') {
      const { text, me } = given as unknown as { text: string; me: string };
      const at = /^repo:(\S+) is:pr -author:@me reviewed-by:@me updated:>=\d{4}-\d\d-\d\d sort:updated-desc$/.exec(text)![1]!;
      return done({ data: { search: { nodes: this.repos.get(at)!.pulls.filter(({ author, reviews }) => author !== me && reviews.some((one) => one.author === me)).map((one) => ({ url: urlOf(at, one), author: person(one.author), reviews: { nodes: one.reviews.filter(({ author, event }) => author === me && event === 'APPROVE').map(({ body }) => ({ submittedAt: one.at ?? AT, body })) } })) } } });
    }
    if (name === 'Resolve' || name === 'Reopen') {
      const { thread } = given as unknown as { thread: string };
      const found = [...this.repos.values()].flatMap(({ pulls }) => pulls).flatMap(({ threads = [] }) => threads).find(({ id }) => id === thread)!;
      this.resolved.push(thread);
      found.resolved = name === 'Resolve';
      return done({ data: { [name === 'Resolve' ? 'resolveReviewThread' : 'unresolveReviewThread']: { thread: { id: thread, isResolved: found.resolved } } } });
    }
    if (name === 'AutoMerge' || name === 'NoAutoMerge') {
      const { id, way, head } = given as unknown as { id: string; way: string; head: string };
      const [at, repo, pull] = [...this.repos].flatMap(([at, repo]) => repo.pulls.filter(({ number }) => `PR_${number}` === id).map((pull) => [at, repo, pull] as const))[0]!;
      const no = (message: string) => ({ code: 1, output: JSON.stringify({ data: { [name]: null }, errors: [{ type: 'UNPROCESSABLE', message }] }), said: `gh: ${message}\n` });
      if (pull.state !== 'OPEN') return no('Pull request is closed');
      if (name === 'AutoMerge') {
        if (!repo.allowsAuto) return no('Pull request Auto merge is not allowed for this repository');
        if (head !== this.headOf(pull)) return no(`Expected head sha was ${head}`);
        if (['CLEAN', 'HAS_HOOKS', 'UNSTABLE'].includes(pull.mergeState ?? 'CLEAN')) return no('Pull request is in clean status');
      }
      Object.assign(pull, { mergesItself: false, auto: name === 'AutoMerge' ? { by: this.me, way } : null });
      return done({ data: { [name]: { pullRequest: { url: urlOf(at, pull) } } } });
    }
    if (name === 'Ready' || name === 'UpdateBranch') {
      const { id, head } = given as unknown as { id: string; head: string };
      const [at, repo, pull] = [...this.repos].flatMap(([at, repo]) => repo.pulls.filter(({ number }) => `PR_${number}` === id).map((pull) => [at, repo, pull] as const))[0]!;
      const no = (message: string) => ({ code: 1, output: JSON.stringify({ data: { [name]: null }, errors: [{ type: 'UNPROCESSABLE', message }] }), said: `gh: ${message}\n` });
      if (pull.state !== 'OPEN') return no('Pull request is closed');
      if (name === 'Ready') pull.draft = false;
      else {
        if (head !== this.headOf(pull)) return no(`Expected head sha was ${head}`);
        const [base, tip] = [pull.base, pull.head].map((branch) => gitIn(repo.git, 'rev-parse', `refs/heads/${branch}`)) as [string, string];
        const tree = gitIn(repo.git, 'merge-tree', '--write-tree', tip, base);
        const merged = gitIn(repo.git, '-c', 'user.name=GitHub', '-c', 'user.email=noreply@github.com', 'commit-tree', tree, '-p', tip, '-p', base, '-m', `Merge ${pull.base} into ${pull.head}`);
        gitIn(repo.git, 'update-ref', `refs/heads/${pull.head}`, merged, tip);
        pull.mergeState = 'CLEAN';
      }
      return done({ data: { [name]: { pullRequest: { url: urlOf(at, pull) } } } });
    }
    if (name === 'Short') {
      const some = given as unknown as Record<string, string | number>;
      const count = Object.keys(some).length / 3;
      const pulls = Array.from({ length: count }, (_, n) => this.repos.get(`${some[`owner${n}`]}/${some[`name${n}`]}`)?.pulls.find(({ number }) => number === some[`number${n}`]));
      return done({ data: Object.fromEntries(pulls.map((one, n) => [`p${n}`, { pullRequest: one ? { updatedAt: this.changedAt(one), state: one.state, headRefOid: this.headOf(one), baseRefName: one.base } : null }])) });
    }
    const at = `${given.owner}/${given.name}`;
    const repo = this.repos.get(at);
    if (!repo) return { code: 1, output: JSON.stringify({ data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: `Could not resolve to a Repository with the name '${at}'.` }] }), said: 'gh: Could not resolve to a Repository\n' };
    const branches = gitIn(repo.git, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
    const pull = repo.pulls.find(({ number }) => number === given.number);
    const answer = (repository: object, more = {}) => done({ data: { ...more, repository: { nameWithOwner: at, ...repository } } });
    switch (name) {
      case 'Account': return answer({}, { viewer: { login: this.me } });
      case 'Into': return answer({ pullRequests: { nodes: repo.pulls.filter(({ base, state }) => base === (given as unknown as { base: string }).base && state === 'OPEN').slice(0, 1).map(({ number }) => ({ number })) } });
      case 'Target': return answer({ isArchived: false, defaultBranchRef: { name: 'main' }, ref: branches.includes(given.ref.slice(11)) ? { name: given.ref.slice(11) } : null });
      case 'PullsOfBranches': {
        const some = Object.entries(given as unknown as Record<string, string>).filter(([key]) => /^b\d+$/.test(key));
        const fromOf = (all: Pull[]) => ({ nodes: all.map((one) => this.ofBranch(at, one)) });
        return answer({ parent: repo.parent ? { nameWithOwner: repo.parent } : null, ...Object.fromEntries(some.flatMap(([key, branch]) => {
          const from = repo.pulls.filter(({ head }) => head === branch);
          const into = repo.pulls.filter(({ base, state }) => base === branch && state === 'OPEN');
          return [
            [`from${key.slice(1)}`, fromOf(from.slice(-10))],
            [`open${key.slice(1)}`, this.openFrom(at, from, from.length)],
            [`into${key.slice(1)}`, { nodes: into.slice(-5).map((one) => ({ number: one.number, url: urlOf(at, one) })) }],
          ];
        })) });
      }
      case 'OlderPullsOfBranch': {
        const { branch, before } = given as unknown as { branch: string; before: string };
        return answer({ pullRequests: this.openFrom(at, repo.pulls.filter(({ head }) => head === branch), Number(before)) });
      }
      case 'OfBranch': return answer({ pullRequests: { nodes: repo.pulls.filter(({ head }) => head === given.branch).map((one) => ({ number: one.number, url: urlOf(at, one), title: one.title, state: one.state, headRefOid: one.headOid, headRepository: { nameWithOwner: one.from } })) } });
      case 'Body': return answer({ pullRequest: pull && { body: pull.body } });
      case 'Reviews': return answer({ pullRequest: pull && { reviews: { nodes: pull.reviews.map(({ url, body, author, event, dismissed, comments }) => ({ url, body, state: stateOf({ event, dismissed }), viewerDidAuthor: author === this.me, comments: { nodes: comments.map((one) => ({ path: one.path, body: one.body })) } })) } } });
      case 'Accounts': {
        const all = pull ? gitIn(repo.git, 'log', '--reverse', '--format=%H', `${pull.base}..${this.headOf(pull)}`).split('\n').filter(Boolean) : [];
        const user = pull && { user: { login: pull.author } };
        return answer({ pullRequest: pull && { headRefName: pull.head, headRepository: { nameWithOwner: pull.from }, commits: { totalCount: all.length, nodes: all.map((oid) => ({ commit: { oid, author: user, committer: user, signature: null } })) } } });
      }
      case 'Yours': return answer({ pullRequest: pull && { reviews: { nodes: pull.reviews.filter(({ author }) => author === (given as unknown as { me: string }).me).map(({ event, dismissed, commit, body }) => ({ state: stateOf({ event, dismissed }), body, commit: { oid: commit } })) } } });
      case 'Dismissed': return answer({ pullRequest: pull && { timelineItems: { nodes: pull.reviews.flatMap(({ body, dismissed }) => (dismissed ? [{ actor: dismissed.by ? person(dismissed.by) : null, pullRequestCommit: dismissed.commit ? { commit: { oid: dismissed.commit } } : null, review: { body } }] : [])) } } });
      case 'Lately': return answer({ defaultBranchRef: { target: { history: { pageInfo: { hasNextPage: repo.isEndless ?? false, endCursor: repo.isEndless ? 'more' : null }, nodes: (repo.history ?? []).map((message) => ({ message })) } } } });
      case 'Now': {
        const ways = repo.ways ?? ['SQUASH'];
        return done({ data: { viewer: { login: this.me }, repository: {
          nameWithOwner: at, defaultBranchRef: { name: 'main' }, deleteBranchOnMerge: repo.deletesBranch ?? false, viewerPermission: repo.permission ?? 'WRITE', viewerDefaultMergeMethod: 'SQUASH', autoMergeAllowed: repo.allowsAuto ?? false, mergeCommitAllowed: ways.includes('MERGE'), squashMergeAllowed: ways.includes('SQUASH'), rebaseMergeAllowed: ways.includes('REBASE'),
          pullRequest: pull ? { ...this.about(at, pull), mergeStateStatus: pull.mergeState ?? 'CLEAN', isMergeQueueEnabled: repo.hasQueue ?? false, mergedAt: pull.state === 'MERGED' ? (pull.endedAt ?? AT) : null, closedAt: pull.state === 'OPEN' ? null : (pull.endedAt ?? AT), mergedBy: pull.mergedBy ? { login: pull.mergedBy } : null, mergeCommit: pull.merged ?? null, words: { nodes: pull.reviews.filter(({ event, dismissed }) => event === 'APPROVE' && !dismissed).map(({ url, body, author }) => ({ id: pull.verdicts?.find((it) => it.author === author && it.body === body)?.id ?? url, state: 'APPROVED', body, author: { login: author } })) }, timelineItems: { nodes: pull.baseChangedAt ? [{ createdAt: pull.baseChangedAt }] : [] }, reopened: { nodes: pull.reopened ? [{ id: pull.reopened, createdAt: pull.reopenedAt ?? AT }] : [] } } : null,
        } } });
      }
      case 'One': return answer({ issueOrPullRequest: this.findables(at).find(({ number }) => number === given.number) ?? null });
      case 'Issues': return answer({ issues: { nodes: repo.issues.map((one) => this.issue(at, one)) } });
      case 'Pulls': return answer({ pullRequests: { nodes: repo.pulls.filter(({ state }) => state === 'OPEN').map((one) => ({
        number: one.number, url: urlOf(at, one), title: one.title, isDraft: one.draft, state: one.state, updatedAt: AT, headRefName: one.head, baseRefName: one.base, viewerDidAuthor: one.author === this.me, reviewDecision: null,
        author: person(one.author), reviewRequests: { totalCount: 1 }, reviewThreads: { nodes: [{ isResolved: true }, { isResolved: false }] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
      })) } });
      case 'MayWrite': {
        const { login } = given as unknown as { login: string };
        return answer({ collaborators: { edges: repo.writers.filter((one) => one.startsWith(login)).map((one) => ({ permission: 'WRITE', node: { login: one } })) } });
      }
      case 'Checks': {
        const runs = (pull?.runs ?? []).filter((one) => !one.of || one.of === this.headOf(pull!));
        return answer({ pullRequest: pull && { commits: { nodes: [{ commit: { oid: this.headOf(pull), ...this.rollup(at, runs) } }] } }, ref: { target: this.rollup(at, repo.runs ?? []) } });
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
        return answer({ defaultBranchRef: { name: 'main' }, issueOrPullRequest: {
          __typename: 'PullRequest', number: pull.number, url: urlOf(at, pull), title: pull.title, ...about(pull), state: pull.state, headRefOid: pull.headOid, baseRefName: pull.base, comments: list((pull.comments ?? []).map(remark)),
          reviews: list([{ ...about({ body: 'Looks fine.\r\n', author: 'robot[bot]' }), id: 'r1', submittedAt: AT }, { ...about({ body: 'Not sent yet', author: this.me }), id: 'r2', submittedAt: null }]),
          reviewThreads: list([{ id: 'T0', isResolved: true, viewerCanReply: true, viewerCanResolve: false, viewerCanUnresolve: true, path: 'a.txt', line: null, originalLine: 2, start: { nodes: [old] }, comments: list([old]) },
            ...(pull.threads ?? []).map((one) => ({ id: one.id, isResolved: one.resolved, viewerCanReply: true, viewerCanResolve: !one.resolved, viewerCanUnresolve: one.resolved, path: one.path, line: one.line, originalLine: one.line, start: { nodes: one.comments.slice(0, 1).map(remark) }, comments: { totalCount: one.comments.length, nodes: one.comments.slice(-50).map(remark) } }))], pull.olderThreads),
        } });
      }
    }
    return { code: 1, output: '', said: `The stand-in does not know the question ${name}.` };
  }

  private findables(at: string) {
    const { issues, pulls } = this.repos.get(at)!;
    const same = { updatedAt: AT, repository: { nameWithOwner: at } };
    const of = ({ number, title, author }: { number: number; title: string; author: string }) => ({ ...same, number, title, viewerDidAuthor: author === this.me, author: person(author) });
    return [
      ...issues.map((one) => ({ __typename: 'Issue', ...of(one), url: `${URL_OF}/${at}/issues/${one.number}`, state: 'OPEN' })),
      ...pulls.map((one) => ({ __typename: 'PullRequest', ...of(one), url: urlOf(at, one), state: one.state })),
    ];
  }

  /** All open pull requests of some repositories. A name with an @ is a team, and "@garden" is one of the user. */
  private open(given: { asks: string } & Record<string, string | null>) {
    const count = Object.keys(given).filter((key) => key.startsWith('owner')).length;
    const page = (n: number, all: Pull[]) => {
      const from = Number(given[`after${n}`] ?? 0);
      return { all: all.slice(from, from + 50), pageInfo: { hasNextPage: all.length > from + 50, endCursor: String(from + 50) } };
    };
    const names = Array.from({ length: count }, (_, n) => `${given[`owner${n}`]}/${given[`name${n}`]}`);
    const isAsked = (one: Pull) => (one.asked ?? []).some((name) => name === this.me || name === '@garden');
    const all = names.map((at) => ({ at, repo: this.repos.get(at) }));
    const asks = all.flatMap(({ at, repo }) => (repo?.pulls ?? []).filter((one) => one.state === 'OPEN' && isAsked(one) && given.asks.includes(`repo:${at}`)).map((one) => ({ url: urlOf(at, one) })));
    return done({ data: { viewer: { login: this.me }, search: { nodes: asks }, ...Object.fromEntries(all.map(({ at, repo }, n) => {
      const { all: some, pageInfo } = page(n, repo?.pulls.filter(({ state, number }) => state === 'OPEN' && !repo.tooFar?.includes(number)) ?? []);
      return [`r${n}`, repo ? { nameWithOwner: at, deleteBranchOnMerge: repo.deletesBranch ?? false, defaultBranchRef: { name: 'main' }, pullRequests: { pageInfo, nodes: some.map((one) => this.about(at, one)) } } : null];
    })) } });
  }

  private about = (at: string, one: Pull) => ({
    id: `PR_${one.number}`, number: one.number, url: urlOf(at, one), title: one.title, isDraft: one.draft, state: one.state, createdAt: one.at ?? AT, updatedAt: this.changedAt(one), headRefName: one.head, headRefOid: this.headOf(one), baseRefName: one.base, additions: 3, deletions: 1, changedFiles: 2,
    viewerDidAuthor: one.author === this.me, reviewDecision: one.decision ?? null, isInMergeQueue: false, author: person(one.author), headRepository: { nameWithOwner: one.from }, autoMergeRequest: this.autoOf(one), assignees: { nodes: [] },
    reviewRequests: { nodes: (one.asked ?? []).map((name) => ({ requestedReviewer: name.startsWith('@') ? { __typename: 'Team', slug: name.slice(1) } : person(name) })) }, viewerLatestReview: this.repos.get(at)!.isBehind ? null : this.yoursIn(one), latestOpinionatedReviews: { pageInfo: { hasNextPage: false }, nodes: one.reviews.filter(({ event, author, dismissed }, index) => !(author === this.me && this.repos.get(at)!.isBehind) && event !== 'COMMENT' && !dismissed && !one.reviews.slice(index + 1).some((it) => it.author === author && it.event !== 'COMMENT')).map(({ author, event, commit, at: when }) => ({ state: STATES[event], submittedAt: when ?? AT, authorCanPushToRepository: !this.repos.get(at)!.strangers?.includes(author), author: person(author), commit: { oid: commit } })) },
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: (one.threads ?? []).map(({ resolved }) => ({ isResolved: resolved })) }, commits: { nodes: [{ commit: { oid: this.headOf(one), statusCheckRollup: this.stateOf(one) } }] },
  });
  private autoOf = ({ auto, mergesItself }: Pull) => (auto || mergesItself ? { enabledAt: AT, enabledBy: person(auto?.by ?? 'noor'), mergeMethod: auto?.way ?? 'SQUASH' } : null);
  private yoursIn = ({ reviews }: Pull) => {
    const mine = reviews.findLast(({ author }) => author === this.me);
    return mine ? { state: stateOf(mine), submittedAt: mine.at ?? new Date().toISOString(), url: mine.url, body: mine.body, commit: { oid: mine.commit } } : null;
  };
  private stateOf = (one: Pull) => {
    const runs = (one.runs ?? []).filter(({ of }) => !of || of === this.headOf(one));
    const state = one.checks ?? (runs.some(({ conclusion }) => conclusion !== 'SUCCESS') ? 'FAILURE' : runs.length ? 'SUCCESS' : null);
    const count = one.checks ? Number(one.checks !== 'SKIPPED') : runs.filter(({ conclusion }) => conclusion === 'SUCCESS').length;
    const failed = one.checks ? 0 : runs.length - count;
    return state && { state: state === 'SKIPPED' ? 'SUCCESS' : state, contexts: { statusContextCount: 0, statusContextCountsByState: [], checkRunCountsByState: [{ state: count ? 'SUCCESS' : 'SKIPPED', count: count || 1 }, ...(failed ? [{ state: 'FAILURE', count: failed }] : [])] } };
  };
  private allRuns = (at: string) => [...(this.repos.get(at)?.runs ?? []), ...(this.repos.get(at)?.pulls ?? []).flatMap(({ runs = [] }) => runs)];
  private rollup = (at: string, runs: Check[]) => ({ statusCheckRollup: runs.length ? { contexts: { nodes: runs.map((one) => {
    const job = this.allRuns(at).indexOf(one) + 1;
    return one.isOther
      ? { __typename: 'StatusContext', context: one.name, state: one.conclusion, targetUrl: 'https://ci.example.com/builds/1', description: 'It broke', createdAt: one.at ?? AT }
      : { __typename: 'CheckRun', name: one.name, status: 'COMPLETED', conclusion: one.conclusion, detailsUrl: `${URL_OF}/${at}/actions/runs/1/job/${job}`, url: `${URL_OF}/${at}/runs/${job}`, completedAt: one.at ?? AT, databaseId: job, title: null, summary: null, text: null, checkSuite: { app: { slug: 'github-actions' } } };
  }) } } : null });

  readonly resolved: string[] = [];
  private headOf = ({ from, head, headOid, mergedHead }: Pull) => mergedHead ?? branchIn(this.repos.get(from)!.git, head) ?? headOid;
  /** Another one as soon as anything is different. */
  private changedAt = (one: Pull) => (this.moment ?? new Date(Date.parse(AT) - parseInt(createHash('sha256').update(JSON.stringify([one, this.headOf(one)])).digest('hex').slice(0, 9), 16))).toISOString();

  /** As GitHub gives the first and the last 60 of a thread. */
  private within = (all: object[]) => ({ start: { nodes: all.slice(0, 1) }, comments: { totalCount: all.length, nodes: all.slice(-60) } });

  private whole(at: string, one: Pull) {
    const page = (nodes: object[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
    const remark = (kind: string) => ({ id, author, body, editor, at: when }: Remark) => ({ id, databaseId: Number(id.replace(/\D/g, '')), body, url: `${urlOf(at, one)}#${kind}${id.replace(/\D/g, '')}`, createdAt: when ?? AT, lastEditedAt: editor ? AT : null, viewerDidAuthor: author === this.me, author: person(author), editor: editor ? person(editor) : null });
    return {
      number: one.number, url: urlOf(at, one), title: one.title, state: one.state, updatedAt: this.changedAt(one), headRefName: one.head, headRefOid: this.headOf(one), baseRefName: one.base, viewerDidAuthor: one.author === this.me, autoMergeRequest: this.autoOf(one), isInMergeQueue: false, headRepository: { nameWithOwner: one.from },
      reviewRequests: { nodes: (one.asked ?? []).map((login) => ({ requestedReviewer: { login } })) },
      reviewThreads: page((one.threads ?? []).map((thread) => ({ id: thread.id, isResolved: thread.resolved, isOutdated: thread.outdated ?? false, viewerCanResolve: true, path: thread.path, line: thread.line, originalLine: thread.line, ...this.within(thread.comments.map((it) => ({ ...remark('discussion_r')(it), state: 'SUBMITTED', pullRequestReview: { state: thread.with ?? 'COMMENTED' } }))) }))),
      comments: page((one.comments ?? []).map(remark('issuecomment-'))),
      reviews: page((one.verdicts ?? []).map((it) => ({ ...remark('pullrequestreview-')(it), state: it.state ?? 'COMMENTED', submittedAt: AT }))),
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
    const made: Remark = { id: `c${++this.count}`, author: this.me, body: given.body, at: new Date().toISOString() };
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
    const [, at, number, kind] = /^(?:POST|PATCH|PUT) repos\/([^/]+\/[^/]+)\/pulls(?:\/(\d+))?(?:\/(reviews|merge))?$/.exec(name) ?? [];
    const repo = this.repos.get(at ?? '');
    if (!repo) return refused(404, { message: 'Not Found' });
    const pull = repo.pulls.find((one) => one.number === Number(number));
    if (name.startsWith('PATCH')) {
      pull!.body = given.body!;
      return done({ number: pull!.number, html_url: urlOf(at!, pull!) });
    }
    if (kind === 'merge') {
      const { sha, merge_method: way } = given as unknown as { sha: string; merge_method: string };
      if (pull!.state !== 'OPEN' || !['CLEAN', 'UNSTABLE'].includes(pull!.mergeState ?? 'CLEAN')) return refused(405, { message: 'Pull Request is not mergeable' });
      if (sha !== this.headOf(pull!)) return refused(409, { message: 'Head branch was modified. Review and try the merge again.' });
      Object.assign(pull!, { state: 'MERGED', mergedBy: this.me, merged: { oid: 'e'.repeat(40), way }, mergedHead: sha });
      return done({ sha: 'e'.repeat(40), merged: true, message: 'Pull Request successfully merged' });
    }
    if (kind) {
      const { event, body, commit_id: commit, comments = [] } = given as unknown as { event: string; body: string; commit_id: string; comments?: Pull['reviews'][number]['comments'] };
      const url = `${urlOf(at!, pull!)}#pullrequestreview-${++this.count}`;
      pull!.reviews.push({ url, body, author: this.me, event, commit, comments });
      if (pull!.asked) pull!.asked = pull!.asked.filter((name) => name !== this.me); // Whoever reviewed is not asked any more.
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
