import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { SavedElsewhere } from '../plugin-api/index.ts';
import { ProblemError } from '../protocol/index.ts';
import { cloneExactly } from './clone.ts';
import { branchOf, commitAsUser, commitAt, mergeCommits, mergeFrom, parentsOf, treeOf } from './commits.ts';
import { asInput, git, hasOwnFilters, repositoryOf, settingsOf } from './git.ts';
import { digestOf, isWithin, keptPlaceOf, moveAside, statOf } from './kept.ts';
import { logFault } from './log.ts';
import type { Queue } from './queue.ts';
import { repository } from './repositories.ts';
import type { Store } from './store.ts';
import { A_REPOSITORY, AwayError, BY_GIT, checkTake, doTake, dropHalf, findKept, findLate, isByGit, LATE, markTold, keptPlacesIn, stateOfTake, tidyAfter, TornError, type Change, type Entry, type Files, type Saved, type Take } from './take.ts';

/** The setting that holds what is going on in a repository, so that the next engine can finish it. */
const GOING_ON = 'moving:';
/** And what programs still wrote in files that it replaced, until the user has seen it. */
const SAVED = 'saved-late:';

const savedIn = (store: Store, repositoryId: string) => JSON.parse(store.setting(SAVED + repositoryId) ?? '[]') as SavedElsewhere[];
export function noteSaved(store: Store, repositoryId: string, found: Saved[]) {
  const known = savedIn(store, repositoryId);
  const added = found.filter(({ place }) => !known.some((one) => one.place === place));
  if (added.length) store.setSetting(SAVED + repositoryId, JSON.stringify([...known, ...added]));
}

/**
 * What the user asks for in their own repository that replaces files. It all goes with the primitives
 * of Accept: what goes away stays with Puffin, and it happens as a whole or not at all, also after a crash.
 */
export class Moves {
  private readonly followers = new Set<() => void>();

  constructor(
    private readonly store: Store,
    private readonly queue: Queue,
    private readonly kept: string,
  ) {}

  /** Finishes what an earlier engine left half done. */
  async start() {
    for (const { name } of this.store.settings(GOING_ON)) await this.inTurn(name.slice(GOING_ON.length), () => Promise.resolve()).catch((error: unknown) => {
      if (!(error instanceof ProblemError)) logFault('finishing a change in a repository', error); // It is away, and then it is tried again.
    });
  }

  switchTo(repositoryId: string, branch: string): Promise<SavedElsewhere[]> {
    return this.inTop(repositoryId, async (top) => {
      const [now, from, to] = await Promise.all([branchOf(top), headOf(top), commitAt(top, `refs/heads/${branch}`)]);
      if (!to) throw new ProblemError('not-found', `There is no branch ${branch} here.`);
      if (now === branch) return [];
      const others = (await git(top, ['for-each-ref', '--format=%(worktreepath)', `refs/heads/${branch}`])).trim();
      if (others) throw new ProblemError('invalid', `${branch} is open in ${others}. Nothing was changed.`, 'Work there, or open another branch there first.');
      return this.carryOut({ repositoryId, repository: top, branch: now ?? '', from, to, switchTo: branch, of: BY_GIT });
    });
  }

  /** Brings the branch that is open together with this commit. Without `how` it only goes forward. */
  goTo(repositoryId: string, commit: string, how: 'merge' | 'rebase' | null, name: string): Promise<SavedElsewhere[]> {
    return this.inTop(repositoryId, async (top) => {
      const [branch, from] = await Promise.all([branchOf(top), headOf(top)]);
      if (!branch) throw new ProblemError('invalid', 'No branch is open, so there is nothing to pull into.', 'Switch to a branch first.');
      const base = await git(top, ['merge-base', from, commit]).catch(() => null);
      if (base === commit) return [];
      let to = commit;
      if (base !== from) {
        if (!base) throw new ProblemError('invalid', `${branch} and ${name} have no commit in common. Nothing was changed.`, 'Look at it in a terminal.');
        if (!how) throw new ProblemError('diverged', `${branch} and ${name} both have new commits.`, 'Choose merge, or rebase to put yours on top.');
        to = how === 'merge' ? await merged(top, from, commit, `Merge ${name} into ${branch}`) : await rebased(top, from, commit);
      }
      return this.carryOut({ repositoryId, repository: top, branch, from, to, of: BY_GIT, note: `puffin: pull ${name}` });
    });
  }

  /** These files become as in the last commit, staged or not. */
  discard(repositoryId: string, paths: string[]): Promise<{ undo: string; saved: SavedElsewhere[] }> {
    return this.inTop(repositoryId, async (top) => {
      const from = await headOf(top);
      const [index, last] = await Promise.all([entriesIn(top, ['ls-files', '--stage', '-z'], paths), entriesIn(top, ['ls-tree', '-r', '-z', '--full-tree', from], paths)]);
      const onlyNamed = await onlyNamedIn(top);
      const changes = paths.map((path): Change => ({ path, from: index.has(path) ? { ...index.get(path)!, ...(onlyNamed.has(path) && { isOnlyNamed: true }) } : null, to: last.get(path) ?? null }));
      const undo = randomUUID();
      const saved = await this.carryOut({ repositoryId, repository: top, branch: '', from, to: from, of: undo, files: { changes, now: await digestsOf(top, paths) } });
      return { undo, saved };
    });
  }

  bringBack(repositoryId: string, undo: string): Promise<SavedElsewhere[]> {
    return this.inTop(repositoryId, async (top) => {
      const found = (await Promise.all((await this.placesOf(top)).map((place) => findKept(place, undo)))).find((one) => one !== null);
      if (!found) throw new ProblemError('too-late', 'Puffin does not have this any more.');
      const { list, old, staged } = found;
      const steps = new Map(list.steps.map((one) => [one.path, one]));
      const from = await headOf(top);
      const now = await digestsOf(top, list.entries!.map(({ path }) => path));
      const source: Files['source'] = { place: old, digests: {} };
      const expected: Files['now'] = {};
      const changes = await Promise.all(list.entries!.map(async ({ path, from: was, to }): Promise<Change> => {
        const step = steps.get(path);
        // A file that stayed was only staged, and that comes back when it is still the same.
        expected[path] = step ? step.new : now[path]!;
        source.digests[path] = step ? step.old : now[path]!;
        const isKnown = !was || (await isInGit(top, was, join(staged, path)));
        return { path, from: to, to: isKnown ? was : to };
      }));
      return this.carryOut({ repositoryId, repository: top, branch: '', from, to: from, of: `${undo}-back`, files: { changes, now: expected, source } });
    });
  }

  saved(repositoryId: string): SavedElsewhere[] {
    return savedIn(this.store, repositoryId);
  }

  forgetSaved(repositoryId: string) {
    this.store.removeSetting(SAVED + repositoryId);
    this.tell();
  }

  onSaved(tell: () => void): () => void {
    this.followers.add(tell);
    return () => void this.followers.delete(tell);
  }

  private tell() {
    for (const one of this.followers) one();
  }

  /** A program can hold a file open that this replaced, and write in the old one after that. */
  private async lookLate(repositoryId: string, top: string) {
    if (!this.store.isOpen) return;
    await this.queue.run([top], async () => {
      for (const place of await this.placesOf(top)) {
        for (const late of (await findLate(place)).filter(({ list }) => isByGit(list) && list.repositoryId === repositoryId)) {
          if (!this.store.isOpen) return;
          noteSaved(this.store, repositoryId, late.saved);
          await markTold(late);
          this.tell();
        }
      }
    });
  }

  /** Copies of these files, before git itself changes them. */
  async keepCopies(top: string, paths: string[], what: string) {
    const [place] = await this.placesOf(top);
    await mkdir(place!, { recursive: true, mode: 0o700 });
    // First it is on the list, so that a crash halfway leaves nothing that nobody knows of.
    const into = join(await moveAside(place!, await mkdtemp(join(place!, 'copies-')), { what, kind: 'replaced-by-git', from: top }), 'old');
    await cloneExactly(top, into, paths.filter((path) => isWithin(top, path) && statOf(join(top, path))?.isDirectory() === false));
  }

  /** Waits for its turn. First it finishes what is left of an earlier one. */
  inTurn<T>(repositoryId: string, work: () => Promise<T>): Promise<T> {
    return this.queue.run([repository(this.store, repositoryId).folder], async () => {
      await this.finish(repositoryId).catch(inOtherWords);
      return work();
    });
  }

  private inTop<T>(repositoryId: string, work: (top: string) => Promise<T>): Promise<T> {
    return this.inTurn(repositoryId, async () => work(await repositoryOf(repository(this.store, repositoryId).folder)));
  }

  private async placesOf(top: string): Promise<string[]> {
    const place = keptPlaceOf(this.kept, top);
    return [...(place ? [place] : []), ...(await keptPlacesIn(top))];
  }

  private async finish(repositoryId: string) {
    const left = this.store.setting(GOING_ON + repositoryId);
    if (!left) return;
    const take = JSON.parse(left) as Take;
    const state = await stateOfTake(take);
    if (state !== 'begun') await tidyAfter(take); // A crash at the very end leaves only the lock.
    // The user asked for it, so it goes on. When that is not possible now, it is as if it never began.
    if (state === 'begun') await doTake(take).catch(() => dropHalf(take));
    this.store.removeSetting(GOING_ON + repositoryId);
  }

  private async carryOut(given: Take): Promise<SavedElsewhere[]> {
    const { repository: top, repositoryId } = given;
    await checkFilters(top, given);
    const take: Take = { ...given, kept: (await this.placesOf(top))[0]!, at: await checkTake(given).catch(inOtherWords) };
    this.store.setSetting(GOING_ON + repositoryId, JSON.stringify(take));
    const saved: Saved[] = [];
    let problem: unknown = null;
    try {
      await doTake(take, saved);
    } catch (error) {
      problem = error instanceof TornError ? error.problem : error;
      if (error instanceof TornError) await dropHalf(take).catch((second: unknown) => {
        logFault('undoing a change in a repository', second);
        // It stays noted, and nothing else begins in this repository before it is finished.
        throw new ProblemError('cannot-accept', `${take.repository} is half changed, and Puffin could not undo it. Nothing is lost.`, 'Try again. Puffin first finishes this.');
      });
    }
    this.store.removeSetting(GOING_ON + repositoryId);
    setTimeout(() => void this.lookLate(repositoryId, top).catch((error: unknown) => logFault('looking for what was saved in replaced files', error)), LATE).unref(); // Each start looks too.
    if (problem) return inOtherWords(problem);
    return saved;
  }
}

/** What Accept says, for something that is no Accept. */
function inOtherWords(error: unknown): never {
  if (!(error instanceof ProblemError) || error instanceof AwayError) throw error;
  const { code, message, fix } = error.problem;
  const said = (text: string) => text.replace('this work wants', 'this wants').replace('accept again', 'try again').replace('Merge the branch of this chat yourself: ask the agent to push it.', 'Do this in a terminal.');
  throw new ProblemError(code, said(message), fix && said(fix));
}

async function headOf(top: string): Promise<string> {
  const head = await commitAt(top, 'HEAD');
  if (!head) throw new ProblemError('no-commits', 'This repository has no commit yet.', 'Make the first one.');
  return head;
}

const digestsOf = async (top: string, paths: string[]) => Object.fromEntries(await Promise.all(paths.map(async (path) => [path, isWithin(top, path) ? await digestOf(join(top, path)) : null] as const)));

/** What git has for these paths, in the index or in a commit. */
async function entriesIn(top: string, args: string[], paths: string[]): Promise<Map<string, Entry>> {
  const wanted = new Set(paths);
  const found = new Map<string, Entry>();
  for (const line of (await git(top, args)).split('\0').filter(Boolean)) {
    const [about, path] = [line.slice(0, line.indexOf('\t')).split(' '), line.slice(line.indexOf('\t') + 1)];
    if (wanted.has(path)) found.set(path, { mode: about[0]!, oid: about.length === 3 && about[1] === 'blob' ? about[2]! : about[1] === 'commit' ? about[2]! : about[1]! });
  }
  return found;
}

/** Those of which the index only has the name, as `git add -N` does. To git they look like an empty file. */
async function onlyNamedIn(top: string): Promise<Set<string>> {
  const [all, without] = await Promise.all(['visible', 'invisible'].map(async (how) => (await git(top, ['diff-index', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev', `--ita-${how}-in-index`, 'HEAD'])).split('\0')));
  // In turns what changed, and the path.
  const about = new Map(without!.flatMap((one, index) => (index % 2 ? [[one, without![index - 1]!]] : [])));
  return new Set(all!.filter((one, index) => index % 2 && about.get(one) !== all![index - 1]));
}

/** Git may have thrown away what was staged. Then it gets it again from the file that Puffin kept. */
async function isInGit(top: string, { mode, oid, isOnlyNamed }: Entry, kept: string): Promise<boolean> {
  if (isOnlyNamed || mode === A_REPOSITORY || (await git(top, ['cat-file', '-e', oid]).then(() => true, () => false))) return true;
  const file = statOf(kept);
  if (!file) return false;
  return (await git(top, ['hash-object', '-w', '--no-filters', ...(file.isSymbolicLink() ? ['--stdin'] : ['--', kept])], file.isSymbolicLink() ? { input: await readlink(kept) } : {})) === oid;
}

async function merged(top: string, ours: string, theirs: string, message: string): Promise<string> {
  const { tree, sides } = await mergeCommits(top, ours, theirs);
  if (sides.size) throw inConflict([...sides.keys()]);
  return commitAsUser(top, tree, [ours, theirs], message).catch(inOtherWords);
}

/** Puts the user's own commits on top of the others, one by one. */
async function rebased(top: string, ours: string, theirs: string): Promise<string> {
  const mine = (await git(top, ['rev-list', '--reverse', '--topo-order', `${theirs}..${ours}`])).split('\n').filter(Boolean);
  let on = theirs;
  for (const one of mine) {
    const [parent, ...more] = await parentsOf(top, one);
    if (!parent || more.length) throw new ProblemError('invalid', 'One of your new commits is a merge, and Puffin does not take that apart. Nothing was changed.', 'Choose merge, or rebase in a terminal.');
    const { tree, sides } = await mergeFrom(top, parent, await treeOf(top, on), await treeOf(top, one));
    if (sides.size) throw inConflict([...sides.keys()]);
    if (tree === (await treeOf(top, on))) continue; // The others have the same change already.
    const about = await git(top, ['show', '--no-patch', '--no-show-signature', '--format=%an%x00%ae%x00%ad%x00%B', '--date=raw', one], { isWhole: true });
    const [name, email, date, ...message] = about.split('\0');
    on = await commitAsUser(top, tree, on, `${message.join('\0').trimEnd()}\n`, { GIT_AUTHOR_NAME: name!, GIT_AUTHOR_EMAIL: email!, GIT_AUTHOR_DATE: `@${date!}` }).catch(inOtherWords);
  }
  return on;
}

function inConflict(paths: string[]) {
  const some = `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;
  return new ProblemError('conflict', `Both sides changed the same lines in ${some}. Nothing was changed.`, 'Pull in a terminal, and solve it there.');
}

/** Puffin starts no program that a repository names. Without it a file would come out as git keeps it. */
async function checkFilters(top: string, { from, to, files }: Take) {
  const settings = await settingsOf(top);
  if (!hasOwnFilters(settings)) return;
  const paths = files ? files.changes.map(({ path }) => path) : (await git(top, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to])).split('\0').filter(Boolean);
  if (!paths.length) return;
  const parts = (await git(top, ['check-attr', '-z', '--stdin', 'filter'], { input: asInput(paths) })).split('\0');
  const at = parts.findIndex((value, index) => index % 3 === 2 && value !== 'lfs' && hasOwnFilters(settings.filter(({ name }) => name.startsWith(`filter.${value}.`))));
  if (at >= 0) throw new ProblemError('invalid', `${parts[at - 2]} goes through a filter of this repository, “${parts[at]}”, and Puffin does not start that. Nothing was changed.`, 'Do this in a terminal.');
}
