import { visible } from '../../protocol/index.ts';
import type { PullRequest } from './contract.ts';
import type { Way } from './contract.ts';
import { named, type Address, type GitHub } from './github.ts';
import { noRepository } from './questions.ts';
import { asksNothing } from './thanks.ts';
import { hashOfText, readable } from './watch-questions.ts';

// Everything that Puffin has to know of the open pull requests of a repository, in one question for all of
// them. What an approval and a merge will need is in it too, so that it is known from the start.

const MOST = 50;
/** Of the largest repositories the rest stays as it was, and says since when. */
const MOST_PAGES = 6;
/** In one question, so that GitHub has time for it. */
const AT_ONCE = 5;

const FACTS = `id number url title isDraft state createdAt updatedAt headRefName headRefOid baseRefName additions deletions changedFiles viewerDidAuthor reviewDecision isInMergeQueue
  author { login __typename } headRepository { nameWithOwner } autoMergeRequest { enabledBy { login } mergeMethod } assignees(first: 20) { nodes { login } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Team { slug } } } }
  viewerLatestReview { state submittedAt url body commit { oid } }
  latestOpinionatedReviews(first: 50) { pageInfo { hasNextPage } nodes { state submittedAt authorCanPushToRepository author { login __typename } commit { oid } } }
  reviewThreads(first: 100) { pageInfo { hasNextPage } nodes { isResolved } } commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 1) { statusContextCount statusContextCountsByState { state count } checkRunCountsByState { state count } } } } } }`;

const each = (count: number) => Array.from({ length: count }, (_, n) => n);
export const FACTS_QUESTIONS = {
  open: (count: number) => `query Open($asks: String!, ${each(count).map((n) => `$owner${n}: String!, $name${n}: String!, $after${n}: String`).join(', ')}) { viewer { login }
    search(first: 100, type: ISSUE, query: $asks) { nodes { ... on PullRequest { url } } }
    ${each(count).map((n) => `r${n}: repository(owner: $owner${n}, name: $name${n}) { nameWithOwner deleteBranchOnMerge defaultBranchRef { name } pullRequests(first: ${MOST}, after: $after${n}, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { pageInfo { hasNextPage endCursor } nodes { ${FACTS} } } }`).join('\n')} }`,
  now: `query Now($owner: String!, $name: String!, $number: Int!) { viewer { login } repository(owner: $owner, name: $name) { nameWithOwner deleteBranchOnMerge defaultBranchRef { name } viewerPermission viewerDefaultMergeMethod mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed autoMergeAllowed
    pullRequest(number: $number) { ${FACTS} mergeStateStatus isMergeQueueEnabled mergedAt closedAt mergedBy { login } mergeCommit { oid } words: latestOpinionatedReviews(first: 50) { nodes { id state body author { login } } }
      timelineItems(last: 1, itemTypes: [BASE_REF_CHANGED_EVENT]) { nodes { ... on BaseRefChangedEvent { createdAt } } }
      reopened: timelineItems(last: 1, itemTypes: [REOPENED_EVENT]) { nodes { ... on ReopenedEvent { id createdAt } } } } } }`,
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
  id: string;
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
  autoMergeRequest: { enabledBy: { login: string } | null; mergeMethod: keyof typeof WAYS } | null;
  assignees: { nodes: ({ login: string } | null)[] };
  reviewRequests: { nodes: ({ requestedReviewer: { __typename: string; login?: string; slug?: string } | null } | null)[] } | null;
  viewerLatestReview: { state: string; submittedAt: string | null; url: string; body: string; commit: { oid: string } | null } | null;
  latestOpinionatedReviews: { pageInfo: { hasNextPage: boolean }; nodes: ({ state: string; submittedAt: string | null; authorCanPushToRepository: boolean; author: Person | null; commit: { oid: string } | null } | null)[] } | null;
  reviewThreads: { pageInfo: { hasNextPage: boolean }; nodes: ({ isResolved: boolean } | null)[] };
  commits: { nodes: ({ commit: { oid: string; statusCheckRollup: { state: string; contexts: { statusContextCount: number; statusContextCountsByState: Count[] | null; checkRunCountsByState: Count[] | null } } | null } } | null)[] };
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
  /** The repository removes the branch of a pull request by itself after its merge. */
  deletesBranch: boolean;
  head: string;
  /** Null when the repository with its branch is gone. */
  from: string | null;
  lines: { added: number; removed: number };
  files: number;
  review: PullRequest['review'];
  checks: PullRequest['checks'];
  /** One of them did something. GitHub also says that all passed when each of them was skipped. */
  hasRun: boolean;
  checkCounts: { passed: number; running: number; failed: number };
  /** The repository asks for a review before a merge. */
  needsReview: boolean;
  /** While one has failed: how many there are of each state, so that a second one that fails is noticed. */
  failedChecks: string;
  openThreads: number;
  /** There are more than Puffin reads, so one of those can be open too. */
  hasMoreThreads: boolean;
  /** Whom GitHub waits for. A team by its short name. */
  asked: string[];
  asksYou: boolean;
  /** Of the user themselves, the last one. */
  yours: { is: 'approved' | 'changes-asked' | 'comment' | /** Somebody or GitHub took it back. */ 'dismissed'; commit: string | null; at: number; url: string; /** Puffin approved it, and nobody was asked. */ isByItself: boolean } | null;
  /** Who said yes or no last, each to one commit. One that was taken back is not here. */
  verdicts: { login: string; isBot: boolean; isYes: boolean; canWrite: boolean; commit: string | null; at: number }[];
  /** There are more than Puffin reads, so one of those can be a no. */
  hasMoreVerdicts: boolean;
  /** GitHub merges it by itself once its rules allow it: by auto merge, or in a merge queue. */
  mergesItself: boolean;
  /** Auto merge of GitHub is on: by whom, and how it will merge. */
  auto: { who: string | null; way: Way } | null;
  /** Not in the newest answer, so this is how it was then. */
  asOf?: number;
}

export interface Found {
  login: string;
  /** For each that was asked, or null when GitHub does not show the repository. */
  repositories: ({ repository: string; pulls: Facts[] } | null)[];
}

const CHECKS: Record<string, PullRequest['checks']> = { SUCCESS: 'passed', PENDING: 'running', EXPECTED: 'running', FAILURE: 'failed', ERROR: 'failed' };
const YOURS: Record<string, 'approved' | 'changes-asked' | 'dismissed'> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-asked', DISMISSED: 'dismissed' };
/** At the end of an approval by Puffin itself, with its commit. It is no word of the user, so it never counts as one. */
export const byItselfMark = (commit: string) => `<!-- puffin: approved by itself ${commit} -->`;
export const isByItself = (body: string) => body.includes('<!-- puffin: approved by itself ');
const PASSED = ['SUCCESS', 'NEUTRAL'];
const RUNNING = ['PENDING', 'EXPECTED', 'IN_PROGRESS', 'QUEUED', 'WAITING', 'REQUESTED'];
const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'];
/** Of commit statuses and check runs together. */
function countsOf(all: Count[]): Facts['checkCounts'] {
  const sum = (states: string[]) => all.reduce((total, { state, count }) => (states.includes(state) ? total + count : total), 0);
  return { passed: sum(PASSED), running: sum(RUNNING), failed: sum(FAILED) };
}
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
        const one = answer[`r${n}`] as { nameWithOwner: string; deleteBranchOnMerge: boolean; defaultBranchRef: { name: string } | null; pullRequests: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (Node | null)[] } } | null;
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

const DECIDED: Record<string, 'approved' | 'changes-asked'> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes-asked' };
/** GitHub decides nothing where a repository needs no review. Then those who can write there do. */
function decided(verdicts: Facts['verdicts']): 'approved' | 'changes-asked' | null {
  const some = verdicts.filter(({ canWrite }) => canWrite);
  return some.some(({ isYes }) => !isYes) ? 'changes-asked' : some.some(({ isBot }) => !isBot) ? 'approved' : null;
}

function factsOf(one: Node, { nameWithOwner: repository, defaultBranchRef, deleteBranchOnMerge }: { nameWithOwner: string; deleteBranchOnMerge: boolean; defaultBranchRef: { name: string } | null }, login: string, asks: Set<string>): Facts {
  const isMe = (name: string | undefined) => name?.toLowerCase() === login.toLowerCase();
  const asked = (one.reviewRequests?.nodes ?? []).flatMap((it) => it?.requestedReviewer ?? []);
  const { viewerLatestReview: yours } = one;
  const last = one.commits.nodes[0]?.commit;
  // Of another commit they say nothing of this one.
  const rollup = last?.oid === one.headRefOid ? last.statusCheckRollup : null;
  const verdicts = (one.latestOpinionatedReviews?.nodes ?? []).flatMap((it) => (it && DECIDED[it.state] ? [{ ...person(it.author), isYes: it.state === 'APPROVED', canWrite: it.authorCanPushToRepository, commit: it.commit?.oid ?? null, at: Date.parse(it.submittedAt ?? '') || 0 }] : []));
  return {
    repository, number: one.number, url: one.url, title: visible(one.title.replace(/\s+/g, ' ').trim()), author: person(one.author), isMine: one.viewerDidAuthor, isDraft: one.isDraft, createdAt: Date.parse(one.createdAt), updatedAt: Date.parse(one.updatedAt),
    branch: one.headRefName, base: one.baseRefName, trunk: defaultBranchRef?.name ?? null, deletesBranch: deleteBranchOnMerge === true, head: one.headRefOid, from: one.headRepository?.nameWithOwner ?? null, lines: { added: one.additions, removed: one.deletions }, files: one.changedFiles,
    review: DECIDED[one.reviewDecision ?? ''] ?? (one.reviewDecision === null ? decided(verdicts) : null) ?? (asked.length ? 'asked' : 'none'),
    checks: CHECKS[rollup?.state ?? ''] ?? 'none',
    checkCounts: countsOf(rollup ? [...(rollup.contexts.statusContextCountsByState ?? []), ...(rollup.contexts.checkRunCountsByState ?? [])] : []),
    needsReview: one.reviewDecision !== null,
    hasRun: rollup ? rollup.contexts.statusContextCount > 0 || (rollup.contexts.checkRunCountsByState ?? []).some(({ state, count }) => state === 'SUCCESS' && count > 0) : false,
    failedChecks: rollup && CHECKS[rollup.state] === 'failed' ? [rollup.contexts.statusContextCountsByState, rollup.contexts.checkRunCountsByState].map((some) => (some ?? []).map(({ state, count }) => `${count} ${state}`).sort().join(', ')).join('; ') : '',
    openThreads: one.reviewThreads.nodes.filter((thread) => thread && !thread.isResolved).length,
    hasMoreThreads: one.reviewThreads.pageInfo.hasNextPage,
    asked: asked.flatMap(({ login: name, slug }) => name ?? slug ?? []),
    asksYou: !one.viewerDidAuthor && (asks.has(one.url) || asked.some(({ login: name }) => isMe(name)) || one.assignees.nodes.some((it) => isMe(it?.login))),
    yours: yours?.submittedAt ? { is: YOURS[yours.state] ?? 'comment', commit: yours.commit?.oid ?? null, at: Date.parse(yours.submittedAt), url: yours.url, isByItself: isByItself(yours.body) } : null,
    verdicts,
    hasMoreVerdicts: one.latestOpinionatedReviews?.pageInfo.hasNextPage ?? true,
    mergesItself: one.autoMergeRequest !== null || one.isInMergeQueue,
    auto: one.autoMergeRequest && { who: one.autoMergeRequest.enabledBy?.login ?? null, way: WAYS[one.autoMergeRequest.mergeMethod] },
  };
}

/** One pull request at this moment, with what only a merge needs. */
export interface Now {
  /** As GitHub names it in what changes it. */
  id: string;
  login: string;
  state: Node['state'];
  facts: Facts;
  mergedBy: string | null;
  /** The commit that it became in its branch. */
  merged: string | null;
  /** When it was merged or closed, as GitHub says. */
  endedAt: number | null;
  /** The user can write there. */
  canWrite: boolean;
  /** How the repository merges, or null when it allows no way. */
  way: Way | null;
  /** All ways that it allows, `way` first. */
  ways: Way[];
  /** As GitHub calls it. Only "CLEAN" and "HAS_HOOKS" need no way around a rule. */
  mergeState: string;
  hasQueue: boolean;
  /** Auto merge of GitHub is allowed there. */
  allowsAuto: boolean;
  /** What came with an approval and can ask for something, by `asksNothing`. */
  words: { id: string; hash: string; who: string }[];
  /** When it got another branch to go into. */
  baseChangedAt: number | null;
  /** The last time that it was opened again after it was closed, as GitHub names that. */
  reopened: string | null;
  reopenedAt: number | null;
}

const WAYS = { MERGE: 'merge', SQUASH: 'squash', REBASE: 'rebase' } as const;

/** Right before something goes out by a rule. When a part of the answer is missing it throws, because then nothing is sure. */
export async function askNow(github: GitHub, at: Address, number: number): Promise<Now> {
  type Answer = {
    viewer: { login: string };
    repository: {
      nameWithOwner: string; deleteBranchOnMerge: boolean; defaultBranchRef: { name: string } | null; viewerPermission: string | null; viewerDefaultMergeMethod: keyof typeof WAYS; mergeCommitAllowed: boolean; squashMergeAllowed: boolean; rebaseMergeAllowed: boolean; autoMergeAllowed: boolean;
      pullRequest: (Node & { mergeStateStatus: string; isMergeQueueEnabled: boolean; mergedAt: string | null; closedAt: string | null; mergedBy: { login: string } | null; mergeCommit: { oid: string } | null; words: { nodes: ({ id: string; state: string; body: string; author: { login: string } | null } | null)[] } | null; timelineItems: { nodes: ({ createdAt?: string } | null)[] }; reopened: { nodes: ({ id: string; createdAt: string } | null)[] } }) | null;
    } | null;
  };
  const { viewer: { login }, repository } = await github.ask<Answer>(at, FACTS_QUESTIONS.now, { owner: at.owner, name: at.name, number }, true);
  const pull = repository?.pullRequest;
  if (!pull) throw noRepository(at);
  const allowed = { MERGE: repository.mergeCommitAllowed, SQUASH: repository.squashMergeAllowed, REBASE: repository.rebaseMergeAllowed };
  // The default of the repository first.
  const ways = [...new Set([repository.viewerDefaultMergeMethod, 'MERGE', 'SQUASH', 'REBASE'] as const)].filter((one) => allowed[one]).map((one) => WAYS[one]);
  const ended = Date.parse(pull.mergedAt ?? pull.closedAt ?? '');
  const changed = pull.timelineItems.nodes[0]?.createdAt;
  return {
    id: pull.id, login, state: pull.state, facts: factsOf(pull, repository, login, new Set()), mergedBy: pull.mergedBy?.login ?? null, merged: pull.mergeCommit?.oid ?? null, endedAt: Number.isNaN(ended) ? null : ended, canWrite: ['WRITE', 'MAINTAIN', 'ADMIN'].includes(repository.viewerPermission ?? ''),
    words: (pull.words?.nodes ?? []).flatMap((it) => (it?.state === 'APPROVED' && !asksNothing(readable(it.body), login) ? [{ id: it.id, hash: hashOfText(it.body), who: it.author?.login ?? 'ghost' }] : [])),
    way: ways[0] ?? null, ways, mergeState: pull.mergeStateStatus, hasQueue: pull.isMergeQueueEnabled, allowsAuto: repository.autoMergeAllowed, baseChangedAt: changed ? Date.parse(changed) : null,
    reopened: pull.reopened.nodes[0]?.id ?? null, reopenedAt: pull.reopened.nodes[0] ? Date.parse(pull.reopened.nodes[0].createdAt) : null,
  };
}
