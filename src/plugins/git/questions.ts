import { ProblemError, visible, type Source } from '../../protocol/index.ts';
import type { Issue, PullRequest, Said } from './contract.ts';
import { named, type Address, type GitHub } from './github.ts';

// What Puffin asks of GitHub, and what it makes of the answers. Nothing in here changes something there.

/** On the screen, the ones that changed last. */
const MOST = 50;
/** In characters, for an agent. */
const LONGEST_TEXT = 20_000;
const LONGEST_ALL = 80_000;

interface Person {
  login: string;
  __typename: string;
}
interface Comment {
  id: string;
  author: Person | null;
  createdAt: string;
  body: string;
}

const PERSON = 'author { login __typename }';
const COMMENT = `id createdAt body ${PERSON}`;
const PULL = `number url title isDraft state updatedAt headRefName baseRefName viewerDidAuthor reviewDecision ${PERSON}
  reviewRequests { totalCount } reviewThreads(first: 100) { nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

export const QUESTIONS = {
  account: 'query Account($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { nameWithOwner } }',
  issues: `query Issues($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    issues(first: ${MOST}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...One } } } } ${issue()}`,
  search: `query Search($text: String!) { search(first: ${MOST}, type: ISSUE, query: $text) { nodes { ...One } } } ${issue()}`,
  pulls: `query Pulls($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    pullRequests(first: ${MOST}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PULL} } } } }`,
  read: `query Read($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { nameWithOwner issueOrPullRequest(number: $number) { __typename
    ... on Issue { number url title body ${PERSON} comments(last: 100) { nodes { ${COMMENT} } } }
    ... on PullRequest { number url title body state headRefOid baseRefName ${PERSON} comments(last: 100) { nodes { ${COMMENT} } }
      reviews(last: 50) { nodes { id submittedAt body ${PERSON} } }
      reviewThreads(last: 100) { nodes { isResolved path line originalLine comments(first: 50) { nodes { ${COMMENT} } } } } } } } }`,
};

function issue() {
  return `fragment One on Issue { number url title updatedAt ${PERSON} labels(first: 20) { nodes { name } } comments { totalCount } repository { nameWithOwner } }`;
}

const person = (one: Person | null) => ({ login: one?.login ?? 'ghost', isBot: one?.__typename === 'Bot' });
const title = (text: string) => visible(text.replace(/\s+/g, ' ').trim());
const body = (text: string) => visible(text.replace(/\r\n?/g, '\n').trim());

export const noRepository = (at: Address) => new ProblemError('not-found', `GitHub has no repository ${named(at)}, or does not show it to your account.`, 'Look at the address with `git remote -v`, and with `gh auth status` which account is signed in.');

export async function askAccount(github: GitHub, at: Address): Promise<{ repository: string; login: string }> {
  const { viewer, repository } = await github.ask<{ viewer: { login: string }; repository: { nameWithOwner: string } | null }>(at, QUESTIONS.account, { owner: at.owner, name: at.name });
  if (!repository) throw noRepository(at);
  return { repository: repository.nameWithOwner, login: viewer.login };
}

interface IssueNode {
  number: number;
  url: string;
  title: string;
  updatedAt: string;
  author: Person | null;
  labels: { nodes: { name: string }[] } | null;
  comments: { totalCount: number };
  repository: { nameWithOwner: string };
}

export async function askIssues(github: GitHub, at: Address, text: string): Promise<Issue[]> {
  const words = text.trim();
  const { owner, name } = at;
  let nodes: (IssueNode | null)[];
  if (words) {
    // Quotes would end the words early. What else a search can say stays within this repository.
    const { search } = await github.ask<{ search: { nodes: (IssueNode | null)[] } }>(at, QUESTIONS.search, { text: `repo:${named(at)} is:issue is:open in:title,body ${JSON.stringify(words.replace(/["\\]/g, ' '))}` });
    nodes = search.nodes;
  } else {
    const { repository } = await github.ask<{ repository: { issues: { nodes: (IssueNode | null)[] } } | null }>(at, QUESTIONS.issues, { owner, name });
    if (!repository) throw noRepository(at);
    nodes = repository.issues.nodes;
  }
  return nodes.flatMap((one) => (one?.number ? [{
    source: { kind: 'issue' as const, url: one.url, repository: one.repository.nameWithOwner, number: one.number, title: title(one.title) },
    author: person(one.author), updatedAt: Date.parse(one.updatedAt), labels: (one.labels?.nodes ?? []).map((label) => title(label.name)), comments: one.comments.totalCount,
  }] : []));
}

interface PullNode {
  number: number;
  url: string;
  title: string;
  isDraft: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  updatedAt: string;
  headRefName: string;
  baseRefName: string;
  viewerDidAuthor: boolean;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  author: Person | null;
  reviewRequests: { totalCount: number } | null;
  reviewThreads: { nodes: ({ isResolved: boolean } | null)[] };
  commits: { nodes: ({ commit: { statusCheckRollup: { state: string } | null } } | null)[] };
}

const CHECKS: Record<string, PullRequest['checks']> = { SUCCESS: 'passed', PENDING: 'running', EXPECTED: 'running', FAILURE: 'failed', ERROR: 'failed' };

export async function askPulls(github: GitHub, at: Address, repositoryId: string): Promise<PullRequest[]> {
  const { repository } = await github.ask<{ repository: { nameWithOwner: string; pullRequests: { nodes: (PullNode | null)[] } } | null }>(at, QUESTIONS.pulls, { owner: at.owner, name: at.name });
  if (!repository) throw noRepository(at);
  return repository.pullRequests.nodes.flatMap((one) => (one ? [{
    source: { kind: 'pull-request' as const, url: one.url, repository: repository.nameWithOwner, number: one.number, title: title(one.title) },
    repositoryId, author: person(one.author), isMine: one.viewerDidAuthor, isDraft: one.isDraft, state: one.state.toLowerCase() as PullRequest['state'],
    branch: one.headRefName, base: one.baseRefName, updatedAt: Date.parse(one.updatedAt),
    review: one.reviewDecision === 'APPROVED' ? 'approved' as const : one.reviewDecision === 'CHANGES_REQUESTED' ? 'changes-asked' as const : one.reviewRequests?.totalCount ? 'asked' as const : 'none' as const,
    checks: CHECKS[one.commits.nodes[0]?.commit.statusCheckRollup?.state ?? ''] ?? 'none',
    openComments: one.reviewThreads.nodes.filter((thread) => thread && !thread.isResolved).length,
    cannotWatch: one.viewerDidAuthor ? null : 'Only your own pull requests can be watched.',
  }] : []));
}

interface ReadNode {
  __typename: 'Issue' | 'PullRequest';
  number: number;
  url: string;
  title: string;
  body: string;
  author: Person | null;
  comments: { nodes: (Comment | null)[] };
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  headRefOid?: string;
  baseRefName?: string;
  reviews?: { nodes: ({ id: string; submittedAt: string | null; body: string; author: Person | null } | null)[] };
  reviewThreads?: { nodes: ({ isResolved: boolean; path: string; line: number | null; originalLine: number | null; comments: { nodes: (Comment | null)[] } } | null)[] };
}

export interface Read {
  source: Source;
  author: Said['author'];
  text: string;
  /** Oldest first. Of the comments beside the code and those below it, at most the newest hundred. */
  said: Said[];
  /** For a pull request. */
  pull: { state: 'OPEN' | 'MERGED' | 'CLOSED'; head: string; base: string } | null;
}

export async function askOne(github: GitHub, at: Address, number: number): Promise<Read> {
  const { repository } = await github.ask<{ repository: { nameWithOwner: string; issueOrPullRequest: ReadNode | null } | null }>(at, QUESTIONS.read, { owner: at.owner, name: at.name, number });
  if (!repository) throw noRepository(at);
  const one = repository.issueOrPullRequest;
  if (!one) throw new ProblemError('not-found', `${repository.nameWithOwner} has no issue or pull request ${number}.`);
  const plain = { path: null, line: null, isSolved: false };
  const said: Said[] = [
    ...one.comments.nodes.flatMap((it) => (it ? [{ id: it.id, author: person(it.author), at: Date.parse(it.createdAt), text: body(it.body), ...plain }] : [])),
    // One that is not sent yet is only for who writes it.
    ...(one.reviews?.nodes ?? []).flatMap((it) => (it?.submittedAt && it.body.trim() ? [{ id: it.id, author: person(it.author), at: Date.parse(it.submittedAt), text: body(it.body), ...plain }] : [])),
    ...(one.reviewThreads?.nodes ?? []).flatMap((thread) => (thread?.comments.nodes ?? []).flatMap((it) => (it ? [{ id: it.id, author: person(it.author), at: Date.parse(it.createdAt), text: body(it.body), path: thread!.path, line: thread!.line ?? thread!.originalLine, isSolved: thread!.isResolved }] : []))),
  ];
  return {
    source: { kind: one.__typename === 'Issue' ? 'issue' : 'pull-request', url: one.url, repository: repository.nameWithOwner, number: one.number, title: title(one.title) },
    author: person(one.author), text: body(one.body), said: said.sort((a, b) => a.at - b.at),
    pull: one.__typename === 'PullRequest' ? { state: one.state!, head: one.headRefOid!, base: one.baseRefName! } : null,
  };
}

/** For an agent. When it is too much, the newest comments stay, because those say how things are now. */
export function asText({ source, author, text, said }: Read): string {
  const cut = (long: string) => (long.length > LONGEST_TEXT ? `${long.slice(0, LONGEST_TEXT)}\n(The rest is left out.)` : long);
  const first = `${source.title}\n\n${author.login} wrote:\n${cut(text) || '(no text)'}`;
  const rest: string[] = [];
  let left = LONGEST_ALL - first.length;
  for (const one of said.toReversed()) {
    const where = one.path ? ` about ${one.path}${one.line ? `:${one.line}` : ''}${one.isSolved ? ', solved' : ''}` : '';
    const part = `${one.author.login}${one.author.isBot ? ' (a bot)' : ''} wrote${where}:\n${cut(one.text)}`;
    if ((left -= part.length) < 0) {
      rest.unshift(`(${said.length - rest.length} older comments are left out.)`);
      break;
    }
    rest.unshift(part);
  }
  return [first, ...rest].join('\n\n---\n\n');
}

/** Such as `#12`, `12`, `garden/greenhouse#12`, or the address in a browser. */
export function readLink(link: string, known: Address | null): { at: Address; number: number } {
  const text = link.trim();
  const url = /^https?:\/\/([^/\s]+)\/([\w.-]+)\/([\w.-]+)\/(?:issues|pull)\/(\d{1,9})(?:[/?#]\S*)?$/i.exec(text);
  if (url) return { at: { host: url[1]!.toLowerCase().replace(/^www\./, ''), owner: url[2]!, name: url[3]! }, number: Number(url[4]) };
  const short = /^(?:([\w.-]+)\/([\w.-]+))?#?(\d{1,9})$/.exec(text);
  if (!short || (!short[1] && !known)) throw new ProblemError('invalid', `“${visible(text.slice(0, 100))}” is not a link to an issue or a pull request.`, 'Paste the address from your browser, or give its number.');
  return { at: short[1] ? { host: known?.host ?? 'github.com', owner: short[1], name: short[2]! } : known!, number: Number(short[3]) };
}
