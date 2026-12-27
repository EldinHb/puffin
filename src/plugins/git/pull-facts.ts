import { visible } from '../../protocol/index.ts';
import type { PullRequest } from './contract.ts';
import { named, type Address, type GitHub } from './github.ts';

// Everything that Puffin has to know of the open pull requests of a repository, in one question for all of
// them. What an approval and a merge will need is in it too, so that it is known from the start.

const MOST = 50;
/** In one question, so that GitHub has time for it. */
const AT_ONCE = 5;

const FACTS = `number url title isDraft state createdAt updatedAt headRefName headRefOid baseRefName additions deletions changedFiles viewerDidAuthor reviewDecision isInMergeQueue
  author { login __typename } headRepository { nameWithOwner } autoMergeRequest { enabledAt } assignees(first: 20) { nodes { login } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug } } } }
  viewerLatestReview { state submittedAt commit { oid } }
  latestOpinionatedReviews(first: 20) { nodes { state authorCanPushToRepository author { login __typename } commit { oid } } }
  reviewThreads(first: 100) { nodes { isResolved } } commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

const each = (count: number) => Array.from({ length: count }, (_, n) => n);
export const FACTS_QUESTIONS = {
  open: (count: number) => `query Open($asks: String!, ${each(count).map((n) => `$owner${n}: String!, $name${n}: String!`).join(', ')}) { viewer { login }
    search(first: 100, type: ISSUE, query: $asks) { nodes { ... on PullRequest { url } } }
    ${each(count).map((n) => `r${n}: repository(owner: $owner${n}, name: $name${n}) { nameWithOwner pullRequests(first: ${MOST}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${FACTS} } } }`).join('\n')} }`,
};

interface Person {
  login: string;
  __typename: string;
}
interface Node {
  number: number;
  url: string;
  title: string;
  isDraft: boolean;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  viewerDidAuthor: boolean;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  isInMergeQueue: boolean;
  author: Person | null;
  headRepository: { nameWithOwner: string } | null;
  autoMergeRequest: { enabledAt: string | null } | null;
  assignees: { nodes: ({ login: string } | null)[] };
  reviewRequests: { nodes: ({ requestedReviewer: { __typename: string; login?: string; slug?: string } | null } | null)[] } | null;
  viewerLatestReview: { state: string; submittedAt: string | null; commit: { oid: string } | null } | null;
  latestOpinionatedReviews: { nodes: ({ state: string; authorCanPushToRepository: boolean; author: Person | null; commit: { oid: string } | null } | null)[] } | null;
  reviewThreads: { nodes: ({ isResolved: boolean } | null)[] };
  commits: { nodes: ({ commit: { statusCheckRollup: { state: string } | null } } | null)[] };
}

/** One open pull request, as GitHub said it last. */
export interface Facts {
  repository: string;
  number: number;
  url: string;
  title: string;
  author: PullRequest['author'];
  isMine: boolean;
  isDraft: boolean;
  createdAt: number;
  updatedAt: number;
  branch: string;
  base: string;
  head: string;
  /** Null when the repository with its branch is gone. */
  from: string | null;
  lines: { added: number; removed: number };
  files: number;
  review: PullRequest['review'];
  checks: PullRequest['checks'];
  openThreads: number;
  /** Whom GitHub waits for. A team by its short name. */
  asked: string[];
  asksYou: boolean;
  /** Of the user themselves, the last one. */
  yours: { is: 'approved' | 'changes-asked' | 'comment'; commit: string | null; at: number } | null;
  /** Who said yes or no last, each to one commit. */
  verdicts: { login: string; isBot: boolean; isYes: boolean; canWrite: boolean; commit: string | null }[];
  /** GitHub merges it by itself once it is approved. */
  mergesItself: boolean;
}

export interface Found {
  login: string;
  /** For each that was asked, or null when GitHub does not show the repository. */
  repositories: ({ repository: string; pulls: Facts[] } | null)[];
}

const CHECKS: Record<string, PullRequest['checks']> = { SUCCESS: 'passed', PENDING: 'running', EXPECTED: 'running', FAILURE: 'failed', ERROR: 'failed' };
const YOURS: Record<string, 'approved' | 'changes-asked'> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-asked' };
const person = (one: Person | null) => ({ login: one?.login ?? 'ghost', isBot: one?.__typename === 'Bot' });

/** All must be on the same computer. */
export async function askOpen(github: GitHub, places: Address[]): Promise<Found> {
  const parts = each(Math.ceil(places.length / AT_ONCE)).map((n) => places.slice(n * AT_ONCE, (n + 1) * AT_ONCE));
  const found: Found = { login: '', repositories: [] };
  for (const part of parts) {
    const given = Object.fromEntries(part.flatMap(({ owner, name }, n) => [[`owner${n}`, owner], [`name${n}`, name]]));
    // Of a team that is asked only this says whether the user is in it.
    const answer = await github.ask<Record<string, unknown> & { viewer: { login: string }; search: { nodes: ({ url?: string } | null)[] } | null }>(places[0]!, FACTS_QUESTIONS.open(part.length), { asks: `is:pr is:open review-requested:@me ${part.map((at) => `repo:${named(at)}`).join(' ')}`, ...given });
    const asks = new Set((answer.search?.nodes ?? []).flatMap((one) => one?.url ?? []));
    found.login = answer.viewer.login;
    for (const n of part.keys()) {
      const one = answer[`r${n}`] as { nameWithOwner: string; pullRequests: { nodes: (Node | null)[] } } | null;
      found.repositories.push(one && { repository: one.nameWithOwner, pulls: one.pullRequests.nodes.flatMap((node) => (node ? [factsOf(node, one.nameWithOwner, found.login, asks)] : [])) });
    }
  }
  return found;
}

function factsOf(one: Node, repository: string, login: string, asks: Set<string>): Facts {
  const isMe = (name: string | undefined) => name?.toLowerCase() === login.toLowerCase();
  const asked = (one.reviewRequests?.nodes ?? []).flatMap((it) => it?.requestedReviewer ?? []);
  const { viewerLatestReview: yours } = one;
  return {
    repository, number: one.number, url: one.url, title: visible(one.title.replace(/\s+/g, ' ').trim()), author: person(one.author), isMine: one.viewerDidAuthor, isDraft: one.isDraft, createdAt: Date.parse(one.createdAt), updatedAt: Date.parse(one.updatedAt),
    branch: one.headRefName, base: one.baseRefName, head: one.headRefOid, from: one.headRepository?.nameWithOwner ?? null, lines: { added: one.additions, removed: one.deletions }, files: one.changedFiles,
    review: one.reviewDecision === 'APPROVED' ? 'approved' : one.reviewDecision === 'CHANGES_REQUESTED' ? 'changes-asked' : asked.length ? 'asked' : 'none',
    checks: CHECKS[one.commits.nodes[0]?.commit.statusCheckRollup?.state ?? ''] ?? 'none',
    openThreads: one.reviewThreads.nodes.filter((thread) => thread && !thread.isResolved).length,
    asked: asked.flatMap(({ login: name, slug }) => name ?? slug ?? []),
    asksYou: !one.viewerDidAuthor && (asks.has(one.url) || asked.some(({ login: name }) => isMe(name)) || one.assignees.nodes.some((it) => isMe(it?.login))),
    yours: yours?.submittedAt ? { is: YOURS[yours.state] ?? 'comment', commit: yours.commit?.oid ?? null, at: Date.parse(yours.submittedAt) } : null,
    verdicts: (one.latestOpinionatedReviews?.nodes ?? []).flatMap((it) => (it ? [{ ...person(it.author), isYes: it.state === 'APPROVED', canWrite: it.authorCanPushToRepository, commit: it.commit?.oid ?? null }] : [])),
    mergesItself: one.autoMergeRequest !== null || one.isInMergeQueue,
  };
}
