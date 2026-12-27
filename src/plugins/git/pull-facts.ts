import { visible } from '../../protocol/index.ts';
import type { PullRequest } from './contract.ts';
import { named, type Address, type GitHub } from './github.ts';

// Everything that Puffin has to know of the open pull requests of a repository, in one question for all of
// them. What an approval and a merge will need is in it too, so that it is known from the start.

const MOST = 50;
/** Of the largest repositories the rest stays as it was, and says since when. */
const MOST_PAGES = 6;
/** In one question, so that GitHub has time for it. */
const AT_ONCE = 5;

const FACTS = `number url title isDraft state createdAt updatedAt headRefName headRefOid baseRefName additions deletions changedFiles viewerDidAuthor reviewDecision isInMergeQueue
  author { login __typename } headRepository { nameWithOwner } autoMergeRequest { enabledAt } assignees(first: 20) { nodes { login } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug } } } }
  viewerLatestReview { state submittedAt commit { oid } }
  latestOpinionatedReviews(first: 20) { nodes { state authorCanPushToRepository author { login __typename } commit { oid } } }
  reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } } commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 1) { statusContextCount statusContextCountsByState { state count } checkRunCountsByState { state count } } } } } }`;

const each = (count: number) => Array.from({ length: count }, (_, n) => n);
export const FACTS_QUESTIONS = {
  open: (count: number) => `query Open($asks: String!, ${each(count).map((n) => `$owner${n}: String!, $name${n}: String!, $after${n}: String`).join(', ')}) { viewer { login }
    search(first: 100, type: ISSUE, query: $asks) { nodes { ... on PullRequest { url } } }
    ${each(count).map((n) => `r${n}: repository(owner: $owner${n}, name: $name${n}) { nameWithOwner defaultBranchRef { name } pullRequests(first: ${MOST}, after: $after${n}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { pageInfo { hasNextPage endCursor } nodes { ${FACTS} } } }`).join('\n')} }`,
};

interface Person {
  login: string;
  __typename: string;
}
interface Count {
  state: string;
  count: number;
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
  reviewThreads: { pageInfo: { hasNextPage: boolean }; nodes: ({ isResolved: boolean } | null)[] };
  commits: { nodes: ({ commit: { statusCheckRollup: { state: string; contexts: { statusContextCount: number; statusContextCountsByState: Count[] | null; checkRunCountsByState: Count[] | null } } | null } } | null)[] };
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
  /** The default branch of the repository. */
  trunk: string | null;
  head: string;
  /** Null when the repository with its branch is gone. */
  from: string | null;
  lines: { added: number; removed: number };
  files: number;
  review: PullRequest['review'];
  checks: PullRequest['checks'];
  /** One of them did something. GitHub also says that all passed when each of them was skipped. */
  hasRun: boolean;
  /** While one has failed: how many there are of each state, so that a second one that fails is noticed. */
  failedChecks: string;
  openThreads: number;
  /** There are more than Puffin reads, so one of those can be open too. */
  hasMoreThreads: boolean;
  /** Whom GitHub waits for. A team by its short name. */
  asked: string[];
  asksYou: boolean;
  /** Of the user themselves, the last one. */
  yours: { is: 'approved' | 'changes-asked' | 'comment'; commit: string | null; at: number } | null;
  /** Who said yes or no last, each to one commit. */
  verdicts: { login: string; isBot: boolean; isYes: boolean; canWrite: boolean; commit: string | null }[];
  /** GitHub merges it by itself once it is approved. */
  mergesItself: boolean;
  /** Not in the newest answer, so this is how it was then. */
  asOf?: number;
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
  const found: Found = { login: '', repositories: [] };
  let left = places.map((at, index): { at: Address; index: number; after: string | null } => ({ at, index, after: null }));
  for (let page = 0; left.length && page < MOST_PAGES; page++) {
    const next: typeof left = [];
    for (const part of each(Math.ceil(left.length / AT_ONCE)).map((n) => left.slice(n * AT_ONCE, (n + 1) * AT_ONCE))) {
      const given = Object.fromEntries(part.flatMap(({ at, after }, n) => [[`owner${n}`, at.owner], [`name${n}`, at.name], [`after${n}`, after]]));
      // Of a team that is asked only this says whether the user is in it.
      const answer = await github.ask<Record<string, unknown> & { viewer: { login: string }; search: { nodes: ({ url?: string } | null)[] } | null }>(places[0]!, FACTS_QUESTIONS.open(part.length), { asks: `is:pr is:open review-requested:@me ${part.map(({ at }) => `repo:${named(at)}`).join(' ')}`, ...given });
      const asks = new Set((answer.search?.nodes ?? []).flatMap((one) => one?.url ?? []));
      found.login = answer.viewer.login;
      for (const [n, { at, index }] of part.entries()) {
        const one = answer[`r${n}`] as { nameWithOwner: string; defaultBranchRef: { name: string } | null; pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (Node | null)[] } } | null;
        const known = found.repositories[index]?.pulls ?? [];
        // One that moves up while Puffin turns the page comes twice.
        const pulls = (one?.pullRequests.nodes ?? []).flatMap((node) => (node && !known.some(({ url }) => url === node.url) ? [factsOf(node, one!, found.login, asks)] : []));
        found.repositories[index] = one && { repository: one.nameWithOwner, pulls: [...known, ...pulls] };
        if (one?.pullRequests.pageInfo.hasNextPage) next.push({ at, index, after: one.pullRequests.pageInfo.endCursor });
      }
    }
    left = next;
  }
  return found;
}

function factsOf(one: Node, { nameWithOwner: repository, defaultBranchRef }: { nameWithOwner: string; defaultBranchRef: { name: string } | null }, login: string, asks: Set<string>): Facts {
  const isMe = (name: string | undefined) => name?.toLowerCase() === login.toLowerCase();
  const asked = (one.reviewRequests?.nodes ?? []).flatMap((it) => it?.requestedReviewer ?? []);
  const { viewerLatestReview: yours } = one;
  const rollup = one.commits.nodes[0]?.commit.statusCheckRollup;
  return {
    repository, number: one.number, url: one.url, title: visible(one.title.replace(/\s+/g, ' ').trim()), author: person(one.author), isMine: one.viewerDidAuthor, isDraft: one.isDraft, createdAt: Date.parse(one.createdAt), updatedAt: Date.parse(one.updatedAt),
    branch: one.headRefName, base: one.baseRefName, trunk: defaultBranchRef?.name ?? null, head: one.headRefOid, from: one.headRepository?.nameWithOwner ?? null, lines: { added: one.additions, removed: one.deletions }, files: one.changedFiles,
    review: one.reviewDecision === 'APPROVED' ? 'approved' : one.reviewDecision === 'CHANGES_REQUESTED' ? 'changes-asked' : asked.length ? 'asked' : 'none',
    checks: CHECKS[rollup?.state ?? ''] ?? 'none',
    hasRun: rollup ? rollup.contexts.statusContextCount > 0 || (rollup.contexts.checkRunCountsByState ?? []).some(({ state, count }) => state === 'SUCCESS' && count > 0) : false,
    failedChecks: rollup && CHECKS[rollup.state] === 'failed' ? [rollup.contexts.statusContextCountsByState, rollup.contexts.checkRunCountsByState].map((some) => (some ?? []).map(({ state, count }) => `${count} ${state}`).sort().join(', ')).join('; ') : '',
    openThreads: one.reviewThreads.nodes.filter((thread) => thread && !thread.isResolved).length,
    hasMoreThreads: one.reviewThreads.pageInfo.hasNextPage,
    asked: asked.flatMap(({ login: name, slug }) => name ?? slug ?? []),
    asksYou: !one.viewerDidAuthor && (asks.has(one.url) || asked.some(({ login: name }) => isMe(name)) || one.assignees.nodes.some((it) => isMe(it?.login))),
    yours: yours?.submittedAt ? { is: YOURS[yours.state] ?? 'comment', commit: yours.commit?.oid ?? null, at: Date.parse(yours.submittedAt) } : null,
    verdicts: (one.latestOpinionatedReviews?.nodes ?? []).flatMap((it) => (it ? [{ ...person(it.author), isYes: it.state === 'APPROVED', canWrite: it.authorCanPushToRepository, commit: it.commit?.oid ?? null }] : [])),
    mergesItself: one.autoMergeRequest !== null || one.isInMergeQueue,
  };
}
