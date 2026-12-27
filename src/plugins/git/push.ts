import { createHash } from 'node:crypto';
import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import type { OwnGit } from './own.ts';
import { ask, commitsIn, upstreamOf, type Git } from './state.ts';

export interface Plan {
  remote: string;
  address: string;
  branch: string;
  commit: string;
  /** What the branch is there, by its full name, and here since the last fetch. */
  target: string;
  tracking: string;
  known: string | null;
}

export const idOf = (repositoryId: string, plan: Plan) => createHash('sha256').update(JSON.stringify([repositoryId, plan])).digest('hex').slice(0, 24);

/** Contacts nobody. Null when the other side has everything already, as far as is known here. */
export async function planOf(host: Host, top: string): Promise<Plan | null> {
  const git: Git = (...args) => host.git(top, args);
  const [branch, commit] = await Promise.all([ask(git, 'symbolic-ref', '--quiet', '--short', 'HEAD'), ask(git, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')]);
  if (!branch) throw new ProblemError('invalid', 'No branch is open, so there is nothing to push.', 'Switch to a branch first, or make one here.');
  if (!commit) throw new ProblemError('no-commits', 'This repository has no commit yet.', 'Make the first one.');
  const setting = (name: string) => ask(git, 'config', '--get', name);
  const remotes = ((await ask(git, 'remote')) ?? '').split('\n').filter(Boolean);
  const wanted = (await setting(`branch.${branch}.pushRemote`)) || (await setting('remote.pushDefault')) || (await setting(`branch.${branch}.remote`));
  const remote = wanted && remotes.includes(wanted) ? wanted : remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0]! : null;
  if (!remote) throw new ProblemError('invalid', remotes.length ? 'Git does not know to which remote this branch goes.' : 'This repository has no remote yet.', 'Add one in a terminal with `git remote add origin <address>`, or push there once.');
  const from = await upstreamOf(git, branch);
  const target = from?.remote === remote ? from.ref : `refs/heads/${branch}`;
  const tracking = from?.remote === remote ? from.tracking : `refs/remotes/${remote}/${branch}`;
  const known = await ask(git, 'rev-parse', '--verify', '--quiet', `${tracking}^{commit}`);
  if (known === commit) return null;
  if (known && (await ask(git, 'merge-base', '--is-ancestor', known, commit)) === null) {
    if ((await ask(git, 'merge-base', '--is-ancestor', commit, known)) !== null) return null;
    throw diverged(target.slice('refs/heads/'.length));
  }
  const address = (await git('remote', 'get-url', '--push', '--all', remote)).trim().split('\n').map(withoutPassword).join(', ');
  return { remote, address, branch, commit, target, tracking, known };
}

const rangeOf = ({ commit, known, remote }: Pick<Plan, 'commit' | 'known' | 'remote'>) => [commit, '--not', ...(known ? [known] : [`--remotes=${remote}`])];

/** The messages of all commits that a push would add: everybody there can read those too. */
export const messagesOf = (host: Host, top: string, plan: Pick<Plan, 'commit' | 'known' | 'remote'>) => host.git(top, ['log', '--format=%B', ...rangeOf(plan)]);

export async function shownPlan(host: Host, top: string, repositoryId: string, plan: Plan) {
  const git: Git = (...args) => host.git(top, args);
  const range = rangeOf(plan);
  const [commits, count] = await Promise.all([commitsIn(git, range), git('rev-list', '--count', ...range)]);
  return { planId: idOf(repositoryId, plan), address: plan.address, branch: plan.target.slice('refs/heads/'.length), isNewBranch: !plan.known, commits, more: Number(count) - commits.length };
}

/** Exactly this, once. */
export async function doPush(own: OwnGit, host: Host, top: string, { remote, branch, commit, target, known }: Plan) {
  try {
    await own.run(top, ['push', '--porcelain', '--no-force', '--no-follow-tags', '--recurse-submodules=no', remote, `${commit}:${target}`]);
  } catch (error) {
    if (error instanceof ProblemError && /\((fetch first|non-fast-forward)\)/.test(error.problem.message)) throw diverged(target.slice('refs/heads/'.length));
    throw error;
  }
  if (!known) await host.git(top, ['branch', '--quiet', `--set-upstream-to=${remote}/${target.slice('refs/heads/'.length)}`, branch]).catch(() => {}); // Pushed is pushed.
}

const diverged = (name: string) => new ProblemError('diverged', `${name} has commits on the other side that you do not have here. Nothing was pushed.`, 'Pull first, then push again.');
export const withoutPassword = (address: string) => address.replace(/^([a-z+]+:\/\/)[^/@]*@/i, '$1');
