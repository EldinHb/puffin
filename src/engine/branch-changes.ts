import { ProblemError, visible, type ChatBranch } from '../protocol/index.ts';
import { trackingOf, type Branches } from './branch-state.ts';
import { commitAt, isAncestor, nullIfNone, parentsOf } from './commits.ts';
import { git } from './git.ts';

// Where a branch began, so that a window can show all that it changes. It only reads.

const cannotShow = (name: string, why: string) => new ProblemError('not-found', `Puffin cannot show what ${visible(name)} changes. ${why}`);

/** The commit of a branch, also when it is only known from a remote. */
export function tipIn(all: Branches, name: string, made?: ChatBranch): string {
  const commit = all.heads.get(name)?.commit ?? onRemotes(all, name)[0];
  if (!commit) throw cannotShow(name, made?.onPull ? 'The branch is not on this computer yet. Get it first, for example with `git fetch`.' : 'The branch is not there any more.');
  return commit;
}

const onRemotes = (all: Branches, name: string) => all.remotes.map((remote) => trackingOf(all, { remote, branch: name })).filter((one) => one !== null);

/**
 * What this commit of the branch is compared with. `first` is the first commit that this chat accepted into it: for when the base is gone, or has it
 * all without a merge that shows where it came in. Throws rather than compare with something that is not where it began.
 */
export async function beganAt(repository: string, all: Branches, name: string, commit: string, base: string, first: string | null): Promise<string> {
  const bases = [...new Set([all.heads.get(base)?.commit, ...onRemotes(all, base)].filter((one) => one !== undefined))];
  if (bases.length) {
    // The newest that it shares with any of them: the one here can be older than the one on the remote, or newer.
    const shared = await git(repository, ['merge-base', commit, ...bases]).catch(nullIfNone);
    if (shared && shared !== commit) return shared;
    if (shared) for (const one of bases) {
      const before = await beforeMerge(repository, commit, one);
      if (before) return before;
    }
  }
  const [parent] = first && (await commitAt(repository, first)) && (await isAncestor(repository, first, commit)) ? await parentsOf(repository, first) : [];
  // With a merge in it, commits of others would look like those of this branch.
  if (parent && !Number(await git(repository, ['rev-list', '--count', '--merges', commit, `^${parent}`]))) return parent;
  throw cannotShow(name, bases.length ? `All of it is in ${visible(base)} already, and git does not say where it began.` : `The branch ${visible(base)}, on which it began, is not there any more.`);
}

/** After a merge the base has the branch itself, so this looks at the base as it was right before that. */
async function beforeMerge(repository: string, commit: string, base: string): Promise<string | null> {
  if (!(await isAncestor(repository, commit, base))) return null;
  const list = async (how: string) => (await git(repository, ['rev-list', how, base, `^${commit}`])).split('\n').filter(Boolean);
  const [since, line] = await Promise.all([list('--ancestry-path'), list('--first-parent')]);
  const having = new Set(since);
  const merge = line.findLast((one) => having.has(one));
  const [before] = merge ? await parentsOf(repository, merge) : [];
  const shared = before && (await git(repository, ['merge-base', commit, before]).catch(nullIfNone));
  return shared && shared !== commit ? shared : null;
}
