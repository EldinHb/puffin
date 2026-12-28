import { ProblemError, type BranchesOf } from '../protocol/index.ts';

// Why work does not go into a branch that the chat made, or that its pull request comes from. Nothing changed then.

type Branch = BranchesOf['branches'][number];
export type StateOf = Pick<Branch, 'state' | 'pull' | 'toPush' | 'isMerged'>;

const cannot = (message: string, fix: string) => new ProblemError('cannot-accept', `${message} Nothing was changed.`, fix);

/** Null when it can. With `newBranch` it only has to begin there. */
export function refusalOf(name: string, { state, pull, isMerged }: StateOf, newBranch?: string): ProblemError | null {
  if (pull?.state === 'merged') return cannot(`Pull request ${pull.number} of ${name} is merged already, so new work there would reach nobody.`, 'Put this work on the default branch, look at the result, then accept it into a new branch.');
  if (isMerged) return cannot(`${name} is merged into the default branch already, so it is done.`, 'Put this work on the default branch, look at the result, then accept it into a new branch.');
  if (newBranch) return null;
  if (pull?.state === 'closed') return cannot(`Pull request ${pull.number} of ${name} is closed.`, 'Open it again on GitHub, or accept into a new branch.');
  if (state === 'gone') return cannot(`The branch ${name} is not there any more.`, `Accept into a new branch, or make it again, for example with \`git branch ${name}\`.`);
  if (state === 'behind') return cannot(`The remote has newer commits on ${name} that you do not have here, for example because somebody pushed to it.`, `Get the newer commits of ${name} first, or accept into a new branch.`);
  if (state === 'diverged') return hasOther(name);
  return null;
}

export const hasOther = (name: string) => new ProblemError('diverged', `${name} has other commits on the remote than here. Nothing was changed.`, `Bring the two together first, for example with \`git pull\` on ${name}, or go on with another branch.`);

/** Commits of an earlier branch never come along unsaid. */
export const alsoHas = (newBranch: string, name: string) => new ProblemError('invalid', `This work is made on ${name}, so ${newBranch} would have the commits of ${name} too. Nothing was changed.`, `Say that it builds on ${name}, or put the work on the default branch first. Then the new branch only has this work.`);
