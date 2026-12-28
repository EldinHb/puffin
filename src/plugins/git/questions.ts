import { ProblemError, visible, type Source } from '../../protocol/index.ts';
import type { Findable, Issue, PullRequest, Said, Thread } from './contract.ts';
import { named, type Address, type GitHub } from './github.ts';

// What Puffin asks of GitHub, and what it makes of the answers. Nothing in here changes something there.

/** On the screen, the ones that changed last. */
const MOST = 50;
/** Of the replies in one thread, the newest. */
const MOST_REPLIES = 50;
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
  viewerDidAuthor: boolean;
  body: string;
}
interface CodeComment extends Comment {
  state: string;
}

const PERSON = 'author { login __typename }';
const COMMENT = `id createdAt viewerDidAuthor body ${PERSON}`;
const PULL = `number url title isDraft state updatedAt headRefName baseRefName viewerDidAuthor reviewDecision ${PERSON}
  reviewRequests { totalCount } reviewThreads(first: 100) { nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const MOST_FOUND = 30;
const FOUND = `number url title state updatedAt viewerDidAuthor ${PERSON} repository { nameWithOwner }`;

export const QUESTIONS = {
  account: 'query Account($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) { nameWithOwner } }',
  issues: `query Issues($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    issues(first: ${MOST}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...One } } } } ${issue()}`,
  search: `query Search($text: String!) { search(first: ${MOST}, type: ISSUE, query: $text) { nodes { ...One } } } ${issue()}`,
  find: `query Find($text: String!) { search(first: ${MOST_FOUND}, type: ISSUE, query: $text) { nodes { __typename ... on Issue { ${FOUND} } ... on PullRequest { ${FOUND} } } } }`,
  one: `query One($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename ... on Issue { ${FOUND} } ... on PullRequest { ${FOUND} } } } }`,
  pulls: `query Pulls($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    pullRequests(first: ${MOST}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PULL} } } } }`,
  read: `query Read($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { nameWithOwner defaultBranchRef { name } issueOrPullRequest(number: $number) { __typename
    ... on Issue { number url title body createdAt viewerDidAuthor ${PERSON} comments(last: 100) { totalCount nodes { ${COMMENT} } } }
    ... on PullRequest { number url title body createdAt viewerDidAuthor state headRefOid baseRefName ${PERSON} comments(last: 100) { totalCount nodes { ${COMMENT} } }
      reviews(last: 50) { totalCount nodes { ${COMMENT} submittedAt } }
      reviewThreads(last: 100) { totalCount nodes { id isResolved viewerCanReply viewerCanResolve viewerCanUnresolve path line originalLine
        start: comments(first: 1) { nodes { ${COMMENT} state } } comments(last: ${MOST_REPLIES}) { totalCount nodes { ${COMMENT} state } } } } } } } }`,
};

function issue() {
  return `fragment One on Issue { number url title updatedAt viewerDidAuthor ${PERSON} labels(first: 20) { nodes { name } } comments { totalCount } repository { nameWithOwner } }`;
}

/** What Puffin puts in the texts of agents, and nobody sees. */
const OF_AGENT = /<!-- puffin:/;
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
  viewerDidAuthor: boolean;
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
    author: person(one.author), isMine: one.viewerDidAuthor, updatedAt: Date.parse(one.updatedAt), labels: (one.labels?.nodes ?? []).map((label) => title(label.name)), comments: one.comments.totalCount,
  }] : []));
}

type FoundNode = Pick<IssueNode, 'number' | 'url' | 'title' | 'updatedAt' | 'viewerDidAuthor' | 'author' | 'repository'> & { __typename: 'Issue' | 'PullRequest'; state: string };

const findable = ({ __typename, number, url, title: name, state, updatedAt, viewerDidAuthor, author, repository }: FoundNode): Findable => ({
  source: { kind: __typename === 'Issue' ? 'issue' : 'pull-request', url, repository: repository.nameWithOwner, number, title: title(name) },
  author: person(author), isMine: viewerDidAuthor, isOpen: state === 'OPEN', updatedAt: Date.parse(updatedAt),
});

/** Issues and pull requests of these together, which are on one computer. */
export async function findIn(github: GitHub, all: Address[], text: string): Promise<Findable[]> {
  // As with issues: quotes would end the words early, and what else they say stays within these repositories.
  const words = text.replace(/["\\]/g, ' ').trim();
  const { search } = await github.ask<{ search: { nodes: (Partial<FoundNode> | null)[] } }>(all[0]!, QUESTIONS.find, { text: [...all.map((at) => `repo:${named(at)}`), 'is:open', ...(words ? ['in:title,body', JSON.stringify(words)] : ['sort:updated-desc'])].join(' ') });
  return search.nodes.flatMap((one) => (one?.number ? [findable(one as FoundNode)] : []));
}

/** The one with this number, or null. */
export async function findOne(github: GitHub, at: Address, number: number): Promise<Findable | null> {
  const { repository } = await github.ask<{ repository: { issueOrPullRequest: FoundNode | null } | null }>(at, QUESTIONS.one, { owner: at.owner, name: at.name, number });
  return repository?.issueOrPullRequest ? findable(repository.issueOrPullRequest) : null;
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
  createdAt: string;
  viewerDidAuthor: boolean;
  author: Person | null;
  comments: { totalCount: number; nodes: (Comment | null)[] };
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  headRefOid?: string;
  baseRefName?: string;
  reviews?: { totalCount: number; nodes: ((Comment & { submittedAt: string | null }) | null)[] };
  reviewThreads?: { totalCount: number; nodes: ({ id: string; isResolved: boolean; viewerCanReply: boolean; viewerCanResolve: boolean; viewerCanUnresolve: boolean; path: string; line: number | null; originalLine: number | null; start: { nodes: (CodeComment | null)[] }; comments: { totalCount: number; nodes: (CodeComment | null)[] } } | null)[] };
}

export interface Read {
  source: Source;
  author: Said['author'];
  isMine: boolean;
  at: number;
  text: string;
  /** By when each began, oldest first. Of the comments, and of the threads on code, at most the newest hundred. */
  threads: Thread[];
  /** How many older ones GitHub has. A review counts too when it has no text. */
  notShown: { comments: number; reviews: number; threads: number };
  /** For a pull request. */
  pull: { state: 'OPEN' | 'MERGED' | 'CLOSED'; head: string; base: string; /** The default branch of the repository. */ trunk: string | null } | null;
}

export async function askOne(github: GitHub, at: Address, number: number): Promise<Read> {
  const { repository } = await github.ask<{ repository: { nameWithOwner: string; defaultBranchRef: { name: string } | null; issueOrPullRequest: ReadNode | null } | null }>(at, QUESTIONS.read, { owner: at.owner, name: at.name, number });
  if (!repository) throw noRepository(at);
  const one = repository.issueOrPullRequest;
  if (!one) throw new ProblemError('not-found', `${repository.nameWithOwner} has no issue or pull request ${number}.`);
  const wrote = (it: Comment, at = it.createdAt): Said => ({ id: it.id, author: person(it.author), isMine: it.viewerDidAuthor, at: Date.parse(at), text: body(it.body), isByAgent: it.viewerDidAuthor && OF_AGENT.test(it.body) });
  const alone = (it: Said): Thread => ({ id: it.id, path: null, line: null, isSolved: false, said: [it], more: 0 });
  const missing = (list: { totalCount: number; nodes: unknown[] } | undefined) => (list ? Math.max(0, list.totalCount - list.nodes.length) : 0);
  const threads: Thread[] = [
    ...one.comments.nodes.flatMap((it) => (it ? [alone(wrote(it))] : [])),
    // One that is not sent yet is only for who writes it.
    ...(one.reviews?.nodes ?? []).flatMap((it) => (it?.submittedAt && it.body.trim() ? [alone(wrote(it, it.submittedAt))] : [])),
    ...(one.reviewThreads?.nodes ?? []).flatMap((thread) => {
      if (!thread) return [];
      const all = new Map([...thread.start.nodes, ...thread.comments.nodes].flatMap((it) => (it ? [[it.id, it]] : [])));
      const said = [...all.values()].filter(({ state }) => state !== 'PENDING').map((it) => wrote(it));
      return said.length ? [{ id: thread.id, path: thread.path, line: thread.line ?? thread.originalLine, isSolved: thread.isResolved, said, more: Math.max(0, thread.comments.totalCount - all.size), can: { reply: thread.viewerCanReply, solve: thread.viewerCanResolve && !thread.isResolved, reopen: thread.viewerCanUnresolve && thread.isResolved } }] : [];
    }),
  ];
  return {
    source: { kind: one.__typename === 'Issue' ? 'issue' : 'pull-request', url: one.url, repository: repository.nameWithOwner, number: one.number, title: title(one.title) },
    author: person(one.author), isMine: one.viewerDidAuthor, at: Date.parse(one.createdAt), text: body(one.body), threads: threads.sort((a, b) => a.said[0]!.at - b.said[0]!.at),
    notShown: { comments: missing(one.comments), reviews: missing(one.reviews), threads: missing(one.reviewThreads) },
    pull: one.__typename === 'PullRequest' ? { state: one.state!, head: one.headRefOid!, base: one.baseRefName!, trunk: repository.defaultBranchRef?.name ?? null } : null,
  };
}

/** For an agent. When it is too much, the newest comments stay, because those say how things are now, each with the one that began its thread. */
export function asText({ source, author, text, threads, notShown }: Pick<Read, 'source' | 'author' | 'text' | 'threads' | 'notShown'>, room = LONGEST_ALL): { text: string; isCut: boolean } {
  let isCut = false;
  // With little room one long text may not take the place of all the others.
  const others = threads.reduce((sum, { said }) => sum + said.reduce((all, one) => all + one.text.length + 100, 0), 0);
  const longest = Math.min(LONGEST_TEXT, Math.max(Math.floor(room / 4), room - others));
  const cut = (long: string) => {
    if (long.length <= longest) return long;
    isCut = true;
    return `${long.slice(0, longest)}\n(The rest is left out.)`;
  };
  const first = `${source.title}\n\n${author.login} wrote:\n${cut(text) || '(no text)'}`;
  const parts = new Map(threads.flatMap(({ path, line, isSolved, said }) => said.map((one, index) => {
    const where = path ? ` about ${path}${line ? `:${line}` : ''}${isSolved ? ', solved' : ''}` : '';
    return [one, `${one.author.login}${one.author.isBot ? ' (a bot)' : ''} ${index ? 'replied' : `wrote${where}`}:\n${cut(one.text)}`] as const;
  })));
  const kept = new Set<Said>();
  let left = room - first.length;
  for (const { one, start } of threads.flatMap(({ said }) => said.map((one) => ({ one, start: said[0]! }))).sort((a, b) => b.one.at - a.one.at)) {
    const wanted = [...new Set([start, one])].filter((it) => !kept.has(it));
    if ((left -= wanted.reduce((sum, it) => sum + parts.get(it)!.length, 0)) < 0) break;
    for (const it of wanted) kept.add(it);
  }
  const older = notShown.comments + notShown.reviews + notShown.threads + threads.filter(({ said }) => !kept.has(said[0]!)).reduce((sum, { said, more }) => sum + said.length + more, 0);
  const talks = threads.filter(({ said }) => kept.has(said[0]!)).map(({ said: [start, ...replies], more }) => {
    const here = replies.filter((it) => kept.has(it));
    const without = more + replies.length - here.length;
    return [parts.get(start!), ...(without ? [`(${without === 1 ? 'One reply is' : `${without} replies are`} left out.)`] : []), ...here.map((it) => parts.get(it))].join('\n\n');
  });
  return { isCut: isCut || older > 0 || threads.some(({ said, more }) => more > 0 || said.some((one) => !kept.has(one))), text: [first, ...(older ? [`(${older === 1 ? 'One older comment is' : `${older} older comments are`} left out.)`] : []), ...talks].join('\n\n---\n\n') };
}

/** Those of one message. What the short ones do not need is for the long ones, which get as much as each other. */
export function allAsText(all: Pick<Read, 'source' | 'author' | 'text' | 'threads' | 'notShown'>[], room = LONGEST_ALL): { text: string; isCut: boolean }[] {
  const whole = all.map((one) => asText(one, room));
  const given = new Map<number, { text: string; isCut: boolean }>();
  let left = room;
  for (const [index, said] of [...whole.entries()].sort(([, a], [, b]) => a.text.length - b.text.length)) {
    const share = Math.floor(left / (all.length - given.size));
    const one = said.text.length > share ? asText(all[index]!, share) : said;
    given.set(index, one);
    left -= one.text.length;
  }
  return all.map((_, index) => given.get(index)!);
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
