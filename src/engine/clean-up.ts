import { randomUUID } from 'node:crypto';
import { mayBeGitHub } from '../plugins/git/address.ts';
import type { BranchSide, MergedBranch } from '../plugin-api/index.ts';
import { backCommands, MOST_OLD_BRANCHES, ProblemError, toProblem, visible, type Done, type OldBranches, type Params, type Problem, type Result } from '../protocol/index.ts';
import { branchesIn } from './branch-state.ts';
import { isSharedName } from './chat-branches.ts';
import { commitAt, isAncestor, mergeCommits, treeOf } from './commits.ts';
import type { Asked, PullsOf } from './copies.ts';
import { git, GitError, gitFoldersOf, orElse, repositoryOf } from './git.ts';
import { logFault } from './log.ts';
import { realPath } from './paths.ts';
import { branchesThere, fetchTip, removeThere, withoutPassword } from './push.ts';
import type { Queue } from './queue.ts';
import { repository as repositoryWith } from './repositories.ts';
import { shellEnv } from './shell-env.ts';
import type { Store } from './store.ts';
import { openBranches } from './take.ts';

// Which branches of a repository of the user can go, and how they go, here and on the remote. `Worktrees` hands the two requests on to here.
// Removing looks again first, and takes a branch only as the user saw it. What the default branch does not have gets a ref of Puffin before
// anything goes, so no commit is lost.

/** Under here stay the commits of branches that went: `refs/puffin/removed/<random>/<name>`. Nothing deletes them. */
const REMOVED = 'refs/puffin/removed';
/** For the default branch of the remote while this computer lacks its newest commit. The ref goes right away. */
const LOOKED = 'refs/puffin/looked';
/** For a list: each one takes a few git commands. A removal looks at all that it names. */
const MOST_SQUASH_TRIED = 40;
const LONGEST_TEXT = 200;

export interface CleanUp {
  store: Store;
  queue: Queue;
  pullsOf: PullsOf | undefined;
  /** Whether an Accept in this repository is half done. */
  isHalfDone(repositoryId: string, folder: string): Promise<boolean>;
}

type Row = OldBranches['branches'][number];
type Side = NonNullable<Row['here']>;
type Pulls = NonNullable<Awaited<ReturnType<PullsOf>>>[number];
type Outcome = Result<'removeBranches'>['branches'][number];
type Where = 'here' | 'there';

interface Look {
  folder: string;
  trunk: string | null;
  /** Names that are a default branch here or there. */
  trunks: Set<string>;
  /** `tips` is null when the remote could not be asked. Then `address` is only what the settings say. */
  remote: { name: string; address: string; url: string; tips: Map<string, string> | null } | null;
  /** The commits of the default branch that are known to be there now, here and on the remote. What they have is not lost. */
  safe: string[];
  /** As git wrote them down: `refs/remotes/<remote>/<name>`, by name. */
  tracking: Map<string, string>;
  rows: Row[];
  more: number;
  problem: Problem | null;
  /** Why nothing is removed on the remote, when the pull requests cannot be seen. */
  blind: Problem | null;
}

export async function oldBranches(around: CleanUp, repositoryId: string): Promise<OldBranches> {
  repositoryWith(around.store, repositoryId);
  try {
    const { trunk, remote, rows, more, problem } = await lookAt(around, repositoryId);
    return { repositoryId, trunk, remote: remote && { name: remote.name, address: remote.address }, branches: rows, more, problem };
  } catch (error) {
    return { repositoryId, trunk: null, remote: null, branches: [], more: 0, problem: cannotLook(around, repositoryId, error) };
  }
}

/** With `asked` an agent did it in that chat. */
export async function removeBranches(around: CleanUp, params: Params<'removeBranches'>, asked?: Asked): Promise<Result<'removeBranches'>> {
  const { folder } = repositoryWith(around.store, params.repositoryId);
  const outcomes = new Map<string, Outcome>(params.branches.map(({ name, here, there }) => [name, { name, here: here && 'stays', there: there && 'stays', kept: [], problem: null }]));
  const answer = () => ({ branches: [...outcomes.values()] });
  const none = (problem: Problem) => {
    for (const one of outcomes.values()) one.problem = problem;
    return answer();
  };
  let repository: string;
  try {
    repository = await repositoryOf(folder);
  } catch (error) {
    return none(cannotLook(around, params.repositoryId, error));
  }
  // Nothing of an Accept, or of the user in the Git view, comes in between.
  return around.queue.run([repository], async () => {
    let look: Look;
    try {
      if (await around.isHalfDone(params.repositoryId, repository)) return none(new ProblemError('cannot-accept', 'An Accept in this repository is half done, so nothing was removed.', 'Accept it again in its chat, then try again.').problem);
      look = await lookAt(around, params.repositoryId, new Set(outcomes.keys()));
    } catch (error) {
      return none(cannotLook(around, params.repositoryId, error));
    }
    await remove(around, look, params, outcomes, {
      by: asked?.by ?? 'user', chatId: asked?.chatId ?? null,
      why: !asked ? 'You removed it in Puffin.' : asked.by === 'yes' ? 'You allowed it in the chat.' : 'The chat works in Full access.',
    });
    return answer();
  });
}

/** Why and for whom something is removed, for the record of what was done. */
interface Said {
  by: Done['by'];
  chatId: string | null;
  why: string;
  /** For what is there once, however often it is written. */
  id?: string;
}

type Sides = { here: BranchSide; there: BranchSide };
const side = (is: BranchSide['is'], why: string | null = null, canRemove = false): BranchSide => ({ is, why, canRemove });

/** The branch of a merged pull request: see `mergedBranch` of `Host`. */
export async function mergedBranch(around: CleanUp, repositoryId: string, wanted: MergedBranch): Promise<Sides> {
  const unknown = (why: string): Sides => ({ here: side('unknown', why, true), there: side('unknown', why, true) });
  let repository: string;
  try {
    repository = await repositoryOf(repositoryWith(around.store, repositoryId).folder);
  } catch (error) {
    return unknown(cannotLook(around, repositoryId, error).message);
  }
  return around.queue.run([repository], async () => {
    try {
      if (wanted.remove && (await around.isHalfDone(repositoryId, repository))) return unknown('An Accept in this repository is half done, so nothing was removed.');
      return await lookAndRemove(around, repositoryId, wanted);
    } catch (error) {
      return unknown(cannotLook(around, repositoryId, error).message);
    }
  });
}

async function lookAndRemove(around: CleanUp, repositoryId: string, wanted: MergedBranch): Promise<Sides> {
  const { branch } = wanted;
  // Only exactly what was merged. A branch that is behind it can be one that the user moved there.
  const look = await lookAt(around, repositoryId, new Set([branch]), (_, commit) => Promise.resolve(commit === wanted.head));
  const { remote } = look;
  const row = look.rows.find(({ name }) => name === branch);
  const isShared = look.trunks.has(branch) || isSharedName(branch);
  /** Null when this side can go. */
  const stays = (where: Where, commit: string): BranchSide | null => {
    const problem = whyNot(look, branch, where, { commit, isIn: false }, remote?.address ?? null);
    if (!problem) return null;
    if (where === 'there' && look.blind) return side('unknown', look.blind.message, true);
    return side('stays', problem.message, !isShared);
  };
  const lookThere = async (): Promise<BranchSide> => {
    // Not "none": nobody looked.
    if (!remote) return side('unknown', 'Puffin cannot tell which remote of this folder has the branch, so it did not look there. Name it with `git config remote.pushDefault <name>`.', true);
    const elsewhere = await wanted.notThere(remote.name, remote.url);
    if (elsewhere !== null) return side('stays', elsewhere);
    if (!remote.tips) return side('unknown', look.problem?.message ?? null, true);
    const now = remote.tips.get(branch);
    // The pull request had it there, so somebody removed it.
    if (now === undefined) return side('removed');
    if (now !== wanted.head) return { ...side('stays', `${visible(branch)} has other commits on ${remote.name} than those that were merged, so it stays there.`), hasMore: true };
    return stays('there', now) ?? side('stays', null, true);
  };
  const lookHere = async (): Promise<BranchSide> => {
    const now = row?.here?.commit;
    if (now === undefined) return side('none');
    if (!isShared && now !== wanted.head) return { ...side('stays', `${visible(branch)} on this computer is not at what was merged, so it stays.`), hasMore: !(await isAncestor(look.folder, now, wanted.head).catch(() => false)) };
    return stays('here', now) ?? side('stays', null, true);
  };
  const sides: Sides = { here: await lookHere(), there: await lookThere() };
  const said: Said = {
    by: wanted.by, chatId: wanted.chatId,
    why: wanted.by === 'user' ? 'You removed it after its pull request was merged.' : 'Its pull request was merged, and you chose that its branch is removed then.',
  };
  const recordId = `push:merged:${repositoryId}:${branch}:${wanted.head}`;
  // Removed before a break, and not written down.
  if (wanted.isBegun && remote && sides.there.is === 'removed') tell(around, repositoryId, { name: branch, commit: wanted.head, ref: undefined }, remote.address, { ...said, id: recordId });
  const canGo = (where: Where) => wanted.remove.includes(where) && sides[where].is === 'stays' && sides[where].why === null && sides[where].canRemove;
  const asked = {
    name: branch,
    here: canGo('here') ? { commit: row!.here!.commit, isIn: false } : null,
    there: canGo('there') ? { commit: wanted.head, isIn: false } : null,
  };
  if (!asked.here && !asked.there) return sides;
  const outcome: Outcome = { name: branch, here: asked.here && 'stays', there: asked.there && 'stays', kept: [], problem: null };
  const why = new Map<Where, Problem>();
  await remove(around, look, { repositoryId, address: remote?.address ?? null, branches: [asked] }, new Map([[branch, outcome]]), { ...said, id: recordId }, (where, problem) => why.set(where, why.get(where) ?? problem));
  for (const where of ['here', 'there'] as const) {
    if (!asked[where]) continue;
    const problem = why.get(where);
    // Removed, also when something is left to say, such as that it was opened meanwhile.
    if (outcome[where] === 'removed') sides[where] = side('removed', problem?.message ?? null);
    else sides[where] = side(problem?.code === 'github-unavailable' ? 'unknown' : 'stays', problem?.message ?? 'Puffin could not remove it.', true);
  }
  return sides;
}

interface Going {
  name: string;
  where: Where;
  commit: string;
  /** The ref that holds the commit, when the default branch does not have it. */
  ref: string | null;
  /** The commit is known to be where it was. Only then its ref is not needed. */
  isStill?: boolean;
}

async function remove(around: CleanUp, look: Look, { repositoryId, address, branches }: Params<'removeBranches'>, outcomes: Map<string, Outcome>, said: Said, onRefused?: (where: Where, problem: Problem) => void) {
  const { folder, remote } = look;
  const refuse = (name: string, where: Where, problem: Problem) => {
    outcomes.get(name)!.problem ??= problem;
    onRefused?.(where, problem);
  };
  const going: Going[] = [];
  for (const branch of branches) {
    for (const where of ['here', 'there'] as const) {
      const shown = branch[where];
      if (!shown) continue;
      const problem = whyNot(look, branch.name, where, shown, address);
      if (problem) {
        refuse(branch.name, where, problem);
        continue;
      }
      const { commit } = shown;
      try {
        // One ref for a commit that goes on both sides.
        const other = going.find((one) => one.name === branch.name && one.commit === commit);
        going.push({ name: branch.name, where, commit, ref: other ? other.ref : await keep(look, branch.name, commit, where) });
      } catch (error) {
        refuse(branch.name, where, problemOf(error));
      }
    }
  }

  const there = going.filter(({ where }) => where === 'there');
  if (there.length) {
    const failed = await removeThere(folder, remote!.url, there.map(({ name, commit }) => ({ branch: name, commit }))).catch((error: unknown) => new Map(there.map(({ name }) => [name, { error: asProblem(error), mayBeGone: true }])));
    for (const one of there) {
      const failure = failed.get(one.name);
      if (failure) {
        refuse(one.name, 'there', failure.error.problem);
        one.isStill = !failure.mayBeGone;
        continue;
      }
      outcomes.get(one.name)!.there = 'removed';
      tell(around, repositoryId, one, remote!.address, said);
    }
  }

  await removeHere(look, going.filter(({ where }) => where === 'here'), outcomes, (name, problem) => refuse(name, 'here', problem));

  for (const outcome of outcomes.values()) outcome.kept = [...new Set(going.flatMap(({ name, ref, isStill }) => (name === outcome.name && ref && !isStill ? [ref] : [])))];
  // A ref for what stays after all. One that cannot be deleted only stays behind.
  const held = new Set([...outcomes.values()].flatMap(({ kept }) => kept));
  for (const ref of new Set(going.flatMap(({ ref }) => (ref && !held.has(ref) ? [ref] : [])))) await drop(folder, ref);
  await forgetTracking(look, going.filter(({ name, where }) => outcomes.get(name)![where] === 'removed'), outcomes);
}

/** Whether what a branch is at now still has this commit. Not when nobody can tell. */
const stillHas = async (folder: string, now: string | null | undefined, commit: string) =>
  typeof now === 'string' && (now === commit || (await isAncestor(folder, commit, now).catch(() => false)));

/** Why this side of a branch is not removed, when it is not exactly as the user saw it or cannot go. */
function whyNot(look: Look, name: string, where: Where, shown: { commit: string; isIn: boolean }, address: string | null): Problem | null {
  const text = visible(name);
  const place = where === 'here' ? 'on this computer' : `on ${look.remote?.name ?? 'the remote'}`;
  const problem = (code: Problem['code'], message: string, fix: string | null = null) => new ProblemError(code, message, fix).problem;
  if (look.trunks.has(name)) return problem('invalid', `${text} is the default branch. Puffin does not remove it.`);
  if (isSharedName(name)) return problem('invalid', `People share a branch with the name ${text}, so Puffin does not remove it.`);
  if (where === 'there' && look.remote && !look.remote.tips) return look.problem;
  const now = look.rows.find((row) => row.name === name)?.[where];
  if (!now) return problem('not-found', `${text} is not ${place} any more. Nothing was removed there.`);
  if (now.commit !== shown.commit) return problem('outdated', `${text} has another last commit ${place} than you saw. Nothing was removed there.`, 'Look at the list again.');
  if (shown.isIn && !now.isIn) return problem('outdated', `The default branch does not have all of ${text} any more. Nothing was removed ${place}.`, 'Look at the list again.');
  if (where === 'there' && address !== look.remote!.address) return problem('outdated', `${look.remote!.name} has another address than you saw. ${text} stays there.`, 'Look at the list again.');
  if (now.stays) return (where === 'there' && look.blind) || problem('invalid', now.stays);
  return null;
}

/** Gives a commit that the default branch does not have a ref under which it stays. Returns that ref, or null when it needs none. */
async function keep({ folder, remote, safe }: Look, name: string, commit: string, where: Where): Promise<string | null> {
  const isHere = (await commitAt(folder, commit)) !== null;
  if (isHere && (await isInAny(folder, commit, safe))) return null;
  const ref = `${REMOVED}/${randomUUID().slice(0, 8)}/${name}`;
  if (isHere) {
    await git(folder, ['update-ref', '--no-deref', ref, commit, '']);
    return ref;
  }
  // Only the remote has it, so it comes here first.
  if (where === 'here' || (await fetchTip(folder, { remote: remote!.name, branch: name }, ref)) !== commit) {
    await drop(folder, ref);
    throw new ProblemError('outdated', `${visible(name)} changed since you looked. Nothing was removed there.`, 'Look at the list again.');
  }
  if (!(await isInAny(folder, commit, safe))) return ref;
  await drop(folder, ref);
  return null;
}

const drop = (folder: string, ref: string) => git(folder, ['update-ref', '--no-deref', '-d', ref]).catch((error: unknown) => logFault('deleting a ref of a branch that stays', error));

async function removeHere({ folder }: Look, going: Going[], outcomes: Map<string, Outcome>, refuse: (name: string, problem: Problem) => void) {
  const nowAt = (name: string) => commitAt(folder, `refs/heads/${name}`).catch(() => undefined); // Undefined: git cannot say.
  const deleted: Going[] = [];
  for (const one of going) {
    try {
      // Git itself refuses when it is at another commit by now.
      await git(folder, ['update-ref', '--no-deref', '-d', `refs/heads/${one.name}`, one.commit]);
      deleted.push(one);
    } catch (error) {
      // It can end badly after the branch is gone, so the branch itself says what happened.
      const now = await nowAt(one.name);
      if (now === null) {
        deleted.push(one);
        continue;
      }
      one.isStill = await stillHas(folder, now, one.commit);
      refuse(one.name, now !== undefined && now !== one.commit
        ? new ProblemError('outdated', `${visible(one.name)} changed while Puffin removed it, so it stays.`, 'Look at the list again.').problem
        : new ProblemError('command-failed', `Git could not remove ${visible(one.name)}. ${error instanceof GitError ? error.reason : ''}`.trim()).problem);
    }
  }
  if (!deleted.length) return;
  const removed = (one: Going) => (outcomes.get(one.name)!.here = 'removed');
  // Somebody can have opened one in the moment between the look and now. Without the branch, git would show all of it there as new.
  const open = await openBranches(folder).catch((error: unknown) => {
    logFault('looking whether a removed branch was opened', error);
    return null; // Nobody can tell, so all of them come back.
  });
  for (const one of deleted) {
    if (open && !open.has(one.name)) {
      removed(one);
      // It may have no settings. And the branch is gone, whatever becomes of them: a failure here must not hide what went.
      await git(folder, ['config', '--local', '--remove-section', `branch.${one.name}`]).catch(() => {});
      continue;
    }
    const isBack = await git(folder, ['update-ref', '--no-deref', `refs/heads/${one.name}`, one.commit, '']).then(() => true, () => false);
    const now = isBack ? one.commit : await nowAt(one.name);
    if (typeof now === 'string') {
      // Somebody can have made it again, at a commit that does not have what was here.
      one.isStill = await stillHas(folder, now, one.commit);
      refuse(one.name, new ProblemError('invalid', `${visible(one.name)} was ${one.isStill ? 'opened' : 'made again'} while Puffin removed it, so it stays.`, one.isStill ? 'Switch to another branch there, then try again.' : 'Look at the list again.').problem);
      continue;
    }
    removed(one);
    const [again] = backCommands(one.name, [one.ref ?? one.commit], false);
    refuse(one.name, new ProblemError('command-failed', `${visible(one.name)} was opened while Puffin removed it, and Puffin could not put it back.`, `Make it again with \`${visible(again!)}\`.`).problem);
  }
}

/** `refs/remotes/<remote>/<name>` of a branch that the remote does not have, so that it goes along with what was removed. */
async function forgetTracking(look: Look, gone: Going[], outcomes: Map<string, Outcome>) {
  const { folder, remote, tracking, safe } = look;
  if (!remote) return;
  for (const name of new Set(gone.map((one) => one.name))) {
    const outcome = outcomes.get(name)!;
    const tracked = tracking.get(name);
    if (!tracked || !(outcome.there === 'removed' || (remote.tips && !remote.tips.has(name)))) continue;
    try {
      // It can be the only one with commits that somebody pushed and then removed there.
      const staysHere = outcome.here === 'removed' ? [] : [await commitAt(folder, `refs/heads/${name}`)].filter((one) => one !== null);
      const held = [...safe, ...staysHere, ...gone.filter((one) => one.name === name && one.ref).map(({ commit }) => commit)];
      if (!(await isInAny(folder, tracked, held))) {
        const ref = `${REMOVED}/${randomUUID().slice(0, 8)}/${name}`;
        await git(folder, ['update-ref', '--no-deref', ref, tracked, '']);
        outcome.kept.push(ref);
      }
      await git(folder, ['update-ref', '--no-deref', '-d', `refs/remotes/${remote.name}/${name}`, tracked]);
    } catch (error) {
      logFault('forgetting where a removed branch was', error); // `git fetch --prune` takes it away too.
    }
  }
}

/** Written down as what went out under the name of the user. Without `ref` at all, nobody knows whether one was made. */
function tell({ store }: CleanUp, repositoryId: string, { name, commit, ref }: Pick<Going, 'name' | 'commit'> & { ref: string | null | undefined }, address: string, { by, chatId, why, id }: Said) {
  const projects = store.projects().filter(({ repositories }) => repositories.some((one) => one.repositoryId === repositoryId));
  const project = (chatId === null ? null : store.chat(chatId)?.projectId) ?? (projects.find(({ repositories }) => repositories.length === 1) ?? projects[0])?.id ?? null;
  store.did({
    id: id ?? `push:${randomUUID()}`, what: 'push', by, projectId: project, chatId, about: visible(name), commit,
    facts: [why, `The branch was removed from ${address}.`, ...(ref === undefined ? [] : [ref ? `Its commits stay in your repository as ${visible(ref)}.` : 'The default branch has all of it.'])],
  });
}

// ---- How the branches are now ----

/** With `only` it looks at those names, all of them, for a removal. What `isMergedToo` says counts as in the default branch, so no chat holds it. */
async function lookAt(around: CleanUp, repositoryId: string, only?: Set<string>, isMergedToo?: (folder: string, commit: string) => Promise<boolean>): Promise<Look> {
  const folder = await repositoryOf(repositoryWith(around.store, repositoryId).folder);
  const all = await branchesIn(folder);
  const name = await remoteOf(folder, all.remotes);
  let problem: Problem | null = null;
  let remote: Look['remote'] = null;
  let head: string | null = null;
  const tracking = new Map(name === null ? [] : [...all.tracking].flatMap(([ref, commit]): [string, string][] => (ref.startsWith(`${name}/`) ? [[ref.slice(name.length + 1), commit]] : [])));
  if (name !== null) {
    try {
      const now = await branchesThere(folder, name);
      head = now.head;
      remote = { name, url: now.url, address: withoutPassword(now.url), tips: now.tips };
    } catch (error) {
      problem = problemOf(error);
      const url = await git(folder, ['remote', 'get-url', '--push', name]).catch(orElse(''));
      remote = { name, url, address: withoutPassword(url), tips: null };
    }
  }
  const trunk = head ?? all.trunk;
  const trunks = new Set([...(trunk === null ? [] : [trunk]), ...all.trunks.values()]);
  const tipsThere = remote ? (remote.tips ?? tracking) : new Map<string, string>();
  const names = [...new Set([...all.heads.keys(), ...tipsThere.keys()])].filter((one) => (only ? only.has(one) : !trunks.has(one) && !isSharedName(one)));

  // The default branch, here and there. What git saw of the one there last time proves nothing: a merge can be undone since.
  const trunkHere = trunk === null ? undefined : all.heads.get(trunk)?.commit;
  const trunkThere = trunk === null ? undefined : remote?.tips?.get(trunk);
  if (trunkThere && !(await commitsHere(folder, [trunkThere])).size) {
    const as = `${LOOKED}/${randomUUID()}`;
    try {
      await fetchTip(folder, { remote: remote!.name, branch: trunk! }, as);
      await drop(folder, as);
    } catch (error) {
      problem = problemOf(error); // Then what only it has counts as not there.
    }
  }
  const wanted = [trunkThere, ...names.flatMap((one) => [all.heads.get(one)?.commit, tipsThere.get(one)])].filter((one) => one !== undefined);
  const present = await commitsHere(folder, wanted);
  const about = await aboutCommits(folder, [...present]);
  const basesThere = trunkThere && present.has(trunkThere) ? [trunkThere] : [];
  const basesHere = [...new Set([...(trunkHere === undefined ? [] : [trunkHere]), ...basesThere])];

  const lastOf = (one: string): Row['last'] => {
    const known = [all.heads.get(one)?.commit, tipsThere.get(one)].flatMap((commit) => (commit === undefined ? [] : (about.get(commit) ?? [])));
    return known.sort((a, b) => b.at - a.at)[0] ?? { title: '', at: 0, by: '' };
  };
  const newestFirst = (a: string, b: string) => lastOf(b).at - lastOf(a).at || a.localeCompare(b);
  // Those on this computer come first when not all of them fit.
  const inOrder = [...names.filter((one) => all.heads.has(one)).sort(newestFirst), ...names.filter((one) => !all.heads.has(one)).sort(newestFirst)];
  const listed = only ? inOrder : inOrder.slice(0, MOST_OLD_BRANCHES);

  const ownHere = await ownCounts(folder, listed.flatMap((one) => all.heads.get(one)?.commit ?? []).filter((one) => present.has(one)), basesHere);
  const ownThere = await ownCounts(folder, listed.flatMap((one) => tipsThere.get(one) ?? []).filter((one) => present.has(one)), basesThere);

  let pulls = new Map<string, Pulls>();
  /** Why no branch is removed on the remote. */
  let hidden: string | null = null;
  let blind: Problem | null = null;
  if (remote && listed.length) {
    try {
      const answer = await around.pullsOf?.(repositoryId, remote.name, listed);
      if (answer) pulls = new Map(answer.map((one) => [one.branch, one]));
      // No answer, without the plugin or with one that found no GitHub, is not enough: a lookup can fail. The address that a push goes to decides.
      else if (remote.tips && (await mayBeGitHub({ env: shellEnv }, remote.url))) {
        hidden = answer === undefined ? 'Git is turned off in Puffin, so it cannot see the pull requests. It stays there.' : 'Puffin could not look up the pull requests, so it stays there.';
        blind = (answer === undefined
          ? new ProblemError('plugin-off', 'Git is turned off, so Puffin cannot see the pull requests.', 'Turn it on in Settings.')
          : new ProblemError('github-unavailable', `Puffin could not look up the pull requests on ${remote.name}.`, 'Look at the list again. When it stays, look whether `git remote -v` in a terminal names the right address.')
        ).problem;
      }
    } catch (error) {
      hidden = 'Puffin could not ask GitHub about pull requests, so it stays there.';
      blind = problemOf(error);
    }
    problem ??= blind;
  }

  const open = await openBranches(folder);
  const standing = await chatsOn(around.store, folder, repositoryId, new Set(listed));
  const squashed = new Map<string, Promise<boolean>>();
  let tries = only ? Infinity : MOST_SQUASH_TRIED;
  const isSquashedInto = async (bases: string[], commit: string) => {
    for (const base of bases) {
      const key = `${base} ${commit}`;
      if (!squashed.has(key)) {
        if (tries <= 0) return false;
        tries -= 1;
        squashed.set(key, hasAllOf(folder, base, commit));
      }
      if (await squashed.get(key)) return true;
    }
    return false;
  };
  // A pull request stays "merged" when somebody takes its merge off the default branch again, so the merge has to be there still.
  const isMergedPull = async (one: string, commit: string, bases: string[]) => {
    for (const { state, head: tip, base, merge } of pulls.get(one)?.from ?? []) {
      if (state === 'merged' && tip === commit && base === trunk && merge !== null && (await isInAny(folder, merge, bases).catch(() => false))) return true;
    }
    return false;
  };
  const sideOf = async (one: string, commit: string, bases: string[], counts: Map<string, number>): Promise<Omit<Side, 'stays'>> => {
    const own = counts.get(commit) ?? null;
    return { commit, own, isIn: own === 0 || (await isMergedPull(one, commit, bases)) || (present.has(commit) && (await isSquashedInto(bases, commit))) || (isMergedToo !== undefined && (await isMergedToo(folder, commit))) };
  };

  const rows: Row[] = [];
  for (const one of listed) {
    const mine = all.heads.get(one)?.commit;
    const theirs = remote ? tipsThere.get(one) : undefined;
    let here: Side | null = null;
    let there: Side | null = null;
    if (mine !== undefined) {
      const side = await sideOf(one, mine, basesHere, ownHere);
      here = { ...side, stays: whyHereStays(folder, open.get(one), side.isIn ? undefined : standing.get(one)) };
    }
    if (theirs !== undefined) {
      const side = await sideOf(one, theirs, basesThere, ownThere);
      there = { ...side, stays: remote!.tips ? (hidden ?? whyThereStays(pulls.get(one))) : `Puffin could not reach ${remote!.name}, so it stays there.` };
    }
    const from = pulls.get(one)?.from ?? [];
    const pull = from.find(({ state }) => state === 'open') ?? from.find(({ state, head: tip }) => state === 'merged' && (tip === mine || tip === theirs)) ?? from.at(-1);
    rows.push({ name: one, last: lastOf(one), here, there, ...(pull && { pull: { number: pull.number, url: pull.url, state: pull.state } }) });
  }
  rows.sort((a, b) => b.last.at - a.last.at || a.name.localeCompare(b.name));
  return { folder, trunk, trunks, remote, safe: basesHere, tracking, rows, more: inOrder.length - listed.length, problem, blind };
}

/** The one that the user chose for pushes, or else the usual one. Null when there is none, or several and none of them is that. */
async function remoteOf(folder: string, remotes: string[]): Promise<string | null> {
  if (!remotes.length) return null;
  const chosen = await git(folder, ['config', '--get', 'remote.pushDefault']).catch(orElse(''));
  return [chosen, 'origin'].find((one) => remotes.includes(one)) ?? (remotes.length === 1 ? remotes[0]! : null);
}

/** Which of these are commits that this computer has. */
async function commitsHere(folder: string, commits: string[]): Promise<Set<string>> {
  if (!commits.length) return new Set();
  const said = await git(folder, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: `${[...new Set(commits)].join('\n')}\n` });
  return new Set(said.split('\n').flatMap((line) => (line.endsWith(' commit') ? [line.split(' ')[0]!] : [])));
}

async function aboutCommits(folder: string, commits: string[]): Promise<Map<string, Row['last']>> {
  if (!commits.length) return new Map(); // Without any, git would show the open one.
  const said = await git(folder, ['log', '--no-walk=unsorted', '--stdin', '--format=%H%x00%ct%x00%an%x00%s'], { input: `${commits.join('\n')}\n` });
  const shown = (text: string) => visible(text).slice(0, LONGEST_TEXT);
  return new Map(said.split('\n').filter(Boolean).map((line) => {
    const [commit = '', at, by = '', ...title] = line.split('\0');
    return [commit, { title: shown(title.join(' ')), at: Number(at) * 1000, by: shown(by) }];
  }));
}

/** How many commits each of these has that none of the `bases` has. One command for all of them. Nothing without a base. */
async function ownCounts(folder: string, tips: string[], bases: string[]): Promise<Map<string, number>> {
  if (!tips.length || !bases.length) return new Map();
  const said = await git(folder, ['rev-list', '--parents', '--stdin'], { input: `${[...new Set(tips), ...bases.map((one) => `^${one}`)].join('\n')}\n` });
  const parents = new Map(said.split('\n').filter(Boolean).map((line) => {
    const [commit = '', ...above] = line.split(' ');
    return [commit, above];
  }));
  return new Map(tips.map((tip) => {
    const seen = new Set<string>();
    const next = [tip];
    while (next.length) {
      const one = next.pop()!;
      if (seen.has(one) || !parents.has(one)) continue;
      seen.add(one);
      next.push(...parents.get(one)!);
    }
    return [tip, seen.size];
  }));
}

/** Whether a commit of the default branch has all that `tip` changes, as after a squash. False when nobody can tell. */
async function hasAllOf(folder: string, base: string, tip: string): Promise<boolean> {
  const merged = await mergeCommits(folder, base, tip).catch(orElse(null));
  return merged !== null && !merged.sides.size && merged.tree === (await treeOf(folder, base));
}

async function isInAny(folder: string, commit: string, bases: string[]): Promise<boolean> {
  for (const base of bases) if (await isAncestor(folder, commit, base)) return true;
  return false;
}

/** For each of these names, the title of a chat that goes on there. */
async function chatsOn(store: Store, folder: string, repositoryId: string, names: Set<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const commonOf = (place: string) => gitFoldersOf(place).then(({ common }) => common, () => null);
  const isSame = new Map([[repositoryId, true]]);
  for (const chat of store.chats()) {
    for (const one of chat.repositories) {
      const target = one.worktree?.target;
      if (!target || !names.has(target) || found.has(target)) continue;
      // Another folder that the user added can be of the same repository.
      if (!isSame.has(one.repositoryId)) {
        const other = store.repository(one.repositoryId)?.folder;
        isSame.set(one.repositoryId, other !== undefined && (await commonOf(other)) === (await commonOf(folder)));
      }
      if (isSame.get(one.repositoryId)) found.set(target, chat.title);
    }
  }
  return found;
}

function whyHereStays(folder: string, open: { folder: string; what: 'open' | 'rebase' | 'bisect' } | undefined, chat: string | undefined): string | null {
  if (open?.what === 'open') return realPath(open.folder) === realPath(folder) ? 'It is open in your folder. Switch to another branch first.' : `It is open in ${visible(open.folder)}. Switch to another branch there first.`;
  if (open) return `A ${open.what} in ${visible(open.folder)} comes back to it. Finish or abort that first.`;
  return chat === undefined ? null : `The chat “${visible(chat)}” works on it, and the default branch does not have all of it.`;
}

function whyThereStays(pulls: Pulls | undefined): string | null {
  const from = pulls?.from.find(({ state }) => state === 'open');
  if (from) return `Pull request #${from.number} is open, and removing the branch there would close it.`;
  if (pulls?.isCut) return 'Too many open pull requests come from branches with this name to see whether one is yours, so it stays there.';
  const into = pulls?.into[0];
  return into ? `Pull request #${into.number} is open and goes into it, so it stays there.` : null;
}

const asProblem = (error: unknown) => {
  if (error instanceof ProblemError) return error;
  logFault('removing branches', error);
  const { code, message, fix } = toProblem(error);
  return new ProblemError(code, error instanceof GitError ? error.reason : message, fix);
};
const problemOf = (error: unknown) => asProblem(error).problem;

function cannotLook({ store }: CleanUp, repositoryId: string, error: unknown): Problem {
  if (error instanceof GitError) return new ProblemError('folder-missing', `Puffin could not look at the branches of ${repositoryWith(store, repositoryId).name}. ${error.reason}`).problem;
  return problemOf(error);
}
