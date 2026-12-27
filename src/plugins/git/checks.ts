import { ProblemError, visible, withoutKeys, type FailedCheck } from '../../protocol/index.ts';
import { named, type Address, type GitHub } from './github.ts';

// The checks of a pull request that failed, with what they said, and whether they fail on the target branch
// too. Their names and all that they print are words of others: they go to an agent as such, and nowhere else.

const LONGEST_NAME = 100;
/** In characters, of the end of what a check printed. */
const LONGEST_SAID = 6000;
/** Of a long log only the end is gone through for keys, and much less of that goes on. */
const LONGEST_LOOKED = 200_000;
/** Of so many the log is fetched. */
const MOST_LOGS = 5;

const CHECKS = `statusCheckRollup { contexts(first: 100) { nodes { __typename
  ... on CheckRun { name status conclusion detailsUrl url completedAt databaseId title summary text checkSuite { app { slug } } }
  ... on StatusContext { context state targetUrl description createdAt } } } }`;
export const CHECKS_QUESTIONS = {
  checks: `query Checks($owner: String!, $name: String!, $number: Int!, $base: String!) { repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { commits(last: 1) { nodes { commit { oid ${CHECKS} } } } }
    ref(qualifiedName: $base) { target { ... on Commit { ${CHECKS} } } } } }`,
};

type Context =
  | { __typename: 'CheckRun'; name: string; status: string; conclusion: string | null; detailsUrl: string | null; url: string; completedAt: string | null; databaseId: number | null; title: string | null; summary: string | null; text: string | null; checkSuite: { app: { slug: string } | null } | null }
  | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string | null; description: string | null; createdAt: string };
type Rollup = { contexts: { nodes: (Context | null)[] } } | null;

export interface Failed extends FailedCheck {
  /** When it was over. */
  at: number;
}
export interface Checks {
  /** The commit that they ran on. */
  head: string;
  failed: Failed[];
  /** By name. */
  passed: string[];
}

// eslint-disable-next-line no-control-regex -- that is what they are
const COLOURS = /\u001b\[[\d;]*[A-Za-z]/g;
const FAILED = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR'];
const nameOf = (one: Context) => visible((one.__typename === 'CheckRun' ? one.name : one.context).replace(/\s+/g, ' ').trim()).slice(0, LONGEST_NAME);
const hasFailed = (one: Context) => FAILED.includes((one.__typename === 'CheckRun' ? one.conclusion : one.state) ?? '');
const hasPassed = (one: Context) => (one.__typename === 'CheckRun' ? one.conclusion : one.state) === 'SUCCESS';
const listOf = (rollup: Rollup | undefined) => (rollup?.contexts.nodes ?? []).filter((one) => one !== null);

export async function askChecks(github: GitHub, at: Address, number: number, base: string): Promise<Checks> {
  const { repository } = await github.ask<{ repository: { pullRequest: { commits: { nodes: ({ commit: { oid: string; statusCheckRollup: Rollup } } | null)[] } } | null; ref: { target: { statusCheckRollup?: Rollup } | null } | null } | null }>(at, CHECKS_QUESTIONS.checks, { owner: at.owner, name: at.name, number, base: `refs/heads/${base}` });
  const commit = repository?.pullRequest?.commits.nodes[0]?.commit;
  if (!commit) throw new ProblemError('not-found', 'GitHub does not show this pull request any more.');
  const older = new Set(listOf(repository.ref?.target?.statusCheckRollup).filter(hasFailed).map(nameOf));
  const all = listOf(commit.statusCheckRollup);
  // The same name can be there twice, such as for a push and for the pull request.
  const failed = [...new Map(all.filter(hasFailed).map((one) => [nameOf(one), one])).entries()];
  let logs = 0;
  return {
    head: commit.oid,
    passed: [...new Set(all.filter(hasPassed).map(nameOf))].filter((name) => !failed.some(([one]) => one === name)),
    failed: await Promise.all(failed.map(async ([name, one]) => ({
      id: `check:${name}`, name, url: httpsOf(one.__typename === 'CheckRun' ? (one.detailsUrl ?? one.url) : one.targetUrl), isOlder: older.has(name),
      at: Date.parse((one.__typename === 'CheckRun' ? one.completedAt : one.createdAt) ?? '') || Date.now(),
      said: await saidBy(one, isAction(one) && logs++ < MOST_LOGS ? github.text(at, `repos/${named(at)}/actions/jobs/${one.databaseId}/logs`).catch(() => null) : null),
    }))),
  };
}

const isAction = (one: Context): one is Context & { databaseId: number } => one.__typename === 'CheckRun' && one.checkSuite?.app?.slug === 'github-actions' && one.databaseId !== null;
const httpsOf = (url: string | null) => (url && /^https:\/\/\S+$/.test(url) ? url : null);

async function saidBy(one: Context, log: Promise<string | null> | null): Promise<string | null> {
  const short = one.__typename === 'CheckRun' ? [one.title, one.summary, one.text] : [one.description];
  const printed = (await log)?.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/gm, '').replace(COLOURS, '');
  // After the step that failed, GitHub still prints how it cleans up.
  const end = printed ? printed.lastIndexOf('##[error]') : -1;
  const text = (end === -1 ? printed : printed!.slice(0, printed!.indexOf('\n', end) + 1 || undefined)) || short.filter(Boolean).join('\n\n');
  // A log can show a key, and the agent answers in public.
  return visible(withoutKeys(text.slice(-LONGEST_LOOKED).replace(/\r\n?/g, '\n'))).trim().slice(-LONGEST_SAID) || null;
}
