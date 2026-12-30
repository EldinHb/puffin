import { createHash } from 'node:crypto';
import { ProblemError, visible } from '../../protocol/index.ts';
import type { Said } from './contract.ts';
import { named, type Address, type GitHub } from './github.ts';
import { noRepository } from './questions.ts';
import { asksNothing } from './thanks.ts';

// What watching asks of GitHub, and what it makes of the answers. Nothing in here changes something there.

const MOST_PAGES = 20;
/** In characters, of one comment. */
const LONGEST = 10_000;

const PERSON = '{ login __typename }';
const COMMENT = `id body url createdAt lastEditedAt viewerDidAuthor author ${PERSON} editor ${PERSON}`;
const PAGE = 'pageInfo { hasNextPage endCursor }';

export const WATCH_QUESTIONS = {
  full: `query Full($owner: String!, $name: String!, $number: Int!, $threads: String, $comments: String, $reviews: String) { viewer { login } repository(owner: $owner, name: $name) { nameWithOwner
    pullRequest(number: $number) { number url title state updatedAt headRefName headRefOid baseRefName viewerDidAuthor autoMergeRequest { enabledAt } isInMergeQueue headRepository { nameWithOwner }
      reviewRequests(first: 100) { nodes { requestedReviewer { ... on User { login } } } }
      reviewThreads(first: 50, after: $threads) { ${PAGE} nodes { id isResolved isOutdated viewerCanResolve path line originalLine start: comments(first: 1) { nodes { ${COMMENT} databaseId state pullRequestReview { state } } } comments(last: 60) { totalCount nodes { ${COMMENT} databaseId state } } } }
      comments(first: 100, after: $comments) { ${PAGE} nodes { ${COMMENT} } }
      reviews(first: 100, after: $reviews) { ${PAGE} nodes { ${COMMENT} state submittedAt } } } } }`,
  mayWrite: `query MayWrite($owner: String!, $name: String!, $login: String!) { repository(owner: $owner, name: $name) { nameWithOwner
    collaborators(query: $login, first: 20) { edges { permission node { login } } } } }`,
  resolve: 'mutation Resolve($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } } }',
  reopen: 'mutation Reopen($thread: ID!) { unresolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } } }',
};

/** One question for all. */
const shortFor = (count: number) => {
  const each = Array.from({ length: count }, (_, index) => index);
  return `query Short(${each.map((n) => `$owner${n}: String!, $name${n}: String!, $number${n}: Int!`).join(', ')}) { ${each.map((n) => `p${n}: repository(owner: $owner${n}, name: $name${n}) { pullRequest(number: $number${n}) { updatedAt state headRefOid baseRefName } }`).join(' ')} }`;
};

interface Person {
  login: string;
  __typename: string;
}
interface CommentNode {
  id: string;
  body: string;
  url: string;
  createdAt: string;
  lastEditedAt: string | null;
  viewerDidAuthor: boolean;
  author: Person | null;
  editor: Person | null;
}
interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: (T | null)[];
}
interface OnCodeNode extends CommentNode {
  databaseId: number | null;
  state: string;
}
interface ThreadNode {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  viewerCanResolve: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  /** Its first comment, also when it has more than are asked for. */
  start: { nodes: ((OnCodeNode & { pullRequestReview: { state: string } | null }) | null)[] };
  comments: { totalCount: number; nodes: (OnCodeNode | null)[] };
}
interface PullNode {
  number: number;
  url: string;
  title: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  updatedAt: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  viewerDidAuthor: boolean;
  autoMergeRequest: object | null;
  isInMergeQueue: boolean;
  headRepository: { nameWithOwner: string } | null;
  reviewRequests: { nodes: ({ requestedReviewer: { login?: string } | null } | null)[] } | null;
  reviewThreads: Page<ThreadNode>;
  comments: Page<CommentNode>;
  reviews: Page<CommentNode & { state: string; submittedAt: string | null }>;
}

export interface Written {
  id: string;
  /** Of its text. After an edit it is another one. */
  hash: string;
  author: Said['author'];
  /** Whoever changed it last, when somebody did. */
  editor: Said['author'] | null;
  isMine: boolean;
  at: number;
  text: string;
  /** As it is there. Holds the marks that nobody sees. */
  raw: string;
  url: string;
}
/** What one answer is for. */
export interface Talk {
  kind: 'thread' | 'comment' | 'review';
  /** Of the thread, or else of the comment or review itself. */
  id: string;
  path: string | null;
  line: number | null;
  isResolved: boolean;
  canResolve: boolean;
  /** It can still ask for something: a thread on code as it is now that did not come with an approval, or a request for changes that its author did not take back. */
  isAsking: boolean;
  /** Said with an approval, and only thanks or praise. It starts nothing. One that was taken back since, such as by a new commit, still asks for nothing. */
  isThanks: boolean;
  /** Oldest first. The first one began it. */
  said: Written[];
  /** How many came after the first one that are not here. */
  more: number;
  /** For an answer in the thread. */
  replyTo: number | null;
}
export interface Pull {
  repository: string;
  number: number;
  url: string;
  title: string;
  state: PullNode['state'];
  updatedAt: string;
  branch: string;
  head: string;
  base: string;
  isMine: boolean;
  /** GitHub merges it by itself, so a commit that Puffin pushes can go in without a look of anybody. */
  mergesItself: boolean;
  /** Null when that repository is gone. */
  from: string | null;
  /** Whom GitHub has to ask for a review at this moment. */
  asked: string[];
  talks: Talk[];
  /** With which account this was asked. */
  login: string;
}
export type Short = Pick<PullNode, 'updatedAt' | 'state' | 'headRefOid'> & Partial<Pick<PullNode, 'baseRefName'>>;

/** A bot can have the name of a person. */
export const nameOf = ({ login, isBot }: Said['author']) => (isBot && !login.endsWith('[bot]') ? `${login}[bot]` : login);

const person = (one: Person | null): Said['author'] => ({ login: one?.login ?? 'ghost', isBot: one !== null && one.__typename !== 'User' });
/** Of a text on GitHub. After an edit it is another one. */
export const hashOfText = (body: string) => createHash('sha256').update(body).digest('hex').slice(0, 16);
export const readable = (body: string) => visible(body.replace(/\r\n?/g, '\n').trim()).slice(0, LONGEST);
const written = (one: CommentNode): Written => ({
  id: one.id, hash: hashOfText(one.body), author: person(one.author), editor: one.lastEditedAt ? person(one.editor) : null,
  isMine: one.viewerDidAuthor, at: Date.parse(one.createdAt), raw: one.body, url: one.url,
  text: readable(one.body),
});

export async function askFull(github: GitHub, at: Address, number: number): Promise<Pull> {
  const talks: Talk[] = [];
  const after: { threads: string | null; comments: string | null; reviews: string | null } = { threads: null, comments: null, reviews: null };
  for (let page = 1; ; page++) {
    const { viewer, repository } = await github.ask<{ viewer: { login: string }; repository: { nameWithOwner: string; pullRequest: PullNode | null } | null }>(at, WATCH_QUESTIONS.full, { owner: at.owner, name: at.name, number, ...after }, true);
    if (!repository) throw noRepository(at);
    const one = repository.pullRequest;
    if (!one) throw new ProblemError('not-found', `${named(at)} has no pull request ${number}.`);
    const plain = { path: null, line: null, isResolved: false, canResolve: false, isAsking: false, isThanks: false, more: 0, replyTo: null };
    for (const thread of one.reviewThreads.nodes) {
      // What the user did not send yet is not said yet.
      const all = [...new Map([...(thread?.start.nodes ?? []), ...(thread?.comments.nodes ?? [])].flatMap((it) => (it ? [[it.id, it]] : []))).values()];
      const said = all.filter(({ state }) => state !== 'PENDING');
      if (thread && said.length) talks.push({ kind: 'thread', id: thread.id, path: thread.path, line: thread.line ?? thread.originalLine, isResolved: thread.isResolved, canResolve: thread.viewerCanResolve, isAsking: !thread.isResolved && !thread.isOutdated && thread.start.nodes[0]?.pullRequestReview?.state !== 'APPROVED', isThanks: false, said: said.map(written), more: Math.max(0, thread.comments.totalCount - all.length), replyTo: said[0]!.databaseId });
    }
    for (const it of one.comments.nodes) if (it) talks.push({ kind: 'comment', id: it.id, ...plain, said: [written(it)] });
    for (const it of one.reviews.nodes) if (it?.submittedAt) {
      // The last yes or no of somebody is what counts of them.
      if (['APPROVED', 'CHANGES_REQUESTED'].includes(it.state)) for (const talk of talks) if (talk.kind === 'review' && talk.said[0]!.author.login === person(it.author).login) talk.isAsking = false;
      const words = written(it);
      if (it.body.trim()) talks.push({ kind: 'review', id: it.id, ...plain, isAsking: it.state === 'CHANGES_REQUESTED', isThanks: ['APPROVED', 'DISMISSED'].includes(it.state) && asksNothing(words.text, viewer.login), said: [words] });
    }
    const lists = { threads: one.reviewThreads, comments: one.comments, reviews: one.reviews };
    for (const name of ['threads', 'comments', 'reviews'] as const) after[name] = lists[name].pageInfo.endCursor ?? after[name];
    if (!Object.values(lists).some(({ pageInfo }) => pageInfo.hasNextPage)) {
      return {
        repository: repository.nameWithOwner, number: one.number, url: one.url, title: visible(one.title.replace(/\s+/g, ' ').trim()), state: one.state, updatedAt: one.updatedAt, branch: one.headRefName, head: one.headRefOid,
        base: one.baseRefName, isMine: one.viewerDidAuthor, mergesItself: one.autoMergeRequest !== null || one.isInMergeQueue, from: one.headRepository?.nameWithOwner ?? null, asked: (one.reviewRequests?.nodes ?? []).flatMap((it) => it?.requestedReviewer?.login ?? []), talks, login: viewer.login,
      };
    }
    if (page === MOST_PAGES) throw new ProblemError('invalid', 'This pull request has more comments than Puffin reads.', 'Look at it on the website.');
  }
}

/** All must be on the same computer. Null for one that GitHub does not show any more. */
export async function askShort(github: GitHub, all: { at: Address; number: number }[]): Promise<(Short | null)[]> {
  const given = Object.fromEntries<string | number>(all.flatMap(({ at, number }, n) => [[`owner${n}`, at.owner], [`name${n}`, at.name], [`number${n}`, number]] as const));
  const answer = await github.ask<Record<string, { pullRequest: Short | null } | null>>(all[0]!.at, shortFor(all.length), given);
  return all.map((_, n) => answer[`p${n}`]?.pullRequest ?? null);
}

/** Only who can write there hears it. For anyone else it is no. */
export async function askMayWrite(github: GitHub, at: Address, login: string): Promise<boolean> {
  const { repository } = await github.ask<{ repository: { collaborators: { edges: ({ permission: string; node: { login: string } } | null)[] | null } | null } | null }>(at, WATCH_QUESTIONS.mayWrite, { owner: at.owner, name: at.name, login });
  return (repository?.collaborators?.edges ?? []).some((one) => one?.node.login.toLowerCase() === login.toLowerCase() && ['WRITE', 'MAINTAIN', 'ADMIN'].includes(one.permission));
}
