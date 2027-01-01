import { constants, existsSync, lstatSync, statfsSync } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readlink, rm, rmdir, symlink, unlink } from 'node:fs/promises';
import { availableParallelism, loadavg } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { disk, ports } from '../platform/index.ts';
import type { Host, MergedBranch } from '../plugin-api/engine.ts';
import { ProblemError, toProblem, visible, type BranchesOf, type ChangedFile, type Chat, type ChatBranch, type ChatRepository, type FileDiff, type Item, type Kept, type OldBranches, type Params, type Problem, type Repository, type Result, type ResultItem, type Task, type Turn, type Worktree } from '../protocol/index.ts';
import { GIT_WORDS, knownFrom, plainOf, type KnownNames } from './branch-names.ts';
import { branchOf, commitAsUser, commitAt, hiddenCommit, isAncestor, mergeFrom, nullIfNone, parentsOf, pathsBetween, treeOf, type Merged } from './commits.ts';
import { cloneFiles, cloneFolder } from './clone.ts';
import { clashesIn, clashesOf, inNewCopy, isOpen, namesOf, stillClashing, stillOpen, toAdd, unfinishedIn, withClashes, withSolved, type Clash } from './clashes.ts';
import { alsoHas, hasOther, refusalOf } from './branch-refusals.ts';
import { beganAt, tipIn } from './branch-changes.ts';
import { mergedBranch, oldBranches, removeBranches, type CleanUp } from './clean-up.ts';
import { branchesIn, hasWorkOf, isPulledByUser, placeOf, trackingOf, type Branches } from './branch-state.ts';
import { BranchLooks } from './branch-looks.ts';
import { afterNewBranch, type BranchPlace } from './chat-branches.ts';
import { HalfDoneError, type Accepted, type Asked, type BranchChanges, type BranchFile, type Copies, type Finished, type PullOf, type PullsOf, type Quiet, type Recovered, type Stands, type TellSaved, type Unsaid } from './copies.ts';
import { gitPlacesOf, runsOwnHook } from './folder.ts';
import { finder, LIMITS, hideListed, ignoredThen, listedIn, listNow, notesOnListed, numbersIn, walkCopies, walkTheirs, withListed, withoutListed, type Elsewhere, type Large, type Listed, type Numbers, type Walked } from './from-before.ts';
import { asOneOperation, capture, changedFiles, checkpointCommit, deleteCheckpoint, entriesOf, fillWorktree, git, GitError, gitFoldersOf, inOneCase, isBinaryText, isSameEntry, linkTo, orElse, putWorktree, replaceKept, repositoryOf, uncommittedIn, withEntries, withEntriesOf, withoutSubmodules, type Entry } from './git.ts';
import type { Job, Put, SetUp, TeamPut } from './jobs.ts';
import { countDays } from './days.ts';
import { deleteKept, digestOf, emptyKept, identityOf, ifMissing, isProven, isWithin, keptIn, keptPlaceOf, moveAside, stays, type About } from './kept.ts';
import { logFault } from './log.ts';
import { asksIn, beforeIn, lookBefore, ownWork, withAsks, withBefore, type OwnWork } from './own-work.ts';
import { noteSaved } from './moves.ts';
import { bring, bringRefs, isSound, keepOthers, makeRepository, refsOf } from './own-repository.ts';
import { isInside, realPath } from './paths.ts';
import { Queue } from './queue.ts';
import { repository as repositoryWith } from './repositories.ts';
import { MADE_AGAIN } from './risks.ts';
import { cannotOpenPort, portOf } from './ports.ts';
import { fetchTip, tipOf, type RemoteBranch } from './push.ts';
import { cannotOpen } from './private.ts';
import { runCommand, type Closed } from './run-command.ts';
import { withWorkOfSetup } from './setup-notes.ts';
import { newId, type Store } from './store.ts';
import { AwayError, checkOpenNowhere, checkTake, clearLeft, doTake, findLate, InTheWay, isByGit, isLeftOut, keptPlacesIn, lateSaves, leaveAsChanges, markTold, moveForward, stateOfTake, tidyAfter, tidyGuards, TornError, undoing, type Saved } from './take.ts';

/** A larger file is not shown line by line, in bytes. */
const LARGEST_DIFF = 1024 * 1024;
const notOfChat = (branch: string) => new ProblemError('not-found', `${visible(branch)} is not a branch of this chat. Nothing was changed.`);
/** More than this is not worth naming one by one. */
const MOST_MISSING = 20;
/** Of one Accept, in the list of what is kept. The folder has the others. */
const MOST_FILES = 200;
/** Commit hooks that git would run when the user commits or merges by hand. */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge'];

/** Before the engine looks once more at what changed, in milliseconds. */
const LOOK_AGAIN = 500;

const someOf = (paths: string[]) => `${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;

/** A path of a copy as seen from the folder of the project. */
const nameIn = ({ top, folder }: Pick<Worktree, 'top' | 'folder'>, path: string) => `${relative(folder, join(top, path))}${path.endsWith('/') ? '/' : ''}`;

type Mine = ChatRepository & { worktree: Worktree };

/** What a worker did for one task, until it went to another or got work of the others. */
interface Part {
  name: string;
  number: number;
  taskId: string;
  /** Commits: how the copy was then, on what the lead had. */
  began: string;
  left: string | null;
}
/** Of a turn that only had to read something. */
const NO_TASK = 'none';

const stopped = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const stop = () => reject(new Error('It was stopped.'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });

const cannot = (message: string, fix: string | null = null) => new ProblemError('cannot-accept', message, fix);

/**
 * Copies with a repository of their own, each on a branch of its own. So nothing that an agent does in
 * one can reach the branches, stash, settings or hooks of the user. Everything that must not get lost
 * is a hidden commit in the user's repository: how each copy was before a turn, what each result holds,
 * and what was thrown away or rewound. So a copy can always be made again. All thinking about commits
 * happens in the user's repository; of a copy the engine only reads what is there, and puts files in it.
 */
export class Worktrees implements Copies {
  /** Where the branches in each copy were when the turn began, by the top of the copy. */
  private readonly began = new Map<string, Set<string>>();
  /** Setup commands and tests of teams are the heavy part, so on the whole computer they run one after another. */
  private quietly: Promise<void> = Promise.resolve();
  private quietNow: Quiet | null = null;
  private readonly waiting = new Set<Quiet>();
  /** What `listedOf` read last, by chat and repository. */
  private readonly listed = new Map<string, { commit: string; listed: Listed[] | null }>();
  /** By chat, what was in its large copied folders before its agent worked. Who worked last is last. */
  private readonly walked = new Map<string, Walked>();
  /** By chat with such a folder, and by copy: the files that git knew when the turn began. */
  private readonly numbers = new Map<string, Map<string, Numbers>>();
  private readonly looks: BranchLooks;

  stillRuns: (chatId: string) => string[] = () => [];
  /** By copy: what changed between the last two turns while a program of the agent ran there. */
  private readonly meanwhile = new Map<string, string[]>();

  constructor(
    private readonly store: Store,
    /** Holds a folder for each chat. Outside Puffin's data folder, which no agent may see. */
    private readonly root: string,
    /** Keeps what the engine takes away or replaces. In the data folder, so that no agent can see it. */
    private readonly keptHome: string,
    private readonly queue = new Queue(),
  ) {
    this.looks = new BranchLooks(store);
    // Each of these is one operation (`asOneOperation`), so that what stays the same is asked of git once in it.
    for (const name of ['create', 'refill', 'begin', 'afterSetup', 'finish', 'stand', 'getNewer', 'oldBranches', 'removeBranches', 'mergedBranch', 'accept', 'finishAccepts', 'startTask', 'withoutTask', 'bringUp', 'beforeTests', 'takeIn', 'update', 'throwAway', 'bringBack', 'rewind', 'undoRewind'] as const) {
      const work = (this[name] as (...given: never[]) => Promise<unknown>).bind(this);
      Object.assign(this, { [name]: (...given: never[]) => asOneOperation(() => work(...given)) });
    }
  }

  areFor(_: Chat, repositories: Repository[]) {
    return repositories.every((one) => !this.problemOf(one));
  }

  problemOf = ({ noCheckpoints, noWorktrees }: Repository) => noCheckpoints ?? noWorktrees;

  /**
   * Not when something else is at its place by now, such as a link to a folder of the user: then that is
   * left alone, and the chat gets a copy elsewhere. Its repository may be broken: then it gets a new one.
   */
  isThere({ top, identity }: Pick<Worktree, 'top' | 'identity'>) {
    return isProven(this.root, top, identity);
  }

  /** Where copies go that are not needed any more. No chat has the last one as its name. */
  private get keptPlace() {
    return keptPlaceOf(this.keptHome, this.root) ?? join(this.root, '.kept');
  }

  /**
   * The only way in which a copy goes. Returns false, and does nothing, when it is not certain that this
   * is one. What the setup command made and nobody touched since then does not stay: it can be large,
   * and the setup makes it again.
   */
  private async takeAway(copy: Pick<Worktree, 'top' | 'identity'>, about: Pick<About, 'what' | 'kind'> & Partial<About>, setUp?: SetUp): Promise<string | null> {
    if (!this.isThere(copy)) return null;
    const extra = setUp ? await madeBySetup(copy.top, setUp) : [];
    const was = await moveAside(this.keptPlace, copy.top, { ...about, leftOut: extra.map(({ path }) => path) });
    for (const { path, files } of extra) await dropFiles(join(was, path), files).catch((error: unknown) => logFault('making a kept copy smaller', error));
    // The folders around it, as far as nothing else is in them.
    for (let up = dirname(copy.top); up !== this.root && isInside(this.root, up); up = dirname(up)) if (!(await rmdir(up).then(() => true, () => false))) break;
    return was;
  }

  async empty(tell: TellSaved) {
    const days = countDays(this.store);
    for (const place of await this.keptPlaces()) {
      // A program can have written in an old file long after the Accept.
      for (const late of await findLate(place)) {
        const { of, repositoryId } = late.list;
        if (isByGit(late.list) && repositoryId) noteSaved(this.store, repositoryId, late.saved);
        else if (of && repositoryId) tell(of, repositoryId, late.saved);
        await markTold(late);
      }
      await emptyKept(place, days);
    }
  }

  /** All places with something in them that can be seen now: a disk may be away. */
  private async keptPlaces(): Promise<string[]> {
    const places = new Set([this.keptPlace, join(this.root, '.kept')]);
    for (const { folder } of this.store.repositories()) {
      const repository = await repositoryOf(folder).catch(() => null); // It may be away, or have no git.
      if (!repository) continue;
      const place = keptPlaceOf(this.keptHome, repository);
      if (place) places.add(place);
      for (const one of await keptPlacesIn(repository)) places.add(one);
    }
    return [...places].filter((one) => lstatSync(one, { throwIfNoEntry: false })?.isDirectory());
  }

  async kept(): Promise<Kept[]> {
    const days = countDays(this.store);
    const all = await Promise.all((await this.keptPlaces()).map(keptIn));
    // A copy that was never finished has nothing of anybody, and what was brought back is not here any more.
    const shown = all.flat().filter(({ folder, about }) => about.keptAt > 0 && lstatSync(join(folder, 'was'), { throwIfNoEntry: false }));
    const kept = await Promise.all(shown.map(async ({ folder, about }): Promise<Kept> => {
      const { kind = 'other', from, keptAt, chatTitle = null, leftOut = [], held } = about;
      const place = join(folder, 'was');
      const isOfFiles = kind === 'replaced' || kind === 'replaced-by-git' || kind === 'brought-back';
      const [old, staged] = await Promise.all(['old', 'staged'].map(async (name) => (isOfFiles ? (await filesOf(join(place, name))).map(({ path }) => path) : [])));
      const files = [...new Set([...old!, ...staged!])].sort();
      const inside = files.length === old!.length ? 'old' : files.length === staged!.length ? 'staged' : '';
      const size = (await filesOf(place)).reduce((sum, one) => sum + one.size, 0);
      return { id: folder, kind, chatTitle, from, keptAt, ...stays(about, days), place: files.length ? join(place, inside) : place, files: files.slice(0, MOST_FILES), fileCount: files.length, commits: held?.commits ?? [], leftOut, size };
    }));
    // A deletion that was discarded has only what is needed to bring it back, and nothing to look at.
    return kept.filter(({ kind, fileCount, commits }) => kind !== 'replaced-by-git' || fileCount > 0 || commits.length > 0).sort((a, b) => b.keptAt - a.keptAt);
  }

  async deleteKept(ids: string[]) {
    const places = await this.keptPlaces();
    for (const id of ids) {
      const place = places.find((one) => one === dirname(id));
      if (!place || !(await deleteKept(place, id))) throw new ProblemError('not-found', 'Puffin is not certain that it made this folder, so it did not delete it.', `Look in ${id} yourself.`);
    }
  }

  room() {
    const { bavail, bsize } = statfsSync(this.keptHome);
    return bavail * bsize;
  }

  /** While a copy is being made again, the work is not in it yet. */
  private hasWork(copy: Worktree) {
    return copy.isReady && this.isThere(copy);
  }

  async create(chat: Chat, given: Repository, signal: AbortSignal): Promise<Worktree> {
    const { folder, copies } = given;
    const { worktree: known, ofOthers, onPull, onRemote } = chat.repositories.find(({ repositoryId }) => repositoryId === given.id)!;
    const repository = await repositoryOf(folder);
    const short = shortOf(chat);
    const mine = this.all(chat).find(({ repositoryId }) => repositoryId === given.id);
    if (known) await this.takeAway(known, { what: known.isReady ? 'An earlier copy of a chat that Puffin runs by itself.' : 'A copy that was not ready.', kind: 'unused-copy', chatTitle: chat.title }, chat.byItself && mine && this.setUpOf(chat, mine));
    const isFree = known && lstatSync(known.top, { throwIfNoEntry: false }) === undefined && isWithin(this.root, relative(this.root, known.top));
    const top = isFree ? known.top : this.placeFor(chat, short, repository);
    const branch = known?.branch ?? ((await commitAt(repository, 'refs/heads/puffin')) ? `puffin-${short}` : `puffin/${short}`);
    const inside = relative(realPath(repository), realPath(folder));
    // Their branch can have what an agent made by itself meanwhile, and the setup runs outside the sandbox.
    const first = (chat.byItself || onPull || onRemote) && known ? await this.firstOf(chat, given.id) : null;
    const head = await commitAt(repository, ofOthers?.commit ?? first ?? 'HEAD');
    if (!head && ofOthers) throw new ProblemError('not-found', 'The commit that this chat is about is not in your repository any more.', 'Start a new review.');
    if (!head) throw new ProblemError('no-commits', 'This repository has no commit yet, so there is nothing to copy.', 'Make a first commit, then choose Continue.');
    await mkdir(dirname(top), { recursive: true, mode: 0o700 });
    await mkdir(top); // Fails when something is there.
    const identity = identityOf(top)!;
    // Should the engine die now, the next one takes it away.
    const making = { kind: 'remove' as const, id: `making-${chat.id}-${given.id}`, top, identity };
    this.store.putJob(making);
    try {
      // Of a chat that Puffin runs by itself, or on a pull request, others can have pushed what it works on. The setup only gets what the user has.
      const last = known && !chat.byItself && !onPull && !onRemote && this.store.checkpointIn(given.id, chat.id);
      // The setup comes first, outside the sandbox, so what the agent committed may not be there yet.
      const from = last ? { branch: null, head: await this.baseOf(chat, given.id, known, (await parentsOf(repository, last.commit))[0]!) } : { branch, head };
      await makeRepository(repository, top, { ...from, kept: keptOf(chat), isOfOthers: ofOthers !== undefined }, signal);
      await fillWorktree(top, repository, signal);
      const place = join(top, inside);
      await mkdir(place, { recursive: true }); // The commit may not have this folder yet.
      if (ofOthers) await withoutAgentFiles(top);
      else if (chat.byItself?.withLeftOut !== false) await this.copyFiles(folder, place, copies, signal);
      signal.throwIfAborted();
      if (!known || chat.byItself) await this.keep(chat.id, given.id, `began-${chat.id}`, await hiddenCommit(repository, await treeOf(repository, head), [head], withListed('Puffin', [])));
      const about = known ?? { branch, ...(ofOthers ? { target: null, uncommitted: 0, missing: [] } : { target: onPull?.branch ?? (await branchOf(repository)), ...(await this.leftOut(repository, folder, place)) }), kept: [] };
      const made = { ...about, folder: place, top, identity, isReady: false };
      await this.remember(chat, given.id, made);
      // It is no work of the agent, so it counts as what the setup changed.
      const setup = this.store.checkpointIn(given.id, chat.id, `setup-${chat.id}`);
      const places = [{ from: [repository, folder, ...(known ? [known.top] : [])], to: top }, ...(await this.placesOf(chat)).filter(({ to }) => to !== known?.top)];
      if (await turnTracked(top, places)) {
        const now = await this.keepNow(chat, { repositoryId: given.id, access: 'change', worktree: made }, `setup-${chat.id}`);
        // What the setup changed the first time still counts, unless a chat that Puffin runs begins anew.
        if (known && setup && !chat.byItself) await this.keep(chat.id, given.id, `setup-${chat.id}`, await hiddenCommit(repository, await withSetup(repository, now.tree, await treeOf(repository, from.head), setup), [from.head]));
      }
      // Links that came before this copy was there.
      for (const one of this.all(chat)) if (one.repositoryId !== given.id && this.hasWork(one.worktree)) await turnTracked(one.worktree.top, places);
      this.store.removeJob(making.id);
      return made;
    } catch (error) {
      // Nothing of anybody is in it, so it need not stay long.
      await this.takeAway({ top, identity }, { what: 'A copy that was never finished.', kind: 'other', keptAt: 0 }).then(() => this.store.removeJob(making.id)).catch((second: unknown) => logFault('removing a copy that did not work', second));
      signal.throwIfAborted();
      if (error instanceof GitError) throw new ProblemError('internal', `Puffin could not make a copy of ${given.name}. ${error.reason}`, 'Solve that, then choose Continue.');
      throw error;
    }
  }

  /**
   * The copies of a chat lie as the repositories do, seen from the nearest folder around all of them,
   * so that a path from one to another still works. Not for one from elsewhere that is added later.
   */
  private placeFor(chat: Chat, short: string, repository: string): string {
    // Something that is not ours can be there, or a link.
    let home = join(this.root, short);
    for (let number = 2; lstatSync(home, { throwIfNoEntry: false })?.isDirectory() === false; number++) home = join(this.root, `${short}-${number}`);
    const all = chat.repositories.map(({ repositoryId, worktree }) => ({ worktree, top: gitPlacesOf(repositoryWith(this.store, repositoryId).folder)?.top ?? repository }));
    const known = all.find((one) => one.worktree);
    const inside = known && `${sep}${relative(home, known.worktree!.top)}`;
    const around = !inside ? folderAround(all.map(({ top }) => dirname(top))) : known.top.endsWith(inside) ? known.top.slice(0, -inside.length) || sep : null;
    const seen = around !== null && isInside(around, repository) ? relative(around, repository) : basename(repository);
    const name = isWithin(home, seen) ? seen : basename(repository); // The agent can have made a link there.
    const others = all.flatMap(({ worktree }) => (worktree ? [worktree.top] : []));
    for (let number = 1; ; number++) {
      const top = join(home, number === 1 ? name : `${name}-${number}`);
      if (lstatSync(top, { throwIfNoEntry: false })) continue;
      if (!others.some((other) => isInside(other, top) || isInside(top, other))) return top;
    }
  }

  /** The files that the user listed. On most Macs this takes no extra room until one of them changes. */
  private async copyFiles(folder: string, place: string, paths: string[], signal: AbortSignal) {
    for (const path of paths) {
      const from = join(folder, path);
      const to = join(place, path);
      if (!existsSync(from) || lstatSync(to, { throwIfNoEntry: false })) continue; // It is reported as missing, or it is in git after all.
      if (!isWithin(place, path)) continue; // Git has a link there, that can lead anywhere.
      // For a link its content: writing in the copy must not reach the file of the user.
      const real = realPath(from);
      if (!isInside(realPath(folder), real)) continue; // It leads out of the project. It is reported as missing too.
      await mkdir(dirname(to), { recursive: true });
      if (lstatSync(real).isFile()) {
        if (basename(real) === basename(to)) await cloneFiles(to, [{ from: [real], to: dirname(to) }], signal);
        else await copyFile(real, to);
        continue;
      }
      await cloneFolder(real, to, { signal });
      await turnLinks(to, { from: [folder], to: place });
    }
  }

  /** What the user has and the copy does not. */
  private async leftOut(repository: string, folder: string, place: string): Promise<Pick<Worktree, 'uncommitted' | 'missing'>> {
    const found = await uncommittedIn(repository);
    const submodules = (await git(place, ['ls-files', '--stage', '-z'])).split('\0').flatMap((line) => (line.startsWith('160000 ') ? [`${line.slice(line.indexOf('\t') + 1)}/`] : []));
    // Git also names a folder of which it then names the ignored files.
    const all = (found?.ignored ?? []).filter((path, _, others) => !others.some((other) => other !== path && path.endsWith('/') && other.startsWith(path)));
    const ignored = all.flatMap((path) => {
      const name = relative(folder, join(repository, path));
      return name.startsWith('..') || path.endsWith('.DS_Store') ? [] : [path.endsWith('/') ? `${name}/` : name];
    });
    const missing = [...ignored.filter((path) => !existsSync(join(place, path))), ...submodules.filter((path) => existsSync(join(folder, path, '.git')))];
    // The nearest first: those say most about what does not work.
    const depth = (path: string) => path.split('/').filter(Boolean).length;
    return { uncommitted: found?.changed.length ?? 0, missing: missing.sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1)).slice(0, MOST_MISSING) };
  }

  hasBegun(chat: Chat, repositoryId: string) {
    const last = this.store.checkpointIn(repositoryId, chat.id);
    return last !== null && ![`began-${chat.id}`, `setup-${chat.id}`].includes(last.id);
  }

  async refill(chat: Chat, repositoryId: string) {
    await this.finishPut(chat);
    const { worktree } = this.mine(chat, repositoryId);
    await this.remember(chat, repositoryId, worktree);
    const last = this.store.checkpointIn(repositoryId, chat.id);
    if (!last) return;
    const [began, setup] = [`began-${chat.id}`, `setup-${chat.id}`].map((id) => this.store.checkpointIn(repositoryId, chat.id, id));
    const kept = await treeOf(last.repository, last.commit);
    const [, base] = await parentsOf(last.repository, last.commit);
    // A result leaves out what only the setup changed, and the copy needs that. Not where newer commits have something else.
    const isResult = !chat.byItself && began && setup && base && last.id.startsWith(RESULT);
    const tree = isResult ? await withSetup(last.repository, kept, await treeOf(last.repository, base), setup, await pathsBetween(last.repository, began.commit, base)) : kept;
    await bring(last.repository, worktree.top, [last.commit, ...(tree === kept ? [] : [await hiddenCommit(last.repository, tree, [])])]);
    await putWorktree(worktree.top, { branch: worktree.branch, head: (await parentsOf(last.repository, last.commit))[0]!, tree });
    // A result has links as they are for the user, also the ones that the agent made and git does not have yet.
    await turnTracked(worktree.top, await this.placesOf(chat), tree);
    await this.withoutOwnMerge(chat, repositoryId, last);
  }

  run(copy: Worktree, command: string, inSandbox: boolean | Omit<Closed, 'hidden'>, signal: AbortSignal, quiet?: Quiet) {
    const start = () => runCommand(this.store, copy, command, typeof inSandbox === 'object' ? { ...inSandbox, hidden: this.hidden() } : inSandbox, signal, quiet !== undefined);
    if (!quiet) return start();
    // Who is stopped while it waits for another one does not wait any longer.
    const ran = Promise.race([this.quietly, stopped(signal)])
      .then(() => {
        this.waiting.delete(quiet);
        this.quietNow = quiet;
        quiet.waitsFor(null);
        for (const one of this.waiting) one.waitsFor(quiet);
        return start();
      })
      .finally(() => {
        if (this.waiting.delete(quiet)) quiet.waitsFor(null);
        if (this.quietNow === quiet) this.quietNow = null;
      });
    this.waiting.add(quiet);
    if (this.quietNow) quiet.waitsFor(this.quietNow);
    this.quietly = Promise.allSettled([this.quietly, ran]).then(() => {});
    return ran;
  }

  isBusy() {
    return loadavg()[0]! > availableParallelism();
  }

  async checkOpen(path: string) {
    const port = portOf(path);
    const reason = port === null ? cannotOpen(path, this.hidden()) : cannotOpenPort(port, await ports.listeners());
    if (reason) throw new ProblemError('invalid', `Puffin cannot open ${visible(path)} for this. ${reason}`);
  }

  private hidden() {
    return [dirname(this.keptHome), this.root];
  }

  async placeAt(chat: Chat, commit: string) {
    const [one] = this.all(chat) as [Mine];
    const { repositoryId, worktree: { top, branch } } = one;
    const repository = await this.repositoryOf(repositoryId);
    // The copy is new, so what is different in it is of the setup and not of someone.
    const { commit: from } = await this.keepNow(chat, one, `now-${chat.id}`);
    await this.putAll({ kind: 'put', id: `put-${chat.id}`, chatId: chat.id, puts: [{ repositoryId, top, branch, head: commit, tree: await treeOf(repository, commit), isOnto: true, from }] });
  }

  async fetchPull(chat: Chat, repositoryId: string, signal: AbortSignal) {
    const place = chat.repositories.find((one) => one.repositoryId === repositoryId)!.onPull!;
    const repository = await this.repositoryOf(repositoryId);
    return this.queue.run([repository], () =>
      fetchTip(repository, place, `refs/puffin/chats/${chat.id}`, signal).catch(async (error: unknown) => {
        signal.throwIfAborted();
        if ((await tipOf(repository, place, signal)) === null) return null;
        throw error;
      }),
    );
  }

  async beginOn(chat: Chat, repositoryId: string, commit: string) {
    const one = this.mine(chat, repositoryId);
    const { top, branch } = one.worktree;
    const { commit: from, tree, repository } = await this.keepNow(chat, one, `now-${chat.id}`);
    // After a crash it can be on an earlier commit of the pull request already.
    const base = await this.baseOf(chat, repositoryId, one.worktree, (await parentsOf(repository, from))[0]!);
    const newer = await treeOf(repository, commit);
    const merged = await mergeFrom(repository, base, newer, await this.belowNewer(chat, repositoryId, tree, await treeOf(repository, base), newer));
    await this.putAll({ kind: 'put', id: `put-${chat.id}`, chatId: chat.id, puts: [{ repositoryId, top, branch, head: commit, ...(await clashesOf(repository, merged)), isOnto: true, from }] });
    await git(repository, ['update-ref', '-d', `refs/puffin/chats/${chat.id}`]); // The copy is on it, and that is kept.
  }

  async commitWork(chat: Chat, result: ResultItem, message: string) {
    const { repositoryId } = result.repositories[0]!;
    const { repository, commit, base } = await this.resultOf(chat, result, repositoryId);
    const [tree, asks] = await Promise.all([treeOf(repository, commit), asksIn(repository, commit)]);
    return tree === (await treeOf(repository, base)) ? null : { commit: await commitAsUser(repository, tree, base, message), asks };
  }

  async begin(chat: Chat, turn: Turn): Promise<Turn['checkpointGaps']> {
    const gaps: Turn['checkpointGaps'] = [];
    await this.finishPut(chat);
    for (const one of this.all(chat)) {
      // Between two turns the tests of the project ran, and nobody looks at the result.
      if (chat.byItself && this.hasWork(one.worktree)) {
        await this.mend(chat, one);
        await this.remember(chat, one.repositoryId, one.worktree, false);
      }
      gaps.push(...(await this.keepNow(chat, one, turn.id, { isAlone: chat.byItself !== undefined })).gaps.map((what) => ({ repositoryId: one.repositoryId, what })));
      const { top } = one.worktree;
      await this.lookMeanwhile(chat, one, turn).catch((error: unknown) => logFault('looking what changed between two turns', error)); // Then a card says less.
      await bringRefs(await this.repositoryOf(one.repositoryId), top).catch((error: unknown) => logFault('bringing the branches of the user to a copy', error));
      this.began.set(top, new Set([...(await refsOf(top, 'refs/heads')).values()].map(({ commit }) => commit)));
    }
    // Without this a card says less, which is no reason to stop the turn.
    await this.walkLarge(chat).catch((error: unknown) => logFault('going through a large copied folder', error));
    return gaps;
  }

  private async lookMeanwhile(chat: Chat, one: Mine, turn: Turn) {
    this.meanwhile.delete(one.worktree.top);
    const start = this.store.checkpointIn(one.repositoryId, chat.id, turn.id);
    const last = this.lastPut(chat, one.repositoryId);
    if (!start || !last || !this.stillRuns(chat.id).length) return;
    const files = await this.changes(one, await treeOf(last.repository, last.commit), await treeOf(start.repository, start.commit));
    if (files.length) this.meanwhile.set(one.worktree.top, files.map(({ path }) => path));
  }

  /** What Puffin itself last saw or made of a copy. */
  private lastPut = (chat: Chat, repositoryId: string) =>
    [`now-${chat.id}`, `ended-${chat.id}`].flatMap((id) => this.store.checkpointIn(repositoryId, chat.id, id) ?? []).sort((a, b) => b.createdAt - a.createdAt)[0];

  /** That a card holds more than what the agent did, or not the last of it. */
  private ofPrograms(chat: Chat, { worktree }: Mine, files: ChangedFile[], isChanging: boolean): string[] {
    const programs = this.stillRuns(chat.id);
    const paths = (this.meanwhile.get(worktree.top) ?? []).filter((path) => files.some((file) => file.path === path));
    const which = programs.slice(0, 3).map((command) => `“${command}”`).join(' and ');
    const others = programs.length > 3 ? ` and ${programs.length - 3} more` : '';
    return [
      ...(paths.length ? [`These files changed after the turn before, while a program of the agent was running: ${someOf(paths)}.`] : []),
      ...(isChanging && programs.length ? [`Still running in the copy: ${which}${others}. What changes there after this is not in this result. It comes with the next one.`] : []),
    ].map((note) => visible(note));
  }

  private async walkLarge(chat: Chat) {
    const workedAt = Math.max(0, ...this.store.turns(chat.id).map(({ endedAt }) => endedAt ?? 0));
    const walked = await walkCopies(await this.allLarge(chat), this.walked.get(chat.id), workedAt);
    this.walked.delete(chat.id);
    this.numbers.delete(chat.id);
    if (walked.size) {
      this.walked.set(chat.id, walked);
      this.numbers.set(chat.id, new Map(await Promise.all(this.all(chat).map(async ({ worktree: { top } }) => [top, await numbersIn(top)] as const))));
    }
    const working = new Set(this.store.workingTurns().map(({ chatId }) => chatId));
    for (const id of [...this.walked.keys()].filter((one) => !working.has(one)).slice(0, -LIMITS.chats)) {
      this.walked.delete(id);
      this.numbers.delete(id);
    }
  }

  /** Keeps what the setup made of the copy, so that this does not count as work of the agent. Returns the files that git has or would add. */
  async afterSetup(chat: Chat, repositoryId: string): Promise<string[]> {
    const one = this.mine(chat, repositoryId);
    const began = this.store.checkpointIn(repositoryId, chat.id, `began-${chat.id}`);
    if (!began) return [];
    await this.remember(chat, repositoryId, one.worktree);
    const { tree } = await this.keepNow(chat, one, `setup-${chat.id}`);
    return (await this.changes(one, await treeOf(began.repository, began.commit), await this.withLinksBack(chat, repositoryId, tree, { base: began.commit }))).map(({ path }) => path);
  }

  /** Call it when a copy is made or set up, before anything of the agent is in it: what is there and is not for git counts as there before. */
  private async remember(chat: Chat, repositoryId: string, worktree: Worktree, isNew = true) {
    const { repository, commit, listed } = await this.listedOf(chat, repositoryId, worktree);
    const { copies } = repositoryWith(this.store, repositoryId);
    const now = await listNow(worktree.top, listed, { copies: copies.map((path) => relative(worktree.top, join(worktree.folder, path))), of: isNew ? 'setup' : 'before', isNew });
    if (commit && !isDeepStrictEqual(now, listed)) await this.keepListed(chat, repositoryId, repository, commit, now);
    await hideListed(worktree.top, now);
  }

  private async keepListed(chat: Chat, repositoryId: string, repository: string, began: string, listed: Listed[]) {
    const commit = await hiddenCommit(repository, await treeOf(repository, began), await parentsOf(repository, began), withListed('Puffin', listed));
    await this.keep(chat.id, repositoryId, `began-${chat.id}`, commit, this.store.checkpointIn(repositoryId, chat.id, `began-${chat.id}`)?.createdAt);
    this.listed.set(`${chat.id} ${repositoryId}`, { commit, listed });
  }

  private async elsewhere(chat: Chat, repositoryId: string): Promise<Elsewhere[]> {
    const lists = await Promise.all(this.all(chat).filter((one) => one.repositoryId !== repositoryId).map(async (one) => {
      const { listed } = await this.listedOf(chat, one.repositoryId, null);
      return listed.map((entry) => ({ ...entry, source: repositoryWith(this.store, one.repositoryId).name, name: nameIn(one.worktree, entry.path) }));
    }));
    return lists.flat();
  }

  /** The folders that the user chose to copy and of which Puffin does not know each file, in all copies of the chat. */
  private async large(chat: Chat, repositoryId: string): Promise<Large[]> {
    const all = await Promise.all(this.all(chat).map(async (one) => {
      const { top, folder } = one.worktree;
      const { folder: ofUser, name, copies } = repositoryWith(this.store, one.repositoryId);
      const isOther = one.repositoryId !== repositoryId;
      const nameOf = (path: string) => (isOther ? `${nameIn(one.worktree, path)} in ${name}` : path);
      const { listed } = await this.listedOf(chat, one.repositoryId, null);
      const chosen = copies.map((path) => relative(top, join(folder, path)));
      return listed.filter(({ path, of, source, time }) => of === 'copied' && path.endsWith('/') && source === undefined && time !== undefined).map(({ path, time }): Large => {
        // Only a part of it can be chosen. One without a time was moved, so it is not at the user.
        const isAll = chosen.some((each) => inOneCase(path).startsWith(`${inOneCase(each)}/`));
        const parts = isAll ? [] : chosen.filter((each) => inOneCase(each).startsWith(inOneCase(path)));
        const places = (parts.length ? parts : [path.slice(0, -1)]).flatMap((part) => [
          { at: join(ofUser, relative(folder, join(top, part))), path: part, root: ofUser, isCopy: false, copiedAt: time! },
          ...(this.hasWork(one.worktree) ? [{ at: join(top, part), path: part, root: top, isCopy: true, copiedAt: time! }] : []),
        ]);
        return { name: `${nameIn(one.worktree, path)}${isOther ? ` in ${name}` : ''}`, ...(isOther && { source: name }), nameOf, places };
      });
    }));
    return all.flat();
  }

  /** The large folders of all copies of a chat, for what is not about one of them. */
  private async allLarge(chat: Chat): Promise<Large[]> {
    const [first] = this.all(chat);
    return first ? this.large(chat, first.repositoryId) : [];
  }

  async markSaid(chat: Chat, turn: Turn, unsaid: Unsaid[]) {
    for (const { repositoryId, paths } of unsaid) {
      const { repository, commit, listed } = await this.listedOf(chat, repositoryId, null);
      const names = new Map(paths.map(({ from, path }) => [from, path]));
      // From the copy of another repository it is not on this list yet.
      const own = new Set(listed.map(({ path }) => path));
      const come = paths.filter(({ from }) => !own.has(from)).map(({ path, of, source, number }): Listed => ({ path, of, ...(number !== undefined && { number }), said: path, saidIn: turn.id, ...(source !== undefined && { source }) }));
      if (commit) await this.keepListed(chat, repositoryId, repository, commit, [...listed.map((one) => (names.has(one.path) ? { ...one, said: names.get(one.path)!, saidIn: turn.id } : one)), ...come]);
    }
  }

  /** What was in a copy before its agent began and is not for git. The copy is null when it is gone. */
  private async listedOf(chat: Chat, repositoryId: string, worktree: Worktree | null): Promise<{ repository: string; commit: string | null; listed: Listed[] }> {
    const began = this.store.checkpointIn(repositoryId, chat.id, `began-${chat.id}`);
    if (!began) return { repository: await this.repositoryOf(repositoryId), commit: null, listed: [] };
    const { repository, commit } = began;
    const key = `${chat.id} ${repositoryId}`;
    const known = this.listed.get(key);
    const listed = known?.commit === commit ? known.listed : await listedIn(repository, commit);
    this.listed.set(key, { commit, listed });
    if (listed) return { repository, commit, listed };
    // An earlier version of Puffin began this chat.
    const last = this.store.checkpointIn(repositoryId, chat.id);
    const [then, now] = await Promise.all([entriesOf(repository, commit), entriesOf(last?.repository ?? repository, last?.commit ?? commit)]);
    const paths = [...now.keys()].filter((path) => !then.has(path));
    const made = await ignoredThen(repository, commit, join((await gitFoldersOf(repository)).common, 'info/exclude'), paths);
    if (!worktree) return { repository, commit, listed: made };
    const all = await listNow(worktree.top, made, { copies: [], of: 'unsure', isNew: true });
    await this.keepListed(chat, repositoryId, repository, commit, all);
    return this.listedOf(chat, repositoryId, worktree);
  }

  /** What changed between two trees, with paths as seen from the folder of the project. */
  private async changes({ repositoryId, worktree }: Mine, before: string, after: string) {
    const repository = await this.repositoryOf(repositoryId);
    return changedFiles(repository, join(repository, relative(worktree.top, worktree.folder)), before, after);
  }

  /**
   * The tree without what only the setup changed: there it is as in `instead`. That is what it made and what is still
   * so, while `base`, on which the copy stands, has there what the chat began with. When the copy stands on something
   * else it was given that, by an Accept or newer commits, so somebody changed it back since. The agent of a chat that
   * Puffin runs by itself begins without what the setup changed (`placeAt`), so there all of it is its own.
   */
  private async withoutSetup(chat: Chat, repositoryId: string, tree: string, base: string, instead = base) {
    const [began, setup] = [`began-${chat.id}`, `setup-${chat.id}`].map((id) => this.store.checkpointIn(repositoryId, chat.id, id));
    if (!began || !setup || chat.byItself) return tree;
    const { repository } = setup;
    const [before, made] = await Promise.all([began, setup].map(({ commit }) => treeOf(repository, commit))) as [string, string];
    const except = new Set(await pathsBetween(repository, began.commit, base));
    return withEntriesOf(repository, tree, { from: made, before, instead: await treeOf(repository, instead), except });
  }

  /**
   * The tree with links that lead into the copies as in `instead`, when in `base` they lead to the same place in the
   * folder of the user: Puffin turned those itself (`turnTracked`). `others` turns back every other one too.
   * `at` is the copy, for a tree that only git there has.
   */
  private async withLinksBack(chat: Chat, repositoryId: string, tree: string, { base, instead = base, others = false, at }: { base: string; instead?: string; others?: boolean; at?: string }) {
    const own = await this.repositoryOf(repositoryId);
    const repository = at ?? own;
    const entries = await entriesOf(repository, tree);
    const links = [...entries].filter(([, { mode }]) => mode === '120000');
    if (!links.length) return tree;
    const [before, then] = await Promise.all([base, instead].map((one) => entriesOf(repository, one))) as [Map<string, Entry>, Map<string, Entry>];
    const places = await Promise.all(this.all(chat).map(async (one) => ({ top: one.worktree.top, there: await this.repositoryOf(one.repositoryId).catch(() => null) }))); // It may be away.
    const read = ({ oid }: Entry) => git(repository, ['cat-file', 'blob', oid], { isWhole: true });
    const back = new Map<string, Entry | undefined>();
    for (const [path, entry] of links) {
      const old = before.get(path);
      if (old?.oid === entry.oid) continue;
      const target = await read(entry);
      const place = isAbsolute(target) && turnedBack(target, places);
      if (!place) continue;
      const isSame = old?.mode === '120000' && realPath(resolve(own, dirname(path), await read(old))) === realPath(place);
      if (isSame) back.set(path, then.get(path));
      else if (others) back.set(path, await linkTo(repository, place));
    }
    return back.size ? withEntries(repository, tree, back) : tree;
  }

  /** The tree where newer commits win from the setup: nobody wrote what only that changed, so it cannot clash with them. */
  private async belowNewer(chat: Chat, repositoryId: string, tree: string, base: string, newer: string) {
    const own = await this.withLinksBack(chat, repositoryId, tree, { base, instead: newer });
    const setup = this.store.checkpointIn(repositoryId, chat.id, `setup-${chat.id}`);
    if (!setup) return own;
    const { repository } = setup;
    const made = await treeOf(repository, setup.commit);
    // Where the newer commits changed nothing, it stays as the setup made it.
    return this.withoutSetup(chat, repositoryId, own, base, await withEntriesOf(repository, newer, { from: base, before: made, instead: made }));
  }

  /**
   * Keeps how a copy is now, with its commit as the first parent. With `isRight` the user says that what clashes is solved.
   * With `isAlone` also what is there before an agent that nobody looks at begins.
   */
  private async keepNow(chat: Chat, { repositoryId, worktree }: Mine, id: string, { isRight = false, isAlone = false } = {}) {
    await this.finishJoins(chat.id);
    const repository = await this.mend(chat, { repositoryId, worktree });
    const captured = await capture(worktree.top);
    const clashes = await this.openIn(chat, { repositoryId, worktree }, captured.tree, isRight);
    const message = isAlone ? withBefore('Puffin checkpoint', await this.lookBefore(chat, repositoryId, worktree, captured.tree)) : 'Puffin checkpoint';
    const commit = await checkpointCommit(worktree.top, captured, withClashes(message, clashes));
    await this.fetch(chat, repositoryId, worktree, commit);
    await this.keep(chat.id, repositoryId, id, commit);
    return { ...captured, commit, repository, clashes };
  }

  private async lookBefore(chat: Chat, repositoryId: string, worktree: Worktree, tree: string) {
    const { top, branch } = worktree;
    const repository = await this.repositoryOf(repositoryId);
    const last = this.store.checkpointIn(repositoryId, chat.id);
    // Nothing else says what of it is work of the agent.
    const result = last?.id.startsWith(RESULT) ? last : null;
    const head = (await commitAt(top, 'HEAD')) ?? (await commitAt(top, `refs/heads/${branch}`));
    if (!head) throw cannot('The copy of this chat has no commit any more, so Puffin cannot say what changed.', 'Rewind the chat to an earlier message.');
    const prior = await treeOf(repository, result?.commit ?? (await this.baseOf(chat, repositoryId, worktree, head)));
    return lookBefore({ top, tree }, { repository, tree: prior }, (result && (await asksIn(repository, result.commit))) ?? []);
  }

  /** What still has to be solved in a copy with these files, of what was open the last time. With `isRight` the user says that all of it is. */
  private async openIn(chat: Chat, { repositoryId, worktree: { top } }: Pick<Mine, 'repositoryId' | 'worktree'>, tree: string, isRight = false): Promise<Clash[]> {
    const last = this.store.checkpointIn(repositoryId, chat.id);
    const known = last ? await clashesIn(last.repository, last.commit) : [];
    const open = await stillOpen(top, tree, known.filter(({ isOwn, isSolved }) => !isOwn && !isSolved), isRight);
    const own = (await unfinishedIn(top, tree, known)).filter(({ path }) => !open.some((one) => one.path === path));
    const now = [...open, ...own.map((one) => (isRight && !one.markers.length ? { ...one, isSettled: true as const } : one))];
    // Lines with the names of the two sides are never meant, whatever was said of the file before.
    const back = (await stillOpen(top, tree, known.filter(({ markers }) => markers.length), true)).filter(({ path }) => !now.some((one) => one.path === path));
    return withSolved([...now, ...back.map(({ path, left, markers }) => ({ path, left, markers }))], known);
  }

  /** The files are there, and a merge that the agent had begun is not. What clashed in it still does. */
  private async withoutOwnMerge(chat: Chat, repositoryId: string, last: { repository: string; commit: string }) {
    const clashes = await clashesIn(last.repository, last.commit);
    if (!clashes.some(({ isOwn }) => isOwn)) return;
    const [head] = await parentsOf(last.repository, last.commit);
    await this.keep(chat.id, repositoryId, `now-${chat.id}`, await hiddenCommit(last.repository, await treeOf(last.repository, last.commit), [head!], withClashes('Puffin', withSolved(inNewCopy(clashes), clashes))));
  }

  /** The same when the copy is not there now. Then it is how the last turn left it. */
  private async keepAsItIs(chat: Chat, one: Mine, id: string) {
    if (this.hasWork(one.worktree)) return this.keepNow(chat, one, id);
    const last = this.store.checkpointIn(one.repositoryId, chat.id);
    if (!last) throw cannot('The copy of this chat is not there, and Puffin kept nothing of it.', 'Send a message. Then Puffin makes a new one.');
    const tree = await treeOf(last.repository, last.commit);
    await this.keep(chat.id, one.repositoryId, id, last.commit);
    return { commit: last.commit, tree, clashes: await clashesIn(last.repository, last.commit) };
  }

  /** Brings a commit of a copy to the user's repository. */
  private async fetch(chat: Chat, repositoryId: string, { top }: Worktree, commit: string) {
    const last = this.store.checkpointIn(repositoryId, chat.id);
    await bring(top, await this.repositoryOf(repositoryId), [commit], last ? [last.commit] : []);
  }

  /** When the repository of a copy is broken, it gets a new one around the same files. Returns that of the user. */
  private async mend(chat: Chat, { repositoryId, worktree }: Pick<Mine, 'repositoryId' | 'worktree'>) {
    const { top, branch } = worktree;
    const repository = await this.repositoryOf(repositoryId);
    if (!this.isThere(worktree)) throw cannot(`Something else is at the place of this copy now: ${top}. Puffin leaves it alone.`, 'Send a message. Then Puffin makes a new copy with the work in it.');
    const hide = async () => {
      await hideListed(top, (await this.listedOf(chat, repositoryId, worktree)).listed);
      return repository;
    };
    if (await isSound(top, branch, await this.firstOf(chat, repositoryId))) return hide();
    const last = this.store.checkpointIn(repositoryId, chat.id);
    if (!last) throw cannot('The copy of this chat has no repository any more.', 'Rewind the chat to an earlier message.');
    logFault('looking in a copy', new Error('Its repository is broken, so it gets a new one.'));
    const isThere = lstatSync(join(top, '.git'), { throwIfNoEntry: false }) !== undefined;
    const kept = isThere && await moveAside(this.keptPlace, join(top, '.git'), { what: 'A broken repository of a copy.', kind: 'repository', chatTitle: chat.title });
    await makeRepository(repository, top, { branch, head: (await parentsOf(repository, last.commit))[0]!, kept: keptOf(chat), isOfOthers: chat.repositories.some((one) => one.repositoryId === repositoryId && one.ofOthers) });
    await git(top, ['read-tree', 'HEAD']);
    await turnTracked(top, await this.placesOf(chat));
    await this.withoutOwnMerge(chat, repositoryId, last);
    this.tell(chat, 'Give the copy a new git repository', `The one in the copy of ${repositoryWith(this.store, repositoryId).name} was broken. The files stayed as they are. ${kept ? `What the agent had only there, such as commits on other branches and its stash, is in “${kept}”, as far as it can still be read.` : 'It was gone.'}`);
    return hide();
  }

  /** The commit on which the copy of this chat began. */
  private async firstOf(chat: Chat, repositoryId: string): Promise<string | null> {
    const began = this.store.checkpointIn(repositoryId, chat.id, `began-${chat.id}`);
    return began && ((await parentsOf(began.repository, began.commit))[0] ?? null);
  }

  private async keep(chatId: string, repositoryId: string, id: string, commit: string, createdAt = Date.now()) {
    const repository = await this.repositoryOf(repositoryId);
    const known = this.store.checkpointIn(repositoryId, chatId, id);
    await replaceKept(repository, id, commit);
    if (known) this.store.removeCheckpoint(id, known.repository);
    this.store.addCheckpoint({ id, chatId, commit, createdAt }, repositoryId, repository);
    // The repository of the user was somewhere else then.
    if (known && known.repository !== repository) await deleteCheckpoint(known.repository, id, known.commit).catch(() => {});
  }

  /** Where links lead that go to a repository of this chat: a link from one into another too. */
  private async placesOf(chat: Chat): Promise<LinkPlace[]> {
    const places = await Promise.all(this.all(this.store.chat(chat.id) ?? chat).map(async (one): Promise<LinkPlace[]> => {
      const repository = await this.repositoryOf(one.repositoryId).catch(() => null); // It may be away.
      return repository ? [{ from: [repository], to: one.worktree.top }] : [];
    }));
    return places.flat();
  }

  private async forget(chatId: string, repositoryId: string, id: string) {
    const known = this.store.checkpointIn(repositoryId, chatId, id);
    if (!known) return;
    await deleteCheckpoint(known.repository, id, known.commit).catch((error: unknown) => logFault('forgetting a checkpoint', error)); // Then it only takes room.
    this.store.removeCheckpoint(id, known.repository);
  }

  private repositoryOf(repositoryId: string) {
    return repositoryOf(repositoryWith(this.store, repositoryId).folder);
  }

  private all(chat: Chat): Mine[] {
    return chat.repositories.filter((one): one is Mine => one.worktree !== null);
  }

  private mine(chat: Chat, repositoryId: string): Mine {
    const found = this.all(chat).find((one) => one.repositoryId === repositoryId);
    if (!found) throw new ProblemError('not-found', 'This chat has no copy of that repository any more.');
    return found;
  }

  async trees(chat: Chat) {
    const mine = this.all(chat).filter(({ access, worktree }) => access !== 'read' && this.hasWork(worktree));
    const trees = await Promise.all(mine.map(async ({ repositoryId, worktree: { top } }) => {
      try {
        return { repositoryId, tree: (await capture(top)).tree };
      } catch (error) {
        logFault('looking how the tests left a copy', error); // Then the next turn compares what is there with the card.
        return null;
      }
    }));
    return trees.filter((one) => one !== null);
  }

  /** On a busy computer a git command can fail once without a reason. Looking twice gives the same, so then it looks once more. */
  async finish(chat: Chat, turn: Turn, by: 'turn' | 'engine' | 'user' = 'turn'): Promise<Finished> {
    try {
      return await this.look(chat, turn, by);
    } catch (error) {
      if (!(error instanceof GitError) || !error.isUnexplained || !this.store.isOpen) throw error;
      logFault('looking what a turn changed, which is tried once more', error);
      await sleep(LOOK_AGAIN);
      if (!this.store.isOpen) throw error;
      return this.look(this.store.chat(chat.id) ?? chat, turn, by);
    }
  }

  private async look(chat: Chat, turn: Turn, by: 'turn' | 'engine' | 'user'): Promise<Finished> {
    const before = this.store.lastItems(chat.id).findLast((item) => item.kind === 'result' && (item.state === 'open' || item.state === 'partly-accepted'));
    /** Where a part of that one is accepted already. What is there now is measured against the rest of it, and none of this is new there. */
    const isIn = (id: string) => before?.kind === 'result' && before.repositories.some((one) => one.repositoryId === id && one.accepted);
    const repositories: Finished['repositories'] = [];
    const leftOut: Finished['leftOut'] = [];
    const unsaid: Unsaid[] = [];
    const branches: Finished['branches'] = [];
    const others: Finished['kept'] = [];
    let isNew = false;
    const tested = before?.kind === 'result' ? before.asTested : undefined;
    // Not after a turn that Puffin could not look at, and not while a program writes there: the card says that what it
    // changes comes with the next result. Who asks to look again wants to see what is there.
    let isAsTested = by !== 'user' && tested !== undefined && !this.stillRuns(chat.id).length && !this.store.turns(chat.id).some(({ isUnseen }) => isUnseen);
    const results: { repositoryId: string; commit: string }[] = [];
    await this.finishPut(chat);
    // It goes on beside the rest, so that nobody waits for it.
    const walked = walkTheirs(await this.allLarge(chat), this.walked.get(chat.id));
    for (const one of this.all(chat)) {
      const isHere = this.hasWork(one.worktree);
      const { repositoryId, worktree, access } = one;
      const { top } = worktree;
      const last = isHere ? undefined : this.store.checkpointIn(repositoryId, chat.id);
      const shown = before?.kind === 'result' ? before.repositories.find((changed) => changed.repositoryId === repositoryId) : undefined;
      if (!isHere && (by === 'turn' || !last)) {
        if (shown) isAsTested = false; // The card has what is not there to compare with.
        continue;
      }
      // Of a copy that is gone, what Puffin kept of it counts.
      const repository = last ? last.repository : await this.mend(chat, one);
      const now: Pick<Awaited<ReturnType<typeof capture>>, 'tree' | 'gaps'> = last ? { tree: await treeOf(repository, last.commit), gaps: shown?.gaps ?? [] } : await capture(top);
      const start = this.before(chat, repositoryId, turn);
      const names = last ? [] : await this.newBranches(worktree);
      if (names.length) branches.push({ repositoryId, names });
      const kept = last ? null : await keepOthers(top, repository, worktree.branch, keptOf(chat)).catch((error: unknown) => {
        if (error instanceof GitError && error.hasNoAnswer) throw error; // It looks once more, and would else not say what is only in the copy.
        return logFault('keeping other branches of a copy', error);
      });
      if (kept) others.push({ repositoryId, kept });
      const head = last ? (await parentsOf(repository, last.commit))[0] : (await commitAt(top, 'HEAD')) ?? (await commitAt(top, `refs/heads/${worktree.branch}`));
      if (!head) throw cannot('The copy of this chat has no commit any more, so Puffin cannot say what changed.', 'Rewind the chat to an earlier message.');
      const all = last ? await clashesIn(repository, last.commit) : await this.openIn(chat, one, now.tree, by === 'user');
      if (!last) {
        const whole = await hiddenCommit(top, now.tree, [head], withClashes('Puffin: after a turn', all));
        await this.fetch(chat, repositoryId, worktree, whole);
        // What differs from this later, someone changed by hand.
        if (by === 'turn') await this.keep(chat.id, repositoryId, `ended-${chat.id}`, whole);
      }
      if (access === 'read') {
        const [before = '', after = ''] = start ? await Promise.all([await treeOf(repository, start.commit), now.tree].map((tree) => this.withLinksBack(chat, repositoryId, tree, { base: head, others: true }))) : [];
        const files = await this.changes(one, before, after);
        if (files.length) leftOut.push({ repositoryId, paths: files.map(({ path }) => path) });
        // The user may have said "only read" after it was changed. What is accepted there already stays on the card.
        if (shown && !isIn(repositoryId)) {
          isNew = true;
          isAsTested = false;
        }
        continue;
      }
      const base = await this.baseOf(chat, repositoryId, worktree, head);
      const known = before?.kind === 'result' && !isIn(repositoryId) ? await this.resultOf(chat, before, repositoryId).catch(() => null) : null;
      const { listed } = await this.listedOf(chat, repositoryId, last ? null : worktree);
      const here = last ? null : top;
      const without = await withoutListed(repository, here, { tree: now.tree, base: await treeOf(repository, base), known: (known && (await asksIn(known.repository, known.commit))) ?? [], ...(known && { shown: known.commit }) }, listed, { elsewhere: await this.elsewhere(chat, repositoryId), large: await this.large(chat, repositoryId), walked, numbers: this.numbers.get(chat.id)?.get(worktree.top) });
      const alone = chat.byItself && await this.ownWork(repositoryId, here, without.tree, start, base, listed);
      const alike = without.changed.filter(({ path, like, isMoved }) => (like || isMoved) && !(alone && alone.left.includes(path)));
      const asks = [...new Set([...(alone ? alone.asks : []), ...alike.map(({ path }) => path), ...without.unsure.files.filter((path) => !alone || !alone.left.includes(path))])].sort();
      const own = await this.withLinksBack(chat, repositoryId, alone?.tree ?? without.tree, { base });
      const ofAgent = await this.withoutSetup(chat, repositoryId, own, base);
      const { tree, hadSome } = await withoutSubmodules(repository, await this.withLinksBack(chat, repositoryId, ofAgent, { base, others: true }), base);
      if (!isIn(repositoryId) && (!known || known.base !== base || (await treeOf(repository, known.commit)) !== tree || hadSome !== wasLeftOut(before, repositoryId))) isNew = true;
      // Also when it is the only thing: otherwise nobody hears that Accept leaves it out.
      const isOnlyThat = hadSome && start !== null && (await treeOf(repository, start.commit)) !== now.tree;
      const pathOf = ({ path }: Clash) => relative(worktree.folder, join(top, path));
      const clashes = all.filter(isOpen).map(pathOf);
      const waiting = all.filter((clash) => isOpen(clash) && clash.isToAdd).map(pathOf);
      if (!isDeepStrictEqual(clashes, shown?.clashes ?? [])) {
        isNew = true;
        isAsTested = false;
      }
      if (isAsTested) isAsTested = tested!.some((left) => left.repositoryId === repositoryId && left.tree === now.tree) && (isIn(repositoryId) || known?.base === base);
      // Two parents that are the same would become one, so the base has a commit of its own.
      const commit = await hiddenCommit(repository, tree, [head, await hiddenCommit(repository, await treeOf(repository, base), [base], 'Puffin: where this work began')], withClashes(withAsks('Puffin: a result', alone ? asks : [...without.changed.flatMap(({ path, like, isMoved }) => (like && !isMoved ? [] : [path])), ...without.unsure.old]), all));
      results.push({ repositoryId, commit });
      const files = await this.withClashing(one, await this.changes(one, await treeOf(repository, base), tree), clashes, commit);
      const gaps = [...new Set([...now.gaps.filter((gap) => gap !== 'staged'), ...(hadSome ? ['submodules' as const] : [])])];
      const nameOf = (path: string) => nameIn(worktree, path);
      const notes = [...(waiting.length ? [visible(toAdd(waiting))] : []), ...notesOnListed({ ...without, changed: alone ? alike : without.changed }, nameOf, someOf).map((note) => visible(note)), ...(alone ? await this.leftAlone(chat, one, alone, now.tree, base) : []), ...(await this.leftToSetup(one, own, ofAgent, base)), ...(await this.alsoOfSetup(chat, one, base, commit)), ...(last ? [] : this.ofPrograms(chat, one, files, gaps.includes('changing-files')))];
      const inChat = new Set(this.store.turns(chat.id).map(({ id }) => id));
      const saidAs = new Map(listed.flatMap(({ path, said, saidIn }) => (saidIn && inChat.has(saidIn) ? [[path, said]] : [])));
      const news = without.left.filter(({ from, path }) => saidAs.get(from) !== path);
      if (news.length) unsaid.push({ repositoryId, notes: notesOnListed({ left: news, changed: [] }, nameOf, someOf).map((note) => visible(note)), paths: news });
      if (isIn(repositoryId) && (files.length || clashes.length)) isNew = true;
      if (files.length || isOnlyThat || clashes.length) repositories.push({ repositoryId, files, ...(clashes.length && { clashes }), gaps, skippedHooks: await this.skippedHooks(repository), ...(notes.length && { notes }), message: await this.ownMessage(repository, commit, base) });
    }
    // A look of the engine at copies that are as the tests left them changes nothing of the card, so that keeps the work
    // it has: without what the tests wrote or took away.
    if (by !== 'engine' || !isAsTested) for (const { repositoryId, commit } of results) await this.keep(chat.id, repositoryId, resultName(turn.id), commit);
    return { repositories, isNew, isAsTested, leftOut, unsaid, branches, kept: others };
  }

  /** What the agent of a chat that Puffin runs by itself did, without what was in the copy before. */
  private async ownWork(repositoryId: string, top: string | null, tree: string, start: { repository: string; commit: string; id: string } | null, base: string, listed: Listed[]) {
    const repository = await this.repositoryOf(repositoryId);
    const find = finder(listed);
    // The start of a turn, and not how the chat began.
    const before = start && (await beforeIn(start.repository, start.commit));
    return ownWork(repository, top, tree, start && before && (await treeOf(start.repository, start.commit)), before, await treeOf(repository, base), (path) => find(path) !== undefined);
  }

  private async leftAlone(chat: Chat, { repositoryId, worktree: { top, folder } }: Mine, { left }: OwnWork, tree: string, base: string): Promise<string[]> {
    if (!left.length) return [];
    // Not a link that Puffin turned itself: that is as it is for the user.
    const repository = await this.repositoryOf(repositoryId);
    const [now, then] = await Promise.all([await this.withLinksBack(chat, repositoryId, tree, { base }), base].map((one) => entriesOf(repository, one))) as [Map<string, Entry>, Map<string, Entry>];
    const paths = left.filter((path) => !isSameEntry(now.get(path), then.get(path)));
    if (!paths.length) return [];
    return [visible(`Left out, because the agent did not change ${paths.length === 1 ? 'it: it was' : 'them: they were'} in the copy before it began: ${someOf(paths.map((path) => relative(folder, join(top, path))))}.`)];
  }

  /** Says which files of the user are not in a result because only the setup changed them. */
  private async leftToSetup(one: Mine, tree: string, ofAgent: string, base: string): Promise<string[]> {
    if (tree === ofAgent) return [];
    const { top, folder } = one.worktree;
    const known = await entriesOf(await this.repositoryOf(one.repositoryId), base);
    // Not what the setup made.
    const paths = (await this.changes(one, tree, ofAgent)).map(({ path }) => path).filter((path) => known.has(relative(top, join(folder, path))));
    if (!paths.length) return [];
    return [visible(`Left out, because only the setup changed ${paths.length === 1 ? 'it' : 'them'}: ${someOf(paths)}.`)];
  }

  /** Says which files in a result have what the setup changed: a file goes in as a whole, also when the agent renamed or copied it. */
  private async alsoOfSetup(chat: Chat, { repositoryId, worktree: { top, folder } }: Mine, base: string, result: string): Promise<string[]> {
    const [began, setup] = [`began-${chat.id}`, `setup-${chat.id}`].map((id) => this.store.checkpointIn(repositoryId, chat.id, id));
    if (!began || !setup || chat.byItself) return [];
    // The result is there, and a note about it is no reason to lose it.
    const { changed, copied, ofMade, swapped, isUnsure } = await withWorkOfSetup(setup.repository, { began: began.commit, setup: setup.commit, base, result }).catch((error: unknown) => {
      logFault('looking for what the setup changed in a result', error);
      return { changed: [], copied: [], ofMade: [], swapped: [], isUnsure: true };
    });
    const named = (paths: string[]) => someOf(paths.map((path) => relative(folder, join(top, path))));
    return [
      ...(changed.length ? [`With what the setup changed in ${changed.length === 1 ? 'it' : 'them'}, because the agent changed ${changed.length === 1 ? 'it' : 'them'} too: ${named(changed)}.`] : []),
      ...(copied.length ? [`With what the setup changed, because the agent made ${copied.length === 1 ? 'it' : 'them'} from a file that the setup had changed: ${named(copied)}.`] : []),
      ...(ofMade.length ? [`Made from ${ofMade.length === 1 ? 'a file' : 'files'} that only the setup had made: ${named(ofMade)}.`] : []),
      ...(swapped.length ? [`With what the setup did there, because the agent worked in the same place: ${named(swapped)}.`] : []),
      ...(isUnsure ? ['Puffin could not look at everything here, so other files can have what the setup changed too.'] : []),
    ].map((note) => visible(note));
  }

  /** Also files that clash and are now as the user has them: there is something to look at, and nothing changes in them. */
  private async withClashing({ repositoryId, worktree: { top, folder } }: Mine, files: ChangedFile[], clashes: string[], commit: string): Promise<ChangedFile[]> {
    const others = clashes.filter((path) => !files.some((file) => file.path === path));
    if (!others.length) return files;
    const repository = await this.repositoryOf(repositoryId);
    const added = await Promise.all(others.map(async (path): Promise<ChangedFile> => {
      const text = await git(repository, ['cat-file', 'blob', `${commit}:${relative(top, join(folder, path))}`], { isWhole: true }).catch(orElse(''));
      return { path, added: 0, removed: 0, change: 'changed', ...(isBinaryText(text) && { isBinary: true }) };
    }));
    return [...files, ...added].sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** Those that got commits in this turn and are not what the result is made of. */
  private async newBranches({ top, branch }: Worktree): Promise<string[]> {
    const before = this.began.get(top);
    if (!before) return []; // The engine was cut off in this turn.
    const found: string[] = [];
    for (const [name, { commit }] of await refsOf(top, 'refs/heads')) {
      if (name === `refs/heads/${branch}` || before.has(commit)) continue;
      const own = await git(top, ['rev-list', '--max-count=1', commit, ...[...before].map((one) => `^${one}`), '--not', '--remotes', 'HEAD']).catch(orElse(''));
      if (own) found.push(name.slice('refs/heads/'.length));
    }
    return found;
  }

  /** How the copy was before this turn. In a repository that came later, that is how it began. */
  private before(chat: Chat, repositoryId: string, turn: Turn) {
    const began = this.store.checkpointIn(repositoryId, chat.id, `began-${chat.id}`);
    return this.store.checkpointIn(repositoryId, chat.id, turn.id) ?? (began && began.createdAt >= turn.startedAt ? began : null);
  }

  private async skippedHooks(repository: string) {
    const found = await Promise.all(COMMIT_HOOKS.map(async (name) => ((await runsOwnHook(repository, name).catch(orElse(false))) ? [name] : [])));
    return found.flat();
  }

  /**
   * The commit of the user where this work began: where it parts from their branch as it is now. When they
   * rewrote that branch, it is the last one on which Puffin put the copy. An older one would make what
   * they took out look like work of the agent.
   */
  private async baseOf(chat: Chat, repositoryId: string, { target }: Worktree, head: string): Promise<string> {
    const repository = await this.repositoryOf(repositoryId);
    const there = await commitAt(repository, target ? `refs/heads/${target}` : 'HEAD');
    const parting = there && (await git(repository, ['merge-base', head, there]).catch(nullIfNone));
    const put = await Promise.all(this.store.checkpointsNamed(repositoryId, chat.id, `onto-${chat.id}`).map(async ({ commit }) => (await parentsOf(repository, commit))[0]!));
    for (const one of [...put, await this.firstOf(chat, repositoryId)]) {
      if (!one || !(await isAncestor(repository, one, head))) continue;
      return parting && !(await isAncestor(repository, parting, one)) ? parting : one;
    }
    return parting || head;
  }

  /** The commit that holds a result, and the one where its work began. */
  private async resultOf(chat: Chat, result: ResultItem, repositoryId: string) {
    const kept = this.store.checkpointIn(repositoryId, chat.id, resultName(result.turnId));
    if (!kept) throw new ProblemError('not-found', 'Puffin no longer has the files of this result.');
    const parents = await parentsOf(kept.repository, kept.commit);
    const base = (await parentsOf(kept.repository, parents[1]!))[0]!;
    return { ...kept, base };
  }

  async diff(chat: Chat, result: ResultItem, repositoryId: string, path: string): Promise<FileDiff> {
    const { folder, top } = this.mine(chat, repositoryId).worktree;
    const { repository, commit, base } = await this.resultOf(chat, result, repositoryId);
    return this.sidesOf(repository, relative(top, join(folder, path)), base, commit);
  }

  private async sidesOf(repository: string, name: string, base: string, commit: string): Promise<FileDiff> {
    const sides = [];
    for (const from of [base, commit]) {
      const place = `${from}:${name}`;
      const size = await git(repository, ['cat-file', '-s', place]).catch(() => null);
      if (size === null) sides.push(null);
      else if (Number(size) > LARGEST_DIFF) return { before: null, after: null, omitted: 'too-large' };
      else sides.push(await git(repository, ['cat-file', 'blob', place], { isWhole: true }));
    }
    if (sides.some((text) => text !== null && isBinaryText(text))) return { before: null, after: null, omitted: 'binary' };
    return { before: sides[0]!, after: sides[1]!, omitted: null };
  }

  set pullOf(ask: PullOf) {
    this.looks.pullOf = ask;
  }

  branches(chat: Chat, looks: boolean): Promise<BranchesOf[]> {
    return Promise.all(this.all(chat).map(async (one) => {
      const { repositoryId, worktree } = one;
      try {
        return await this.looks.list(chat, one, await this.repositoryOf(repositoryId), looks);
      } catch (error) {
        // It can be on a disk that is away. The others are still there.
        const problem = error instanceof GitError ? new ProblemError('folder-missing', `Puffin could not look at the branches of ${repositoryWith(this.store, repositoryId).name}. ${error.reason}`).problem : toProblem(error);
        return { repositoryId, hasRemote: false, target: worktree.target, branches: [], problem };
      }
    }));
  }

  pullsOf: PullsOf | undefined;

  oldBranches(repositoryId: string): Promise<OldBranches> {
    return oldBranches(this.cleaning(), repositoryId);
  }

  removeBranches(params: Params<'removeBranches'>, asked?: Asked): Promise<Result<'removeBranches'>> {
    return removeBranches(this.cleaning(), params, asked);
  }

  mergedBranch(repositoryId: string, branch: MergedBranch): ReturnType<Host['mergedBranch']> {
    return mergedBranch(this.cleaning(), repositoryId, branch);
  }

  private cleaning(): CleanUp {
    return { store: this.store, queue: this.queue, pullsOf: this.pullsOf, isHalfDone: (repositoryId, folder) => this.isHalfDoneIn(repositoryId, folder) };
  }

  private async isHalfDoneIn(repositoryId: string, folder: string) {
    for (const job of this.store.jobs()) {
      if (job.kind === 'accept' && job.takes.some((take) => take.repositoryId === repositoryId || take.repository === folder) && !(await isUntouched({ ...job, done: this.untoldOf(job) }))) return true;
    }
    return false;
  }

  async branchChanges(chat: Chat, repositoryId: string, branch: string): Promise<BranchChanges> {
    const { all, one, made, repository } = await this.branchIn(chat, repositoryId, branch);
    const commit = tipIn(all, branch, made);
    const { base, from } = await this.sinceItBegan(chat, repository, all, repositoryId, made, commit);
    return { base, commit, files: await this.changes(one, from, commit) };
  }

  async branchDiff(chat: Chat, { repositoryId, branch, commit, path }: BranchFile): Promise<FileDiff> {
    const { all, one, made, repository } = await this.branchIn(chat, repositoryId, branch);
    if (!(await commitAt(repository, commit)) || !(await isAncestor(repository, commit, tipIn(all, branch)))) throw new ProblemError('outdated', `${branch} changed since you looked.`, 'Look at its changes again.');
    const { from } = await this.sinceItBegan(chat, repository, all, repositoryId, made, commit);
    if (!(await this.changes(one, from, commit)).some((file) => file.path === path)) throw new ProblemError('not-found', `${visible(path)} is not in the changes of ${branch}.`);
    const { folder, top } = one.worktree;
    return this.sidesOf(repository, relative(top, join(folder, path)), from, commit);
  }

  private async branchIn(chat: Chat, repositoryId: string, branch: string) {
    const one = this.all(chat).find((it) => it.repositoryId === repositoryId);
    const made = one?.branches?.find(({ name }) => name === branch);
    if (!one || !made) throw notOfChat(branch);
    const repository = await this.repositoryOf(repositoryId);
    return { one, made, repository, all: await branchesIn(repository) };
  }

  private async sinceItBegan(chat: Chat, repository: string, all: Branches, repositoryId: string, { name, base }: ChatBranch, commit: string) {
    const on = base ?? all.trunk;
    if (on === null || on === name) throw new ProblemError('not-found', `Puffin does not know on which branch ${name} began, so it cannot show what it changes.`);
    const first = this.store.items(chat.id).flatMap((item) => (item.kind === 'result' ? item.repositories : [])).findLast((it) => it.repositoryId === repositoryId && it.accepted?.isNewBranch && it.accepted.branch === name)?.accepted;
    return { base: on, from: await beganAt(repository, all, name, commit, on, first?.commit ?? null) };
  }

  async getNewer(chat: Chat, repositoryId: string, branch: string): Promise<number> {
    const one = chat.repositories.find((it) => it.repositoryId === repositoryId);
    if (!one?.branches?.some(({ name }) => name === branch)) throw notOfChat(branch);
    const repository = await this.repositoryOf(repositoryId);
    return this.queue.run([repository], async () => {
      const all = await branchesIn(repository);
      const here = all.heads.get(branch)?.commit;
      if (!here) throw refusalOf(branch, { state: 'gone' })!;
      const place = this.looks.placeOf(repositoryId, all, branch);
      if (!place) throw new ProblemError('not-found', `${branch} is on no remote, so there is nothing to get.`);
      await checkOpenNowhere(repository, branch, GET_NEWER);
      const ref = `refs/puffin/newer/${chat.id}`;
      try {
        const there = await fetchTip(repository, place, ref, AbortSignal.timeout(LONGEST_FETCH));
        if (await isAncestor(repository, there, here)) return 0;
        if (!(await isAncestor(repository, here, there))) throw hasOther(branch);
        const count = Number(await git(repository, ['rev-list', '--count', there, `^${here}`]));
        // It looks again, because the network took its time.
        await moveForward(repository, branch, { from: here, to: there, note: 'puffin: newer commits of the remote', then: GET_NEWER });
        await git(repository, ['update-ref', '--no-deref', `refs/remotes/${place.remote}/${place.branch}`, there]).catch(() => {}); // As after a fetch. The next one does it too.
        return count;
      } finally {
        await git(repository, ['update-ref', '-d', ref]);
      }
    });
  }

  async stand(chat: Chat, places: BranchPlace[], decide: (to: Stands[]) => void): Promise<string[]> {
    await this.finishPut(chat);
    const puts: Put[] = [];
    const to: Stands[] = [];
    const buildsOn = new Set<string>();
    const result = this.store.lastItems(chat.id).findLast((item) => item.kind === 'result');
    for (const { repositoryId, branch } of places) {
      const one = this.all(chat).find((it) => it.repositoryId === repositoryId);
      if (!one) throw cannot('This chat has no copy of that repository yet. Nothing was changed.', 'Send a message first.');
      const { worktree } = one;
      const repository = await this.repositoryOf(repositoryId);
      const { name, head, onRemote, isAsPulled, onPull, asKnown } = await this.headFor(chat, one, repository, branch);
      const now = await this.keepAsItIs(chat, one, `stood-${chat.id}`);
      const open = now.clashes.filter(isOpen);
      if (open.length) throw stillClashing(open.map(({ path }) => relative(worktree.folder, join(worktree.top, path))));
      const [own] = await parentsOf(repository, now.commit);
      const isShown = result?.kind === 'result' && result.state === 'open' && result.repositories.some((it) => it.repositoryId === repositoryId);
      const base = isShown ? await this.beganAt(chat, repositoryId, worktree, now.commit, (await this.resultOf(chat, result, repositoryId)).base) : await this.baseOf(chat, repositoryId, worktree, own!);
      if (head === base && name === worktree.target) continue;
      const newer = await treeOf(repository, head);
      const tree = await this.belowNewer(chat, repositoryId, now.tree, await treeOf(repository, base), newer);
      const merged = await mergeFrom(repository, base, newer, tree);
      if (merged.sides.size) {
        buildsOn.add(worktree.target ?? 'the commit where it began');
        continue;
      }
      puts.push({ repositoryId, top: worktree.top, branch: worktree.branch, head, tree: merged.tree, isOnto: true, from: now.commit });
      to.push({ repositoryId, branch: name, ...(onRemote && { onRemote }), ...(isAsPulled && { isAsPulled }), ...(onPull && { onPull }), ...(asKnown && { asKnown }) });
    }
    if (buildsOn.size || !to.length) return [...buildsOn];
    this.decide(chat, puts, () => decide(to));
    return [];
  }

  /** The commit of a branch that the copy goes on from. Refused for one that Accept would refuse, so that nobody works there in vain. */
  private async headFor(chat: Chat, one: Mine, repository: string, asked: string | null): Promise<Omit<Stands, 'repositoryId' | 'branch'> & { name: string; head: string }> {
    const { repositoryId, branches: made = [], worktree } = one;
    const all = await branchesIn(repository);
    const name = asked ?? all.trunk;
    if (!name) throw cannot('Puffin does not know which branch is the default one here. Nothing was changed.', 'Choose a branch by its name.');
    const own = made.find((it) => it.name === name);
    const here = all.heads.get(name);
    // Also where one of them began: the chat can go back to where it was.
    if (!own && name !== all.trunk && !here?.isOpen && name !== worktree.target && !made.some(({ base }) => base === name)) throw new ProblemError('invalid', `${visible(name)} is not a branch of this chat, and not the one that is open in your folder. Nothing was changed.`, 'Choose another, or start a new chat for it.');
    if (own) {
      const now = await this.looks.stateOf(chat, repositoryId, repository, all, name, own, true);
      const refusal = refusalOf(name, now);
      if (refusal) throw refusal;
    }
    if (!here && own?.onPull) return this.headOnPull(chat, repositoryId, repository, name, own.onPull);
    if (!here) throw refusalOf(name, { state: 'gone' })!;
    // After a merge only the remote has it, until the user pulls. Without that, the merged work would seem to be missing.
    const place = placeOf(all, name);
    if (own || name !== all.trunk || !place) return { name, head: here.commit };
    const merged = await this.mergedOf(chat, repositoryId, repository, all, made, here.commit);
    if (!merged.length) return { name, head: here.commit };
    let asKnown = false;
    const tip = await this.tipThere(chat, repository, place, 'fetch').catch(async (error: unknown) => {
      if (!(error instanceof ProblemError) || error.problem.code !== 'github-unavailable') throw error;
      const known = trackingOf(all, place);
      const newest = known && !(await isAncestor(repository, known, here.commit)) ? known : here.commit;
      for (const one of merged) if (!(await hasWorkOf(repository, all, newest, one))) throw cannot(`Puffin could not reach the remote, and ${name} as this computer knows it does not have the merged work of ${one} yet. Nothing was changed.`, 'Look whether you are online, then try again.');
      asKnown = true;
      return newest;
    });
    if (await isAncestor(repository, tip, here.commit)) return { name, head: here.commit, asKnown };
    if (!(await isAncestor(repository, here.commit, tip))) throw refusalOf(name, { state: 'diverged' })!;
    return { name, head: tip, onRemote: tip, isAsPulled: isPulledByUser(all, name), asKnown };
  }

  /** The pull request that the chat began on. The user need not have its branch here, and then Accept makes it, as it did when the chat began. */
  private async headOnPull(chat: Chat, repositoryId: string, repository: string, branch: string, { number, remote }: NonNullable<ChatBranch['onPull']>) {
    const head = await this.tipThere(chat, repository, { remote, branch });
    // The user had it here, with work of this chat that was never pushed.
    const last = this.looks.newestAccepted(chat.id, repositoryId, branch);
    if (last && !(await isAncestor(repository, last.commit, head).catch(orElse(false)))) throw refusalOf(branch, { state: 'gone' })!;
    return { name: branch, head, onPull: { number, remote, branch, isPlaced: true } };
  }

  /** The newest commit of a branch on the remote. It is here after this, under no name: the copy is on it in a moment, and that is kept. */
  private async tipThere(chat: Chat, repository: string, place: RemoteBranch, from?: 'fetch'): Promise<string> {
    const ref = `refs/puffin/chats/${chat.id}`;
    const tip = await this.queue.run([repository], () => fetchTip(repository, place, ref, AbortSignal.timeout(LONGEST_FETCH), from));
    await git(repository, ['update-ref', '-d', ref]);
    return tip;
  }

  /** The branches of which the default branch got the work, where that can be on the remote only. The one on which the chat stands can be merged since the last look. */
  private async mergedOf(chat: Chat, repositoryId: string, repository: string, all: Branches, made: ChatBranch[], trunk: string): Promise<string[]> {
    const known = made.filter(({ pull }) => pull?.wasMerged).map(({ name }) => name);
    if (known.length) return known;
    const states = await Promise.all(made.map(async (one) => ({ name: one.name, ...(await this.looks.stateOf(chat, repositoryId, repository, all, one.name, one, true)) })));
    const isOnlyThere = async ({ name, pull, isMerged }: (typeof states)[number]) => pull?.state === 'merged' || (isMerged === true && !(await isAncestor(repository, all.heads.get(name)!.commit, trunk)));
    return (await Promise.all(states.map(async (one) => ((await isOnlyThere(one)) ? [one.name] : [])))).flat();
  }

  /** Refuses what would go into a branch of the chat that others moved on or that is done with, or would bring it along unsaid. Returns what the card has to say. */
  private async checkGoesOn(chat: Chat, repositoryId: string, repository: string, branch: string, base: string, newBranch: string | undefined, buildsOn: string[]): Promise<string | undefined> {
    const one = this.mine(chat, repositoryId);
    const made = one.branches?.find(({ name }) => name === branch);
    if (!made) return undefined;
    const now = await this.looks.stateOf(chat, repositoryId, repository, await branchesIn(repository), branch, made, true);
    // Accept makes the branch of a pull request here when the user does not have it.
    const isMadeHere = one.onPull?.branch === branch && newBranch === branch;
    const refusal = refusalOf(branch, isMadeHere ? { ...now, state: 'here' } : now, isMadeHere ? undefined : newBranch);
    if (refusal) throw refusal;
    if (isMadeHere && now.there && !(await isAncestor(repository, now.there, base).catch(orElse(false)))) throw cannot(`Pull request ${made.pull?.number ?? one.onPull!.number} got newer commits since this work began. Nothing was changed.`, `Get the branch first, for example with \`git fetch\` and \`git switch ${branch}\`, then accept again.`);
    if (newBranch && !isMadeHere && !buildsOn.includes(branch)) throw alsoHas(newBranch, branch);
    return now.problem ? `Puffin could not look whether ${branch} is still the same on the remote. ${now.problem.message} The work is only on this computer now.` : undefined;
  }

  async accept(chat: Chat, result: ResultItem, asked?: string, buildsOn: string[] = []) {
    const left = this.store.jobs().find((job) => job.kind === 'accept' && job.id === result.id);
    const newBranch = asked ?? (await this.branchOfPull(chat, result, left?.kind === 'accept' ? [...left.takes, ...(left.done ?? [])] : []));
    // Something is half done. The same again finishes it, unless the user went on from there.
    if (left?.kind === 'accept') {
      const states = await Promise.all(left.takes.map(stateOfTake));
      const places = await Promise.all(left.takes.map(async ({ repository, branch, from, to, isNewBranch }) => [isNewBranch ? null : from, to].includes(await commitAt(repository, `refs/heads/${branch}`))));
      // The engine can go down before the result says what is done.
      const isUntold = left.done?.some(({ repositoryId }) => !result.repositories.find((one) => one.repositoryId === repositoryId)?.accepted) ?? false;
      if (isUntold || (states.some((state) => state !== 'before') && places.every(Boolean))) {
        checkSame(left, result, newBranch);
        return this.goOn(left, chat, result);
      }
      await this.tidy(left);
    }
    const job = { ...(await this.planAccept(chat, result, newBranch, buildsOn)), ...(left?.kind === 'accept' && left.done && { done: left.done }) };
    this.store.putJob(job);
    return this.carryOut(job);
  }

  /** Whether the branch of the user lacks commits of the remote on which this work is made, such as those of their pull request. Those come in when the user pulls, and not along with the work. */
  private async isBeforePull(chat: Chat, repositoryId: string, there: string | null, base: string) {
    const { onPull, onRemote } = chat.repositories.find((one) => one.repositoryId === repositoryId)!;
    if (!there || there === base || (!onPull && !onRemote)) return false;
    const repository = await this.repositoryOf(repositoryId);
    // Anything else that the user took out of their branch is something that they rewrote.
    if (!onPull && !(await isAncestor(repository, base, onRemote!).catch(orElse(false)))) return false;
    return isAncestor(repository, there, base);
  }

  /** The user need not have the branch of their pull request on this computer. Then Accept makes it, with its commits. */
  private async branchOfPull(chat: Chat, { repositories: [one, ...others] }: ResultItem, begun: { branch: string; isNewBranch?: boolean }[]) {
    if (!one || others.length) return undefined;
    const { onPull, worktree } = chat.repositories.find(({ repositoryId }) => repositoryId === one.repositoryId)!;
    const branch = onPull?.branch;
    if (!branch || worktree?.target !== branch) return undefined;
    if (begun.length) return begun.some((it) => it.isNewBranch && it.branch === branch) ? branch : undefined;
    return (await commitAt(await this.repositoryOf(one.repositoryId), `refs/heads/${branch}`)) ? undefined : branch;
  }

  /** The agent may have worked on since it was broken off. `or` is for when its copy cannot be read now: what is in there is saved first. */
  private async goOn(left: Extract<Job, { kind: 'accept' }>, chat: Chat, result: ResultItem, or?: Put[]) {
    const puts = await Promise.all(left.takes.map(async ({ repositoryId, to }) => this.afterAccept(chat, repositoryId, (await this.resultOf(chat, result, repositoryId)).commit, to))).catch((error: unknown) => {
      if (!or) throw error;
      return or;
    });
    return this.carryOut({ ...left, puts });
  }

  /** The Accepts of a chat of which a part can be in a folder of the user, or is there and nobody heard so. Throws an AwayError when a repository is away. */
  private async halfDoneOf(chatId: string) {
    const found: Extract<Job, { kind: 'accept' }>[] = [];
    for (const job of this.store.jobs()) {
      if (job.kind !== 'accept' || job.chatId !== chatId) continue;
      if (!(await isUntouched({ ...job, done: this.untoldOf(job) }))) found.push(job);
      else if (!this.isKnown(job)) await this.dropUntouched(job).catch((error: unknown) => logFault('tidying after an Accept', error)); // The next start tries it again.
    }
    return found;
  }

  async checkFinished({ id }: Chat) {
    // When the chat went on since then, the new result has all of the work.
    if ((await this.halfDoneOf(id)).some((job) => this.isWaiting(job) || this.isKnown(job))) throw cannot('An Accept of this is not finished yet, so a part of it can be in your folder. Nothing was changed.', 'Accept it again. That finishes it.');
  }

  async finishAccepts({ id }: Chat): Promise<Recovered[]> {
    const found: Recovered[] = [];
    for (const job of await this.halfDoneOf(id)) {
      if (this.isWaiting(job)) found.push(await this.finishOne(job));
      else if (!this.isKnown(job)) found.push(...(await this.undoLeft(job)));
    }
    return found;
  }

  async knownNames({ repositories }: ResultItem): Promise<KnownNames[]> {
    return Promise.all(repositories.map(async ({ repositoryId }) => {
      const refs = await refsOf(await this.repositoryOf(repositoryId), 'refs/heads', 'refs/tags', 'refs/remotes');
      return knownFrom([...refs].map(([ref, { leadsTo }]) => [ref, leadsTo]));
    }));
  }

  private async finishOne(job: Extract<Job, { kind: 'accept' }>): Promise<Recovered> {
    const [chat, result] = [this.store.chat(job.chatId)!, this.store.item(job.id) as ResultItem];
    return { chatId: job.chatId, itemId: job.id, ...(await this.goOn(job, chat, result, job.puts)) };
  }

  /** Looks at all repositories before anything changes. */
  private async planAccept(chat: Chat, result: ResultItem, newBranch: string | undefined, buildsOn: string[]): Promise<Extract<Job, { kind: 'accept' }>> {
    const waiting = result.repositories.filter(({ accepted }) => !accepted);
    const parts = [];
    for (const { repositoryId } of waiting) {
      try {
        parts.push(await this.planOne(chat, result, repositoryId, newBranch, buildsOn));
      } catch (error) {
        if (!(error instanceof ProblemError) || result.repositories.length < 2) throw error;
        const { code, message, fix } = error.problem;
        throw new ProblemError(code, `${repositoryWith(this.store, repositoryId).name}: ${message}`, fix);
      }
    }
    return { kind: 'accept', id: result.id, chatId: chat.id, takes: parts.map(({ take }) => take), puts: parts.map(({ put }) => put), messages: Object.fromEntries(waiting.map(({ repositoryId, message }) => [repositoryId, message])) };
  }

  private async planOne(chat: Chat, result: ResultItem, repositoryId: string, newBranch: string | undefined, buildsOn: string[]) {
    const { worktree, access } = this.mine(chat, repositoryId);
    if (access === 'read') throw cannot('This chat may only read it now. Nothing was changed.', 'Allow changes in it, then accept again.');
    const { folder } = repositoryWith(this.store, repositoryId);
    const work = this.store.checkpointIn(repositoryId, chat.id, resultName(result.turnId));
    // Away, or another repository in its place: that one does not have this work.
    if (identityOf(folder) === null || (work && !(await commitAt(folder, work.commit)))) throw new AwayError(folder);
    const { commit, base } = await this.resultOf(chat, result, repositoryId);
    const { message, files, clashes = [] } = result.repositories.find((one) => one.repositoryId === repositoryId)!;
    // The commit counts, not the card.
    const open = (await clashesIn(await this.repositoryOf(repositoryId), commit)).filter(isOpen);
    if (open.length) throw stillClashing(open.map(({ path }) => relative(worktree.folder, join(worktree.top, path))));
    const repository = await this.repositoryOf(repositoryId);
    if (newBranch) await checkNewBranch(repository, newBranch);
    const branch = worktree.target ?? (await branchOf(repository));
    if (!branch && !newBranch) throw cannot('Your folder is on no branch, so Puffin does not know where this belongs. Nothing was changed.', 'Go to a branch, for example with `git switch main`, then accept again.');
    const about = branch ? await this.checkGoesOn(chat, repositoryId, repository, branch, base, newBranch, buildsOn) : undefined;
    // A new branch can also begin where this work began, such as after a pull request that was merged and whose branch is gone.
    const there = await commitAt(repository, `refs/heads/${branch}`);
    const isOlder = await this.isBeforePull(chat, repositoryId, there, base);
    if (isOlder && !newBranch) throw beforePull(branch!, !this.mine(chat, repositoryId).onPull);
    const from = isOlder ? base : (there ?? (newBranch ? base : null));
    if (!from) throw cannot(`The branch ${branch} is not there any more. Nothing was changed.`, `Accept into a new branch, or make it again, for example with \`git branch ${branch}\`.`);
    // After another message for the same commit the files are the same, and that is all that counts.
    const isSame = (await treeOf(repository, from)) === (await treeOf(repository, base));
    if (!isSame && !(await isAncestor(repository, base, from))) {
      if (newBranch) throw new ProblemError('outdated', `This work began on ${branch}, and ${branch} does not have all of those commits any more, for example because you moved it back. So a new branch from there would miss them. Nothing was changed.`, `Let Puffin put this work on ${branch} as it is now. Look at the result, then accept into the new branch again.`);
      throw new ProblemError('outdated', `${branch} was rewritten since this work began, for example by an amend, a rebase or a reset. Nothing was changed.`, 'Let Puffin put this work on the branch as it is now. Then look at the result again.');
    }
    const merged = await mergeFrom(repository, base, await treeOf(repository, from), await treeOf(repository, commit));
    const { tree } = merged;
    if (merged.sides.size) throw new ProblemError('conflict', `Newer commits on ${branch} ${await withLines(repository, merged) ? 'change the same lines' : 'clash with this work'}: ${namesOf([...merged.sides.keys()])}. Nothing was changed.`, 'Let the agent solve it, then accept the new result.');
    const shown = new Set(files.map(({ path }) => path).filter((path) => !clashes.includes(path)));
    const others = (await this.changes(this.mine(chat, repositoryId), await treeOf(repository, from), tree)).map(({ path }) => path).filter((path) => !shown.has(path));
    if (others.length) throw new ProblemError('outdated', `Because of newer commits on ${branch}, this would also change what the result does not show: ${namesOf(others)}. Nothing was changed.`, 'Let Puffin put this work on the branch as it is now. Then look at the result again.');
    const to = tree === (await treeOf(repository, from)) ? from : await commitAsUser(repository, tree, from, message || chat.title);
    const take = { repositoryId, repository, branch: newBranch ?? branch!, isNewBranch: newBranch !== undefined, from, to, newer: isSame ? 0 : Number(await git(repository, ['rev-list', '--count', `${base}..${from}`])) };
    const at = await checkTake(take);
    const kept = keptPlaceOf(this.keptHome, repository) ?? undefined;
    return { take: { ...take, at, kept, of: result.id, ...(newBranch && { base: branch }), ...(about && { about }) }, put: await this.afterAccept(chat, repositoryId, commit, to) };
  }

  /** When the agent itself made one commit for all of it. */
  private async ownMessage(repository: string, result: string, base: string): Promise<string | null> {
    const [head] = await parentsOf(repository, result);
    const own = (await git(repository, ['rev-list', '--no-merges', `${base}..${head}`])).split('\n').filter(Boolean);
    const isAll = head !== undefined && (await treeOf(repository, head)) === (await treeOf(repository, result));
    if (own.length === 1 && isAll) return (await git(repository, ['log', '-1', '--format=%B', own[0]!])).trim() || null;
    return null;
  }

  /** The copy goes on from the new commit. What was changed in it since the result was made stays in it, and can clash with newer commits, as when it is brought up to date. */
  private async afterAccept(chat: Chat, repositoryId: string, result: string, head: string): Promise<Put> {
    const one = this.mine(chat, repositoryId);
    const { top, branch } = one.worktree;
    const repository = await this.repositoryOf(repositoryId);
    const put: Put = { repositoryId, top, branch, head, tree: await treeOf(repository, head), isOnto: true };
    if (!this.hasWork(one.worktree) && !this.store.checkpointIn(repositoryId, chat.id)) return put;
    const now = await this.keepAsItIs(chat, one, `accept-${result.slice(0, 20)}`);
    put.from = now.commit;
    const accepted = await treeOf(repository, result);
    if (now.tree === accepted) return put;
    const tree = await this.belowNewer(chat, repositoryId, now.tree, accepted, put.tree);
    return { ...put, ...(await clashesOf(repository, await mergeFrom(repository, result, put.tree, tree), inNewCopy(now.clashes))) };
  }

  private carryOut(job: Extract<Job, { kind: 'accept' }>) {
    return this.queue.run(job.takes.map(({ repository }) => repository), () => this.takeAll(job));
  }

  /** Does all takes, or none. Then the copies follow. */
  private async takeAll(job: Extract<Job, { kind: 'accept' }>): Promise<{ accepted: Accepted[]; problem: Problem | null }> {
    const saved = new Map(job.takes.map(({ repositoryId }): [string, Saved[]] => [repositoryId, []]));
    const savedIn = ({ repositoryId }: { repositoryId: string }) => saved.get(repositoryId)!;
    let failed: { error: unknown } | null = null;
    for (const take of job.takes) {
      // With the rights of what it takes away: another try may have to undo it.
      failed = await doTake(take, savedIn(take), () => this.store.putJob(job)).then(() => null, (error: unknown) => ({ error }));
      if (failed) break;
    }
    if (!failed) return { accepted: await this.keepDone(job, job.takes, saved), problem: null };
    // None then, also not of those that an earlier try left half done. Whatever happens to one, all get their turn.
    const done: typeof job.takes = [];
    let stuckIn: string | null = null;
    let isLater = false;
    const leftOut: string[] = [];
    for (const take of job.takes.toReversed()) {
      const state = await stateOfTake(take).catch(() => null);
      if (state === null) {
        isLater = true; // It is away. The job stays, so that this is finished when it is back.
        continue;
      }
      if (state === 'before' || (await works(doTake(undoing(take), savedIn(take))))) continue;
      // It can be done although the next one did not work, such as with a full disk.
      if ((await works(doTake(take, savedIn(take)))) || (await stateOfTake(take).catch(() => null)) === 'done') {
        if (await isLeftOut(take).catch(() => false)) leftOut.push(take.branch);
        else done.unshift(take);
      } else if (take.isNewBranch) isLater = true; // Nothing of it is in a folder, and only the same can finish it.
      else {
        const isLeft = await leaveAsChanges(take, savedIn(take)).catch((error: unknown) => (logFault('bringing a branch back', error), true));
        if (isLeft) stuckIn = repositoryWith(this.store, take.repositoryId).folder;
      }
    }
    const problem = failed.error instanceof TornError ? failed.error.problem : failed.error;
    if (!stuckIn && !done.length && !job.done?.length) {
      if (!isLater) this.store.removeJob(job.id);
      throw withSaved(leftOut.length ? leftOutBy(problem, leftOut) : problem, [...saved.values()].flat());
    }
    const accepted = await this.keepDone(job, done, saved);
    const others = job.takes.filter((take) => !done.includes(take)).flatMap(savedIn);
    return { accepted, problem: withSaved(new ProblemError(...halfDone(problem, accepted.map(({ repositoryId }) => repositoryWith(this.store, repositoryId).name), stuckIn)), others).problem };
  }

  /** The copies of what is accepted follow it. What is not, stays in the job for the next try. */
  private async keepDone(job: Extract<Job, { kind: 'accept' }>, takes: typeof job.takes, saved: Map<string, Saved[]>): Promise<Accepted[]> {
    const isIn = ({ repositoryId }: { repositoryId: string }) => takes.some((one) => one.repositoryId === repositoryId);
    const now = await Promise.all(takes.map(async ({ repositoryId, repository, branch, from, to, newer, isNewBranch, base, about }): Promise<Accepted> => ({ ...(base !== undefined && { base }), ...(isNewBranch && to !== from && { first: to }), ...(about && { note: about }), repositoryId, commit: to, branch, isNewBranch, newer, isElsewhere: !isNewBranch && (await isOnOther(repository, branch, to).catch(() => false)), saved: saved.get(repositoryId)!, clashing: (job.puts.find((one) => one.repositoryId === repositoryId)?.clashes ?? []).filter(isOpen).map(({ path }) => path) })));
    const done = [...(job.done ?? []), ...now];
    const late = { kind: 'late' as const, id: `late-${job.id}`, itemId: job.id, places: takes.filter(({ isNewBranch }) => !isNewBranch).map(({ repositoryId, repository, branch }) => ({ repositoryId, repository, branch })) };
    const after = { kind: 'put' as const, id: `after-${job.id}`, chatId: job.chatId, puts: job.puts.filter(isIn) };
    this.store.write(() => {
      if (after.puts.length) this.store.putJob(after);
      if (late.places.length) this.store.putJob(late);
      // What the chat does next belongs on the branch that it made.
      const chat = this.store.chat(job.chatId);
      if (chat && now.some(({ isNewBranch }) => isNewBranch)) this.store.putChat(afterNewBranch(chat, now));
      this.store.putJob({ ...job, takes: job.takes.filter((one) => !isIn(one)), puts: job.puts.filter((one) => !isIn(one)), done });
    });
    if (after.puts.length) await this.putAll(after).catch((error: unknown) => logFault('bringing a copy up to date', error)); // What needs the copy next does it.
    return done;
  }

  async lateSaves(itemId: string, tell: TellSaved) {
    const job = this.store.jobs().find((one) => one.kind === 'late' && one.itemId === itemId);
    if (job?.kind !== 'late') return;
    return this.queue.run(job.places.map(({ repository }) => repository), async () => {
      for (const { repositoryId, repository, branch } of job.places) {
        await lateSaves(repository, branch, keptPlaceOf(this.keptHome, repository), (saved) => {
          if (saved.length && this.store.isOpen) tell(itemId, repositoryId, saved);
        });
      }
      this.store.removeJob(job.id);
    });
  }

  async finishPut(chat: Chat) {
    const saved: Saved[] = [];
    await this.finishJoins(chat.id);
    for (const job of this.store.jobs()) if (job.kind === 'put' && job.chatId === chat.id) saved.push(...(await this.putAll(job)));
    return saved;
  }

  /** The point of no return. What the chat becomes is stored in one step with what the copies become. */
  private decide(chat: Chat, puts: Put[], records: () => void) {
    this.store.write(() => {
      if (puts.length) this.store.putJob({ kind: 'put', id: `put-${chat.id}`, chatId: chat.id, puts });
      records();
    });
  }

  /** Can be done again after it was broken off anywhere. Returns what someone changed in the copies in the meantime. */
  private async putAll(job: Extract<Job, { kind: 'put' }>): Promise<Saved[]> {
    const saved: Saved[] = [];
    for (const put of job.puts) saved.push(...(await this.putOne(job.chatId, put, true)));
    this.store.removeJob(job.id);
    return saved;
  }

  /** Before it puts something else in a copy, it saves what someone changed there. */
  private async putOne(chatId: string, { repositoryId, top, clashes = [], bases = [], states = [], gone = [], from, dropped, ...put }: Put & Partial<TeamPut>, mayHaveOthers = from !== undefined): Promise<Saved[]> {
    let saved: Saved[] = [];
    const repository = await this.repositoryOf(repositoryId);
    const last = this.store.checkpointIn(repositoryId, chatId);
    const known = last ? await clashesIn(last.repository, last.commit) : [];
    const commit = await hiddenCommit(repository, put.tree, [put.head], withClashes('Puffin', withSolved(clashes, known)));
    const chat = this.store.chat(chatId);
    const one = chat && this.all(chat).find((mine) => mine.repositoryId === repositoryId);
    // One that is gone gets this when it is made again, for the next message.
    if (one && this.hasWork(one.worktree)) {
      await this.mend(chat, one);
      await bring(repository, top, [commit, ...(from ? [from] : []), ...(dropped ? [dropped] : [])]);
      if (mayHaveOthers) {
        const [now, ...known] = await Promise.all([(await capture(top)).tree, put.tree, ...(await Promise.all((dropped ?? from ? [dropped ?? from!] : []).map((id) => treeOf(top, id))))].map((tree) => this.withLinksBack(chat, repositoryId, tree, { base: put.head, others: true, at: top })));
        saved = await this.saveFiles(chat, one, top, now!, known, dropped && 'What an agent of a team did for a task that was dropped.');
      }
      const both = dropped ? clashes.filter((clash) => isOpen(clash) && clash.isOfDropped).map(({ path }) => path) : [];
      if (dropped) this.tellKept(chat, saved, 'They were for a task that your agent dropped', 'Keep what was done for the dropped task');
      else this.tellKept(chat, saved, `${this.someone(chat)} changed them in the copy before Puffin put its files there`);
      if (both.length) this.tell(chat, 'Leave work of the dropped task in the copy', `Other work changed the same lines, so Puffin could not tell them apart in ${namesOf(both)}. Both are there now, and the agent hears of it.`);
      await putWorktree(top, put);
      await turnTracked(top, await this.placesOf(chat), put.tree);
    }
    if (put.isOnto) await this.keep(chatId, repositoryId, `onto-${chatId}-${put.head.slice(0, 20)}`, commit);
    for (const id of bases) await this.keep(chatId, repositoryId, id, put.head);
    for (const id of states) await this.keep(chatId, repositoryId, id, commit);
    // The last one that is kept says how the copy is.
    await this.keep(chatId, repositoryId, `now-${chatId}`, commit);
    for (const id of gone) await this.forget(chatId, repositoryId, id);
    return saved;
  }

  // ---- The work of a team ----
  //
  // The lead's copy always has whole tasks. Under `team-<worker>` lies what the lead had when a worker last got
  // it. So what the worker itself did is the difference with that, and the same work is never merged twice.
  // Links into the project lead into the copy of each agent, so what goes from one to another has them as the user has.

  async startTask(worker: Chat, lead: Chat, task: Task | null, dropped: string[]) {
    await this.finishJoins(worker.id);
    const puts: TeamPut[] = [];
    for (const one of this.shared(worker, lead)) {
      const { repositoryId } = one;
      const begun = task && `task-${task.id}`;
      if (worker.lead!.isReviewer) {
        if (begun) puts.push(await this.withWorkOfLead(worker, one, lead, 'instead').then(({ put }) => ({ ...put, bases: [...put.bases!, begun] })));
        continue;
      }
      const parts = this.partsOf(worker, repositoryId);
      const hasBegun = !begun || this.store.checkpointIn(repositoryId, worker.id, begun) !== null;
      const hasDropped = parts.some((part) => dropped.includes(part.taskId));
      if (hasBegun && !hasDropped && (!parts.length || parts.at(-1)!.taskId === (task?.id ?? NO_TASK))) continue;
      // It goes back to a task that it had before, with everything that is there.
      const { put, own } = await this.withWorkOfLead(worker, one, lead, hasBegun && !hasDropped ? 'own' : 'merged', dropped);
      const { states } = await this.nextPart(worker, repositoryId, task, own, put);
      puts.push({ ...put, bases: [...put.bases!, ...(begun && !hasBegun ? [begun] : [])], states });
    }
    await this.join({ kind: 'join', id: `bring-${worker.id}`, puts });
    return puts.flatMap((put) => (put.dropped ? this.openPaths(worker, put, true) : []));
  }

  // The copy of a worker is for one task at a time, and one can come back while it is at the next. So for each
  // part of its work there is how the copy was when that began, on what the lead had, and how it was left.

  private partsOf(worker: Chat, repositoryId: string): Part[] {
    const [began, left] = ['work', 'left'].map((what) => this.store.checkpointsNamed(repositoryId, worker.id, `${what}-${worker.id}-`)) as [ReturnType<Store['checkpointsNamed']>, ReturnType<Store['checkpointsNamed']>];
    return began.map(({ id, commit }) => {
      const [, name, number, taskId] = /^work-(.*-(\d+)_(.+))$/.exec(id)!;
      return { name: name!, number: Number(number), taskId: taskId!, began: commit, left: left.find((one) => one.id === `left-${name}`)?.commit ?? null };
    }).sort((a, b) => a.number - b.number);
  }

  /** Ends the part that goes on now, with its files as they are, and gives the name for the next. */
  private async nextPart(worker: Chat, repositoryId: string, task: Task | null, own: string, { from }: TeamPut): Promise<{ states: string[] }> {
    const last = this.partsOf(worker, repositoryId).at(-1);
    if (last) {
      const repository = await this.repositoryOf(repositoryId);
      await this.keep(worker.id, repositoryId, `left-${last.name}`, await hiddenCommit(repository, own, await parentsOf(repository, from!), withClashes('Puffin: before another task', await clashesIn(repository, from!))));
    }
    return { states: [`work-${worker.id}-${(last?.number ?? 0) + 1}_${task?.id ?? NO_TASK}`] };
  }

  /**
   * The copy of a worker as if it never had the dropped tasks: how it was before the first of them, and then each
   * part of its other work since, on what the lead had for that. Null when it has nothing of them.
   */
  private async withoutDropped(worker: Chat, repositoryId: string, own: string, dropped: string[]) {
    const parts = this.partsOf(worker, repositoryId);
    const first = parts.findIndex(({ taskId }) => dropped.includes(taskId));
    if (first < 0) return null;
    const repository = await this.repositoryOf(repositoryId);
    const leadOf = async ({ began }: Part) => treeOf(repository, (await parentsOf(repository, began)).at(-1)!);
    let lead = await leadOf(parts[first]!);
    let now = { tree: await treeOf(repository, parts[first]!.began), clashes: inNewCopy(await clashesIn(repository, parts[first]!.began)) };
    const add = async (from: string, to: string) => {
      if (from === to) return;
      const merged = await mergeFrom(repository, from, now.tree, to);
      const { tree, clashes } = await clashesOf(repository, merged, now.clashes);
      const known = new Set(now.clashes.map(({ path }) => path));
      const isNew = ({ path }: Clash) => merged.sides.has(path) || !known.has(path);
      now = { tree, clashes: await stillOpen(repository, tree, clashes.map((clash) => (isNew(clash) ? { ...clash, isOfDropped: true } : clash))) };
    };
    for (const part of parts.slice(first)) {
      const theirs = await leadOf(part);
      await add(lead, theirs);
      lead = theirs;
      // The last one goes on, whatever was kept for a next that never came.
      if (!dropped.includes(part.taskId)) await add(await treeOf(repository, part.began), part === parts.at(-1) ? own : await treeOf(repository, part.left!));
    }
    const gone = parts.filter(({ taskId }) => dropped.includes(taskId)).flatMap(({ name, taskId }) => [`work-${name}`, `left-${name}`, `task-${taskId}`]);
    return { ...now, lead, gone: [...new Set(gone)] };
  }

  private openPaths(worker: Chat, { repositoryId, clashes = [] }: TeamPut, isOfDropped = false): string[] {
    const { top } = this.mine(worker, repositoryId).worktree;
    return clashes.filter((clash) => isOpen(clash) && (!isOfDropped || clash.isOfDropped)).map(({ path }) => relative(worker.repositories[0]!.worktree!.folder, join(top, path)));
  }

  async withoutTask(worker: Chat, lead: Chat, task: Task) {
    await this.finishJoins(worker.id); // Keeps what changed in the test before this one.
    await this.afterTests(worker, task, true);
    for (const { repositoryId, worktree: { top, branch } } of this.shared(worker, lead)) {
      const { repository, commit } = this.store.checkpointIn(repositoryId, worker.id, `team-${worker.id}`)!;
      await putWorktree(top, { branch, head: commit, tree: await treeOf(repository, commit) });
      await turnTracked(top, await this.placesOf(worker), commit);
    }
  }

  async bringUp(worker: Chat, lead: Chat, task: Task, isRight: boolean, dropped: string[]) {
    const clashes: string[] = [];
    const ofDropped: string[] = [];
    const changes: Task['changes'] = [];
    const puts: TeamPut[] = [];
    for (const one of this.shared(worker, lead)) {
      const { repositoryId } = one;
      const { put, base, isNews, own } = await this.withWorkOfLead(worker, one, lead, isRight ? 'right' : 'merged', dropped);
      clashes.push(...this.openPaths(worker, put));
      ofDropped.push(...this.openPaths(worker, put, true));
      const files = await this.changes(one, base, put.tree);
      if (files.length) changes.push({ repositoryId, files });
      const repository = await this.repositoryOf(repositoryId);
      await this.keep(worker.id, repositoryId, handedIn(task), await hiddenCommit(repository, put.tree, [put.head], withClashes('Puffin: a task that was handed in', put.clashes!)));
      if (isNews) puts.push({ ...put, ...(await this.nextPart(worker, repositoryId, task, own, put)) });
    }
    if (puts.length) await this.join({ kind: 'join', id: `bring-${worker.id}`, puts });
    return { clashes, ofDropped, changes };
  }

  async beforeTests(worker: Chat, task: Task) {
    await this.afterTests(worker, task);
    await this.finishJoins(worker.id); // What someone changed since it was handed in is kept, and the tests get exactly the task.
    await this.afterTests(worker, task);
  }

  /** The copy becomes what was handed in again. What else is in it then, of the tests or of someone, is kept. With `isWithout` the tests run without the task. */
  private async afterTests(worker: Chat, task: Task, isWithout = false) {
    const puts: TeamPut[] = [];
    for (const { repositoryId, worktree: { top, branch } } of this.all(worker)) {
      const handed = this.store.checkpointIn(repositoryId, worker.id, handedIn(task));
      if (!handed) continue;
      const [head] = await parentsOf(handed.repository, handed.commit);
      puts.push({ chatId: worker.id, repositoryId, top, branch, head: head!, tree: await treeOf(handed.repository, handed.commit), from: isWithout ? this.store.checkpointIn(repositoryId, worker.id, `team-${worker.id}`)?.commit : handed.commit });
    }
    // Not done now, but by the first who needs these copies.
    this.store.putJob({ kind: 'join', id: `tested-${worker.id}`, puts });
  }

  async takeIn(lead: Chat, worker: Chat, task: Task): Promise<{ isTaken: boolean; changed: string[] }> {
    await this.finishJoins(worker.id);
    const puts: TeamPut[] = [];
    let isTaken = true;
    const changed: string[] = [];
    for (const one of this.shared(worker, lead)) {
      const { repositoryId, worktree } = one;
      const repository = await this.repositoryOf(repositoryId);
      const own = this.mine(lead, repositoryId);
      // Kept, so that the next `bringUp` sees it when it is something else.
      const here = this.hasWork(own.worktree) && (await this.keepNow(lead, own, `state-${lead.id}`));
      const now = here ? { ...here, tree: await this.sharedTree(lead, repositoryId, here.commit) } : await this.stateOf(lead, repositoryId);
      const [seen, handed] = [`team-${worker.id}`, handedIn(task)].map((id) => this.store.checkpointIn(repositoryId, worker.id, id));
      if (!seen || !handed || now.tree !== (await treeOf(repository, seen.commit))) {
        isTaken = false;
        if (seen) changed.push(...(await this.changes(own, await treeOf(repository, seen.commit), now.tree)).map(({ path }) => path));
        continue;
      }
      const tree = await treeOf(repository, handed.commit);
      if (tree === now.tree) continue;
      const [head] = await parentsOf(repository, now.commit);
      puts.push(
        { chatId: lead.id, repositoryId, top: own.worktree.top, branch: own.worktree.branch, head: head!, tree, clashes: await stillOpen(repository, tree, inNewCopy(now.clashes)), from: now.commit },
        { chatId: worker.id, repositoryId, top: worktree.top, branch: worktree.branch, head: await hiddenCommit(repository, tree, [head!], OF_TEAM), tree, bases: [`team-${worker.id}`], from: handed.commit },
      );
    }
    if (isTaken) await this.join({ kind: 'join', id: `take-${task.id}`, taskId: task.id, puts });
    return { isTaken, changed };
  }

  async taskDiff(worker: Chat, task: Task, repositoryId: string, path: string): Promise<FileDiff> {
    const { folder, top } = this.mine(worker, repositoryId).worktree;
    // After a review it was handed in again, and each time has only what was new then.
    for (let round = roundsOf(task); round >= 0; round--) {
      const kept = this.store.checkpointIn(repositoryId, worker.id, handedIn(task, round));
      if (!kept) continue;
      const base = (await parentsOf(kept.repository, kept.commit))[0]!;
      const name = relative(top, join(folder, path));
      const [before, after] = await Promise.all([base, kept.commit].map((from) => git(kept.repository, ['rev-parse', '--verify', '--quiet', `${from}:${name}`]).catch(() => null)));
      if (before !== after) return this.sidesOf(kept.repository, name, base, kept.commit);
    }
    throw new ProblemError('not-found', 'Puffin no longer has the files of this task.');
  }

  /** The repositories of a worker in which the team can change something. */
  private shared(worker: Chat, lead: Chat): Mine[] {
    return this.all(worker).filter(({ repositoryId }) => this.all(lead).some((one) => one.repositoryId === repositoryId && one.access === 'change'));
  }

  /** How the copy of a chat was when no agent worked in it, the last time that somebody looked. */
  private async stateOf(chat: Chat, repositoryId: string) {
    const ids = [`now-${chat.id}`, `state-${chat.id}`, `ended-${chat.id}`, this.store.lastTurn(chat.id)?.id ?? ''];
    const [last] = ids.flatMap((id) => this.store.checkpointIn(repositoryId, chat.id, id) ?? []).sort((a, b) => b.createdAt - a.createdAt);
    if (!last) throw new ProblemError('not-found', 'Your agent has no copy of its own any more.', 'Write to it, then choose Continue.');
    return { commit: last.commit, tree: await this.sharedTree(chat, repositoryId, last.commit), clashes: await clashesIn(last.repository, last.commit) };
  }

  /** What a copy had, with the links into it as the user has them. */
  private async sharedTree(chat: Chat, repositoryId: string, commit: string): Promise<string> {
    const repository = await this.repositoryOf(repositoryId);
    return this.withLinksBack(chat, repositoryId, await treeOf(repository, commit), { base: (await parentsOf(repository, commit))[0]!, others: true });
  }

  /** What a copy of a worker becomes with all that the lead has: its own work merged into it, or only that. With `own` it stays as it is. */
  private async withWorkOfLead(worker: Chat, one: Mine, lead: Chat, how: 'merged' | 'right' | 'instead' | 'own', dropped: string[] = []): Promise<{ put: TeamPut; base: string; isNews: boolean; own: string }> {
    const { repositoryId, worktree: { top, branch } } = one;
    const repository = await this.repositoryOf(repositoryId);
    let now = await this.keepNow(worker, one, `state-${worker.id}`, { isRight: how === 'right' });
    // Until it got anything, it only has what the user had, and what the setup command made of that.
    const seen = [`team-${worker.id}`, `setup-${worker.id}`, `began-${worker.id}`].flatMap((id) => this.store.checkpointIn(repositoryId, worker.id, id) ?? [])[0]!;
    if (await this.tellLead(lead, worker, one, now.tree, await treeOf(repository, seen.commit))) now = await this.keepNow(worker, one, `state-${worker.id}`, { isRight: how === 'right' });
    const own = await this.sharedTree(worker, repositoryId, now.commit);
    const put = { chatId: worker.id, repositoryId, top, branch, from: now.commit };
    if (how === 'own') return { put: { ...put, head: seen.commit, tree: own, clashes: inNewCopy(now.clashes), bases: [] }, base: own, isNews: false, own };
    const theirs = await this.stateOf(lead, repositoryId);
    const without = await this.withoutDropped(worker, repositoryId, own, dropped);
    const work = without ?? { tree: own, clashes: now.clashes, lead: await this.sharedTree(worker, repositoryId, seen.commit) };
    const isNews = without !== null || !seen.id.startsWith('team-') || (await treeOf(repository, seen.commit)) !== theirs.tree;
    const [headOfLead] = await parentsOf(repository, theirs.commit);
    const head = isNews ? await hiddenCommit(repository, theirs.tree, [headOfLead!], OF_TEAM) : seen.commit;
    const next = how === 'instead' ? { tree: theirs.tree, clashes: [] }
      : isNews ? await clashesOf(repository, await mergeFrom(repository, work.lead, theirs.tree, work.tree), inNewCopy(work.clashes))
      : { tree: own, clashes: now.clashes };
    const clean = without && { dropped: await hiddenCommit(repository, without.tree, []), gone: without.gone };
    return { put: { ...put, head, ...next, bases: [`team-${worker.id}`], ...clean }, base: theirs.tree, isNews, own };
  }

  /**
   * What was in the copy of a worker before it began and that it changed or moved, comes to the lead under a name that
   * nobody knows there. So the lead hears it, for the card. A folder with a new name stays with the worker, as one with
   * its own name does. Returns whether there is such a folder.
   */
  private async tellLead(lead: Chat, worker: Chat, { repositoryId, worktree }: Mine, tree: string, base: string): Promise<boolean> {
    const { top } = worktree;
    const { repository, commit, listed } = await this.listedOf(worker, repositoryId, worktree);
    const large = await this.large(worker, repositoryId);
    const { left, changed } = await withoutListed(repository, top, { tree, base, known: [] }, listed, { elsewhere: await this.elsewhere(worker, repositoryId), large, walked: walkTheirs(large, this.walked.get(worker.id)), numbers: this.numbers.get(worker.id)?.get(top) });
    if (changed.length) {
      const ofLead = await this.listedOf(lead, repositoryId, this.mine(lead, repositoryId).worktree);
      const has = finder(ofLead.listed);
      // No file has this number, so there it always counts as changed. The copy of the lead can have another version of what a worker copied.
      const now = await entriesOf(repository, tree);
      const added = changed.filter(({ path }) => !has(path) || has(path)!.like).map(({ path, of, source, like }): Listed => ({ path, of, ...(source !== undefined && { source }), number: -1, ...(like !== undefined && { like: { path: like, oid: now.get(path)!.oid } }) }));
      const next = [...ofLead.listed.filter(({ path }) => !added.some((one) => one.path === path)), ...added];
      if (ofLead.commit && !isDeepStrictEqual(next, ofLead.listed)) await this.keepListed(lead, repositoryId, ofLead.repository, ofLead.commit, next);
    }
    const has = finder(listed);
    const moved = await Promise.all(left.filter(({ path }) => path.endsWith('/') && !has(path)).map(async (one) => ({ ...one, number: disk.idOf(await lstat(join(top, one.path.slice(0, -1)))) })));
    if (moved.length) {
      const names = moved.map(({ path }) => nameIn(worktree, path));
      const [it, these] = moved.length === 1 ? ['it', 'this folder'] : ['them', 'these folders'];
      this.tell(lead, `Leave a folder of ${worker.title} in its copy`, `What was in ${these} before ${worker.title} began stays out of the result, and so does what ${worker.title} made in ${it}: ${someOf(names)}. Ask for its own files in another place when you want them.`);
    }
    if (moved.length && commit) await this.keepListed(worker, repositoryId, repository, commit, [...listed, ...moved]);
    return moved.length > 0;
  }

  private async join(job: Extract<Job, { kind: 'join' }>) {
    this.store.putJob(job);
    for (const put of job.puts) await this.putOne(put.chatId, put);
    if (job.taskId) this.store.putJob({ ...job, isDone: true });
    else this.store.removeJob(job.id);
  }

  /** What broke off halfway in the copies of this chat, before anyone looks at them or works in them. */
  async finishJoins(chatId: string) {
    for (const job of this.store.jobs()) if (job.kind === 'join' && !job.isDone && job.puts.some((put) => put.chatId === chatId)) await this.join(job);
  }

  async update(chat: Chat, decide: () => void) {
    await this.finishPut(chat);
    const puts: Put[] = [];
    const open: { path: string; hasMarkers: boolean }[] = [];
    const gone: string[] = [];
    let isBehind = false;
    const result = this.store.lastItems(chat.id).findLast((item) => item.kind === 'result' && item.state === 'open') as ResultItem;
    for (const { repositoryId } of result.repositories) {
      const { worktree } = this.mine(chat, repositoryId);
      const { target, top, branch } = worktree;
      const repository = await this.repositoryOf(repositoryId);
      const name = target ?? (await branchOf(repository));
      const head = name && (await commitAt(repository, `refs/heads/${name}`));
      if (!head) {
        gone.push(name ?? repositoryWith(this.store, repositoryId).name);
        continue;
      }
      const now = await this.keepAsItIs(chat, this.mine(chat, repositoryId), `update-${result.id}`);
      const { base: shown } = await this.resultOf(chat, result, repositoryId);
      if (await this.isBeforePull(chat, repositoryId, head, shown)) throw beforePull(name, !this.mine(chat, repositoryId).onPull);
      isBehind ||= head !== shown;
      const base = await this.beganAt(chat, repositoryId, worktree, now.commit, shown);
      let clashes = now.clashes.filter(isOpen);
      if (head !== base) {
        const newer = await treeOf(repository, head);
        const tree = await this.belowNewer(chat, repositoryId, now.tree, await treeOf(repository, base), newer);
        const put = await clashesOf(repository, await mergeFrom(repository, base, newer, tree), inNewCopy(now.clashes));
        puts.push({ repositoryId, top, branch, head, ...put, isOnto: true, from: now.commit });
        clashes = put.clashes;
      }
      open.push(...clashes.map(({ path, markers }) => ({ path: relative(chat.repositories[0]!.worktree!.folder, join(top, path)), hasMarkers: markers.length > 0 })));
    }
    if (!isBehind && !open.length && gone.length) throw cannot(`There is no branch to put this work on: ${gone.join(' and ')}. Nothing was changed.`, 'Make the branch again, or accept into a new branch.');
    if (!isBehind && !open.length) throw new ProblemError('invalid', 'This work is on your branch as it is now already.', 'Accept the result.');
    this.decide(chat, puts, decide);
    return open;
  }

  /** Where the work in a copy began. Later than its result shows, when Puffin put it on newer commits and was cut off before there was a new result. */
  private async beganAt(chat: Chat, repositoryId: string, worktree: Worktree, commit: string, shown: string): Promise<string> {
    const repository = await this.repositoryOf(repositoryId);
    const [head] = await parentsOf(repository, commit);
    if (!head) return shown;
    const now = await this.baseOf(chat, repositoryId, worktree, head);
    return !(await isAncestor(repository, shown, head)) || (await isAncestor(repository, shown, now)) ? now : shown;
  }

  /** The copies become clean ones of the branch as it is now. */
  async throwAway(chat: Chat, result: ResultItem, decide: (isWhole: boolean) => void) {
    const puts: Put[] = [];
    let isWhole = false;
    await this.finishPut(chat).catch(async (error: unknown) => {
      if (!(error instanceof GitError) || error.code) throw error;
      // Then nothing else gets this chat further.
      for (const one of this.all(chat)) if (this.hasWork(one.worktree)) await this.putAwayWhole(chat, one, error);
      isWhole = true;
      await this.finishPut(chat);
    });
    for (const one of this.all(chat)) {
      const { repositoryId, worktree } = one;
      const { commit } = await this.keepAsItIs(chat, one, `thrown-${result.id}`).catch(async (error: unknown) => {
        if (!(error instanceof GitError) || error.code) throw error;
        await this.putAwayWhole(chat, one, error);
        isWhole = true;
        return this.keepAsItIs(chat, one, `thrown-${result.id}`);
      });
      const repository = await this.repositoryOf(repositoryId);
      const [own] = await parentsOf(repository, commit);
      const there = worktree.target && (await commitAt(repository, `refs/heads/${worktree.target}`));
      const base = await this.baseOf(chat, repositoryId, worktree, own!);
      const head = !there || (await this.isBeforePull(chat, repositoryId, there, base)) ? base : there;
      puts.push({ repositoryId, top: worktree.top, branch: worktree.branch, head, tree: await treeOf(repository, head), isOnto: true, from: commit });
    }
    this.decide(chat, puts, () => decide(isWhole));
  }

  /** For a copy that Puffin cannot read all of, and that the user does not want. The next message makes a clean one. */
  private async putAwayWhole(chat: Chat, { repositoryId, worktree }: Mine, { reason }: GitError) {
    const place = await this.takeAway(worktree, { what: 'A copy with work that was thrown away. Puffin could not read all of it.', kind: 'unused-copy', chatTitle: chat.title });
    if (place) this.tell(chat, 'Put the whole copy away', `Puffin could not read all that is in the copy of ${repositoryWith(this.store, repositoryId).name}. ${reason} So the copy as it was is in “${place}”, and Bring back only has what the last result shows.`);
  }

  /** Says in the chat what Puffin itself did with a copy. */
  private tell(chat: Chat, title: string, about: string) {
    const turn = this.store.lastTurn(chat.id);
    if (turn) this.store.putItem({ id: newId(), chatId: chat.id, turnId: turn.id, number: this.store.nextItemNumber(chat.id), createdAt: Date.now(), kind: 'step', action: 'other', title, detail: null, about: visible(about), note: null, helper: null, output: null, state: 'done' });
  }

  private someone(chat: Chat): string {
    const [command, ...others] = this.stillRuns(chat.id);
    return command === undefined ? 'Someone' : visible(`“${command}”${others.length ? ' or another program' : ''}, which still runs there, or someone else`);
  }

  private tellKept(chat: Chat, saved: Saved[], why: string, title = 'Keep files that were changed by hand') {
    if (saved.length) this.tell(chat, title, `${why}. ${saved.slice(0, MOST_TOLD).map(({ path, place }) => `${path} is in “${place}”`).join(', ')}${saved.length > MOST_TOLD ? `, and ${saved.length - MOST_TOLD} more are beside it` : ''}.`);
  }

  async bringBack(chat: Chat, result: ResultItem, decide: () => void) {
    const saved = await this.saveChanged(chat);
    await this.putBack(chat, (id) => this.store.checkpointIn(id, chat.id, `thrown-${result.id}`), decide);
    return saved;
  }

  async rewind(chat: Chat, turn: Turn, at: number, decide: () => void) {
    const saved = await this.saveChanged(chat);
    // Each under its own name: when this one does not get through, the one before it can still be undone.
    for (const one of this.all(chat)) await this.keepAsItIs(chat, one, rewoundName(chat, at));
    await this.putBack(chat, (id) => this.before(chat, id, turn), () => {
      decide();
      this.tellKept(chat, saved, `${this.someone(chat)} changed them in the copy before this rewind`); // In a turn that stays.
    });
  }

  async undoRewind(chat: Chat, decide: () => void) {
    const saved = await this.saveChanged(chat);
    // Before that, all had one name.
    await this.putBack(chat, (id) => this.store.checkpointIn(id, chat.id, rewoundName(chat, chat.rewoundAt!)) ?? this.store.checkpointIn(id, chat.id, `rewound-${chat.id}`), decide);
    return saved;
  }

  /** Copies the files that someone changed by hand since the last turn, or since Puffin itself wrote in the copies, to the kept folder, before something else takes their place. */
  private async saveChanged(chat: Chat): Promise<Saved[]> {
    const saved = await this.finishPut(chat);
    for (const one of this.all(chat)) {
      const put = this.lastPut(chat, one.repositoryId);
      if (!put || !this.hasWork(one.worktree)) continue;
      const { tree } = await this.keepNow(chat, one, `changed-${chat.id}`);
      saved.push(...(await this.saveFiles(chat, one, put.repository, tree, [await treeOf(put.repository, put.commit)])));
    }
    return saved;
  }

  /** The files of a copy, which has this tree now, that are different in each of the `known` ones. */
  private async saveFiles(chat: Chat, { worktree: { top } }: Mine, repository: string, tree: string, known: string[], what = 'Files that were changed by hand in a copy, before it went back to an earlier state.'): Promise<Saved[]> {
    const saved: Saved[] = [];
    const each = await Promise.all(known.map(async (one) => (await changedFiles(repository, repository, one, tree)).filter(({ change }) => change !== 'deleted').map(({ path }) => path)));
    const paths = each[0]!.filter((path) => each.every((others) => others.includes(path)));
    if (!paths.length) return [];
    const room = await mkdtemp(join(this.root, '.changed-'));
    for (const path of paths) {
      const to = join(room, 'old', path);
      await mkdir(dirname(to), { recursive: true });
      // Through a link this could be a file from elsewhere.
      if (!isWithin(top, path)) continue;
      const stat = await lstat(join(top, path)).catch(ifMissing);
      if (stat?.isSymbolicLink()) await symlink(await readlink(join(top, path)), to);
      else if (stat?.isFile()) await copyFile(join(top, path), to, constants.COPYFILE_EXCL);
      else continue;
      saved.push({ path, place: to });
    }
    const at = await moveAside(this.keptPlace, room, { what, kind: 'brought-back', from: top, chatTitle: chat.title });
    return saved.map(({ path, place }) => ({ path, place: join(at, relative(room, place)) }));
  }

  private async putBack(chat: Chat, find: (repositoryId: string) => ReturnType<Store['checkpointIn']>, decide: () => void) {
    const puts: Put[] = [];
    for (const { repositoryId, worktree } of this.all(chat)) {
      const kept = find(repositoryId);
      if (!kept) throw new ProblemError('not-found', 'Puffin no longer has the files of that moment.');
      const [head] = await parentsOf(kept.repository, kept.commit);
      puts.push({ repositoryId, top: worktree.top, branch: worktree.branch, head: head!, tree: await treeOf(kept.repository, kept.commit), clashes: inNewCopy(await clashesIn(kept.repository, kept.commit)), from: this.store.checkpointIn(repositoryId, chat.id)?.commit });
    }
    this.decide(chat, puts, decide);
  }

  async remove(chat: Chat) {
    for (const job of this.store.jobs()) if (job.kind === 'join' && job.puts.some((put) => put.chatId === chat.id)) this.store.removeJob(job.id); // Its whole team goes.
    for (const job of this.store.jobs()) if ((job.kind === 'put' || job.kind === 'look') && job.chatId === chat.id) this.store.removeJob(job.id);
    for (const one of this.all(chat)) {
      const { repositoryId, worktree } = one;
      await this.keepLast(chat, one).catch((error: unknown) => logFault('keeping other branches of a copy', error));
      await this.removeCopy({ kind: 'remove', id: `remove-${chat.id}-${repositoryId}`, top: worktree.top, identity: worktree.identity, about: { chatTitle: chat.title }, setUp: this.setUpOf(chat, one) });
    }
  }

  /** Undefined when there was no setup. After another setup, in a copy that was made again, everything counts as touched. */
  private setUpOf(chat: Chat, { repositoryId, worktree }: Mine): SetUp | undefined {
    const { setup, copies } = repositoryWith(this.store, repositoryId);
    const at = this.store.checkpointIn(repositoryId, chat.id, `setup-${chat.id}`)?.createdAt;
    return setup === null || at === undefined ? undefined : { at, listed: copies.map((path) => join(worktree.folder, path)) };
  }

  private async removeCopy(job: Extract<Job, { kind: 'remove' }>) {
    this.store.putJob(job);
    await this.takeAway(job, { what: 'The copy of a chat that was removed.', kind: 'removed-chat', ...job.about }, job.setUp);
    this.store.removeJob(job.id);
  }

  /** Only when nothing would get lost: git has everything but what a build or the setup makes again, and the listed files are those of the user. */
  async park(chat: Chat) {
    await this.finishPut(chat);
    for (const one of this.all(chat)) {
      const { repositoryId, worktree } = one;
      if (!this.hasWork(worktree)) continue;
      const { copies, folder } = repositoryWith(this.store, repositoryId);
      const found = await uncommittedIn(worktree.top);
      const isMadeAgain = (path: string) => path.split('/').some((part) => MADE_AGAIN.has(part));
      const listed = (path: string) => copies.find((given) => isInside(join(worktree.folder, given), join(worktree.top, path)));
      const others = (found?.ignored ?? []).filter((path) => !isMadeAgain(path));
      if (!found || !others.every(listed)) continue;
      const same = await Promise.all([...new Set(others.map((path) => listed(path)!))].map((path) => isSameTree(join(worktree.folder, path), join(folder, path))));
      if (!same.every(Boolean)) continue;
      await this.keepLast(chat, one);
      const { gaps } = await this.keepNow(chat, one, `now-${chat.id}`);
      // Of a repository inside it, git keeps only which commit it is at.
      if (gaps.includes('submodules') || (await hasRepositoryInside(worktree.top))) continue;
      await this.takeAway(worktree, { what: 'A copy that nobody used for a while. The chat makes a new one with the same work in it.', kind: 'unused-copy', chatTitle: chat.title }, this.setUpOf(chat, one));
    }
  }

  private async keepLast(chat: Chat, { repositoryId, worktree }: Mine) {
    const { top, branch } = worktree;
    if (this.isThere(worktree) && (await isSound(top, branch, await this.firstOf(chat, repositoryId)))) await keepOthers(top, await this.repositoryOf(repositoryId), branch, keptOf(chat));
  }

  async keepBranches(chat: Chat) {
    const made: { repositoryId: string; name: string; as: string }[] = [];
    for (const { repositoryId, worktree } of this.all(chat)) {
      const repository = await this.repositoryOf(repositoryId);
      for (const { name, ref } of worktree.kept) {
        const commit = await commitAt(repository, ref);
        if (commit) made.push({ repositoryId, name, as: await makeBranch(repository, name.replace(/^tag /, '').replaceAll(' ', '-'), commit) });
      }
    }
    return made;
  }

  async recover(): Promise<Recovered[]> {
    void tidyGuards().catch((error: unknown) => logFault('deleting old guards', error));
    const found: Recovered[] = [];
    // An Accept first, because the copies follow it.
    for (const job of this.store.jobs().sort((a, b) => Number(b.kind === 'accept') - Number(a.kind === 'accept'))) {
      try {
        if (job.kind === 'put') await this.putAll(job);
        if (job.kind === 'join' && !job.isDone) await this.join(job);
        if (job.kind === 'remove') await this.removeCopy(job);
        if (job.kind !== 'accept') continue;
        // Nothing happened yet. The user may have heard that it did not work, so it does not go on by itself.
        if (await isUntouched(job)) await this.dropUntouched(job);
        else if (this.isWaiting(job)) found.push(await this.finishOne(job));
        else found.push(...(await this.undoLeft(job)));
      } catch (error) {
        // It is as it was before, or a repository is away; then it is tried again at the next start.
        if (!(error instanceof ProblemError)) logFault('finishing what was broken off', error);
      }
    }
    this.cleared = this.clearLeft(); // Only what changes the same repository has to wait for it.
    return found;
  }

  /** When what earlier Accepts left in git is cleared. */
  cleared: Promise<void> = Promise.resolve();

  private async clearLeft() {
    for (const { id, folder } of this.store.isOpen ? this.store.repositories() : []) {
      if (identityOf(folder) === null) continue;
      try {
        const repository = await repositoryOf(folder);
        if (!this.store.isOpen) return;
        const isListed = this.store.jobs().some((job) => job.kind === 'late' && job.places.some(({ repositoryId }) => repositoryId === id));
        for (const { list, saved } of await this.queue.run([repository], () => clearLeft(repository, keptPlaceOf(this.keptHome, repository), isListed))) {
          if (!this.store.isOpen) return;
          if (list && isByGit(list)) {
            noteSaved(this.store, id, saved);
            continue;
          }
          const item = list?.of ? this.store.item(list.of) : null;
          const chat = item && this.store.chat(item.chatId);
          if (chat) this.tellKept(chat, saved, 'You saved these files at the moment of an earlier Accept');
        }
      } catch (error) {
        if (!(error instanceof ProblemError)) logFault('clearing what an Accept left in git', error); // The next start tries it again.
      }
    }
  }

  private async dropUntouched(job: Extract<Job, { kind: 'accept' }>) {
    await this.tidy(job);
    this.store.removeJob(job.id);
  }

  /** For one that did not change anything yet: such as its lock can be there. */
  private tidy({ takes }: Extract<Job, { kind: 'accept' }>) {
    return this.queue.run(takes.map(({ repository }) => repository), async () => {
      for (const take of takes) await tidyAfter(take);
    });
  }

  /** What is in a folder of the user, and no result says so. */
  private untoldOf({ id, done = [] }: Extract<Job, { kind: 'accept' }>) {
    const item = this.store.item(id);
    const told = item?.kind === 'result' ? item.repositories.filter(({ accepted }) => accepted) : [];
    return done.filter(({ repositoryId }) => !told.some((one) => one.repositoryId === repositoryId));
  }

  /** The chat went on while this was half done. What is all there stays, and the rest is taken out. */
  private undoLeft(job: Extract<Job, { kind: 'accept' }>): Promise<Recovered[]> {
    return this.queue.run(job.takes.map(({ repository }) => repository), async () => {
      const states = await Promise.all(job.takes.map(stateOfTake));
      const done = job.takes.filter((_, index) => states[index] === 'done');
      const isWhole = done.length === job.takes.length;
      const saved: Saved[] = [];
      let stuckIn: string | null = null;
      for (const [index, take] of job.takes.entries()) {
        if (states[index] !== 'begun') continue;
        const isLeft = await doTake(undoing(take), saved).then(() => false, () => leaveAsChanges(take, saved));
        if (isLeft) stuckIn = repositoryWith(this.store, take.repositoryId).folder;
      }
      for (const take of job.takes) await tidyAfter(take); // Its lock can be there, also when nothing else is.
      const isNews = stuckIn !== null || saved.length > 0;
      const isKnown = this.isKnown(job);
      if (!isWhole && !isNews && (isKnown || (!done.length && !this.untoldOf(job).length))) {
        if (!isKnown) this.store.removeJob(job.id);
        return [];
      }
      const accepted = await this.keepDone({ ...job, puts: await this.putsAfter(job, done) }, done, new Map(done.map(({ repositoryId }) => [repositoryId, []])));
      const names = accepted.map(({ repositoryId }) => repositoryWith(this.store, repositoryId).name);
      return [{ chatId: job.chatId, itemId: job.id, accepted, problem: isWhole ? null : withSaved(new ProblemError(...halfDone(cannot('Puffin was closed or could not go on.'), names, stuckIn)), saved).problem }];
    });
  }

  /** The copies go on from what is in, with what the agent did since: taking it back is a change to it. */
  private async putsAfter(job: Extract<Job, { kind: 'accept' }>, takes: typeof job.takes): Promise<Put[]> {
    const chat = this.store.chat(job.chatId);
    const result = this.store.item(job.id);
    if (!chat || chat.removedAt !== null || result?.kind !== 'result') return [];
    return Promise.all(takes.map(async ({ repositoryId, to }) => this.afterAccept(chat, repositoryId, (await this.resultOf(chat, result, repositoryId)).commit, to)));
  }

  /** Nobody heard yet how it ended. */
  private isWaiting({ id }: Job) {
    const item = this.store.item(id);
    return item?.kind === 'result' && item.state === 'open';
  }

  /** The user knows that it is half done. */
  private isKnown({ id }: Job) {
    const item = this.store.item(id);
    return item?.kind === 'result' && item.state === 'partly-accepted';
  }
}

/** The user's own folder does not show the work that came in. */
const isOnOther = async (repository: string, branch: string, to: string) => (await branchOf(repository)) !== branch && (await commitAt(repository, 'HEAD')) !== to;
const MOST_TOLD = 5;
/** In milliseconds. */
const LONGEST_FETCH = 60_000;
const shortOf = (chat: Chat) => chat.id.replaceAll('-', '').slice(0, 10);
/** Where the repository of the user has the other branches of the copies of a chat. */
const keptOf = (chat: Chat) => `refs/puffin/kept/${shortOf(chat)}`;
/** How many times a review sent it back. */
const roundsOf = ({ findings }: Task) => Math.max(0, ...findings.map(({ round }) => round));
const handedIn = (task: Task, round = roundsOf(task)) => `handed-${task.id}-${round}`;
const OF_TEAM = 'Puffin: what the team has so far';
const rewoundName = (chat: Chat, at: number) => `rewound-${chat.id}-${at}`;
const RESULT = 'result-';
const resultName = (turnId: string) => `${RESULT}${turnId}`;
const wasLeftOut = (result: Item | undefined, repositoryId: string) => result?.kind === 'result' && result.repositories.some((one) => one.repositoryId === repositoryId && one.gaps.includes('submodules'));
/** The deepest folder that has all of these in it. */
const folderAround = (folders: string[]) => folders.reduce((around, folder) => {
  let one = around;
  while (!isInside(one, folder)) one = dirname(one);
  return one;
});
/** Throws an AwayError when a repository is away. */
async function isUntouched({ takes, done }: Extract<Job, { kind: 'accept' }>): Promise<boolean> {
  const states = await Promise.all(takes.map(stateOfTake));
  return !done?.length && states.every((state) => state === 'before');
}
/** Where the branch is open its files would not follow, and then they would look like changes of the user. */
const GET_NEWER = 'get the newer commits again. Or pull them in that folder';
const beforePull = (branch: string, isRemote: boolean) => cannot(`Your branch ${branch} does not have the newest commits of its ${isRemote ? 'remote' : 'pull request'}, and this work is made on those. Nothing was changed.`, `Pull ${branch} first, or accept into a new branch.`);
/** Nobody gets an Accept that was asked for in another way: into another branch, or with other messages. */
function checkSame({ takes, messages, done = [] }: Extract<Job, { kind: 'accept' }>, { repositories }: ResultItem, newBranch: string | undefined) {
  const { branch, isNewBranch } = [...takes, ...done][0]!;
  if ((isNewBranch ? branch : undefined) !== newBranch) {
    throw new HalfDoneError('cannot-accept', `An earlier Accept into ${isNewBranch ? `the new branch ${branch}` : 'your own branch'} is half done, so this one did not begin.`, `Accept ${isNewBranch ? `into a new branch ${branch}` : 'without a new branch'}. That finishes it.`);
  }
  const other = repositories.find(({ repositoryId, message }) => [...takes, ...done].some((one) => one.repositoryId === repositoryId) && (messages?.[repositoryId] ?? message) !== message);
  if (other) throw new HalfDoneError('cannot-accept', 'An earlier Accept is half done, and its commit has the message that you gave then. So this one did not begin.', `Accept again with that message: “${messages![other.repositoryId]!}”`);
}
/** Whether all that clashes does so in lines, and not because a file is binary, moved or gone. */
const withLines = async (repository: string, merged: Merged) => (await clashesOf(repository, merged)).clashes.every(({ markers }) => markers.length > 0);
const works = (work: Promise<unknown>) => work.then(() => true, () => false);

/** As a part of another sentence. */
const whyOf = (error: unknown) =>
  (error instanceof ProblemError ? error.message.replace(' Nothing was changed.', '').replace(/\.$/, '').replace(/^(Something|Another|You|Your|The|Someone)\b/, (word) => word.toLowerCase()) : 'something went wrong');

const leftOutBy = (error: unknown, branches: string[]) =>
  cannot(`Accept was broken off, because ${whyOf(error)}. ${[...new Set(branches)].join(' and ')} got a commit with this work, but your own commit came right after it and leaves the work out again.`, 'Accept again. Then the work comes on top of your commit.');

function halfDone(error: unknown, accepted: string[], stuckIn: string | null): [Problem['code'], string, string] {
  const names = error instanceof InTheWay ? namesOf(error.paths) : null;
  const why = names ? `${names} changed since then` : whyOf(error);
  const has = accepted.length ? ` Only ${accepted.join(' and ')} ${accepted.length === 1 ? 'has' : 'have'} the work.` : '';
  return [
    'cannot-accept',
    `Accept was broken off, because ${why}.${has}${stuckIn ? ` It could not be finished or undone in ${stuckIn}: a part of the work is there as changes that are not committed.` : ''}`,
    names ? `Commit or undo your change in ${names}, then accept ${accepted.length ? 'the rest' : 'again'}.` : accepted.length ? 'Accept the rest again.' : 'Accept again.',
  ];
}

/** What the user saved at that very moment, and has no place in the folder any more. */
function withSaved(error: unknown, saved: Saved[]): ProblemError {
  const { code, message, fix } = error instanceof ProblemError ? error.problem : { code: 'internal' as const, message: 'Something went wrong inside Puffin.', fix: null };
  if (!saved.length) return error as ProblemError;
  return new ProblemError(code, `${message} What you saved at that moment is kept: ${saved.map(({ path, place }) => `${path} is in ${place}`).join(', ')}.`, fix);
}

/** The tree with the files as the setup made them, where they are still as they were `before` it. */
async function withSetup(repository: string, tree: string, before: string, setup: { commit: string }, except: string[] = []): Promise<string> {
  const made = await treeOf(repository, setup.commit);
  return withEntriesOf(repository, tree, { from: before, before: made, instead: made, except: new Set(except) });
}

/** Links that git has in the repository can name a file in the user's own folder. In the copy they lead to the one of the copy. */
async function turnTracked(top: string, places: LinkPlace[], tree?: string): Promise<boolean> {
  const links = (await git(top, tree ? ['ls-tree', '-r', '-z', '--full-tree', tree] : ['ls-files', '--stage', '-z'])).split('\0').flatMap((line) => (line.startsWith('120000 ') ? [line.slice(line.indexOf('\t') + 1)] : []));
  let isAny = false;
  for (const path of links) if (isWithin(top, path) && (await turnLink(join(top, path), places))) isAny = true;
  return isAny;
}

interface Found {
  path: string;
  size: number;
  /** When its content, name or rights changed last. No program sets this. */
  changedAt: number;
}

/** Every file in a folder, and not behind links. */
async function filesOf(folder: string, path = ''): Promise<Found[]> {
  const names = await readdir(join(folder, path), { withFileTypes: true }).catch((error: unknown) => ((error as NodeJS.ErrnoException).code === 'EACCES' ? null : ifMissing(error) ?? []));
  if (!names) return [{ path, size: 0, changedAt: Infinity }]; // Nobody knows what is in it, so it counts as changed.
  const each = await Promise.all(names.map(async (one): Promise<Found[]> => {
    const name = join(path, one.name);
    if (one.isDirectory()) return filesOf(folder, name);
    const stat = await lstat(join(folder, name)).catch(ifMissing);
    return stat ? [{ path: name, size: stat.blocks * 512, changedAt: stat.ctimeMs }] : [];
  }));
  return each.flat();
}

/** In folders that git ignores and a build or setup makes, such as node_modules: the files that nobody touched after the setup. */
async function madeBySetup(top: string, { at, listed }: SetUp): Promise<{ path: string; files: string[] }[]> {
  const ignored = (await uncommittedIn(top))?.ignored ?? [];
  const folders = ignored.filter((path) => path.endsWith('/') && MADE_AGAIN.has(basename(path)) && !listed.some((one) => isInside(one, join(top, path)) || isInside(join(top, path), one)));
  const found = await Promise.all(folders.map(async (path) => ({ path, files: (await filesOf(join(top, path))).filter(({ changedAt }) => changedAt < at).map((one) => one.path) })));
  return found.filter(({ files }) => files.length);
}

/** With the folders that are empty then. */
async function dropFiles(folder: string, files: string[]) {
  for (const path of files) await unlink(join(folder, path));
  for (const up of [...new Set(files.flatMap((path) => foldersAbove(path)))].sort((a, b) => b.length - a.length)) await rmdir(join(folder, up)).catch(() => {}); // Something else is in it.
}
const foldersAbove = (path: string): string[] => (path === '.' ? [] : [dirname(path), ...foldersAbove(dirname(path))]);

/** Whether both have the same files with the same content. */
async function isSameTree(one: string, other: string): Promise<boolean> {
  const [here, there] = await Promise.all([one, other].map((path) => lstat(path).catch(ifMissing)));
  if (!here || !there) return !here; // A copy without it lost nothing.
  if (!here.isDirectory() || !there.isDirectory()) return (await digestOf(one)) === (await digestOf(here.isSymbolicLink() ? other : realPath(other)));
  const names = await readdir(one);
  return (await Promise.all(names.map((name) => isSameTree(join(one, name), join(other, name))))).every(Boolean);
}

/** One of its own below the top. Also in what a build makes: a site that is published can have one there. */
async function hasRepositoryInside(folder: string, isTop = true): Promise<boolean> {
  const inside = await readdir(folder, { withFileTypes: true });
  if (!isTop && inside.some(({ name }) => name === '.git')) return true;
  for (const one of inside) if (one.isDirectory() && one.name !== '.git' && (await hasRepositoryInside(join(folder, one.name), false))) return true;
  return false;
}

/** Links in a folder that was copied, to a place in the user's folder: they lead to the same place in the copy. */
async function turnLinks(at: string, place: LinkPlace) {
  await Promise.all((await readdir(at, { withFileTypes: true })).map(async (one) => {
    const path = join(at, one.name);
    if (one.isDirectory()) return turnLinks(path, place);
    if (one.isSymbolicLink()) await turnLink(path, [place]);
  }));
}

/** Which branch makes that there cannot be one with this name: `a` and `a/b` cannot both be there. */
async function branchesOf(repository: string): Promise<(name: string) => string | undefined> {
  const taken = [...(await refsOf(repository, 'refs/heads')).keys()].map((ref) => ref.slice('refs/heads/'.length));
  const below = (name: string) => `${plainOf(name)}/`;
  return (name) => taken.find((other) => below(other).startsWith(below(name)) || below(name).startsWith(below(other)));
}

/** Whether git and the user no longer mean the same with it: `@`, `FETCH_HEAD`, `heads/main`, a tag, or a whole commit id. */
async function isReadAsOther(repository: string, name: string): Promise<boolean> {
  if (GIT_WORDS.test(name)) return true;
  const plain = plainOf(name);
  // In the order in which git looks for a name. Its own branches come last.
  const places = [`refs/${plain}`, `refs/tags/${plain}`, `refs/remotes/${plain}`, `refs/remotes/${plain}/head`];
  return (await git(repository, ['for-each-ref', '--format=%(refname)'])).split('\n').some((ref) => places.includes(plainOf(ref)));
}

/** The name is that of the user, so another one is never chosen. */
async function checkNewBranch(repository: string, name: string) {
  const invalid = (message: string, fix: string) => new ProblemError('invalid', `${message} Nothing was changed.`, fix);
  if (await isReadAsOther(repository, name)) throw invalid(`Git reads “${visible(name)}” as something else.`, 'Choose another name.');
  // It also reads `@{-1}`, and gives the branch that means.
  const isName = (await git(repository, ['check-ref-format', '--branch', name]).catch(() => null))?.trim() === name;
  if (!isName) throw invalid(`Git cannot have a branch with the name “${visible(name)}”.`, 'Choose a name without spaces and special signs, such as fix-frost.');
  const other = (await branchesOf(repository))(name);
  if (other) throw invalid(other.normalize('NFC') === name.normalize('NFC') ? `There is a branch ${name} already.` : `There is a branch ${other} already, and git cannot have ${name} beside it.`, 'Choose another name.');
}

/** Under this name, or else under one like it. */
async function makeBranch(repository: string, name: string, commit: string): Promise<string> {
  const isTaken = ((other) => (one: string) => other(one) !== undefined)(await branchesOf(repository));
  const plain = name.replaceAll('/', '-');
  let as = isTaken(name) ? plain : name;
  for (let count = 2; isTaken(as); count++) as = `${plain}-${count}`;
  await git(repository, ['update-ref', '--no-deref', '-m', 'puffin: keep', `refs/heads/${as}`, commit, '']);
  return as;
}

/** What leads into one of the folders `from` of the user, leads to the same place in the copy at `to`. */
interface LinkPlace {
  from: string[];
  to: string;
}

/** Follows it all the way: through a link elsewhere it can lead to the user's folder too. */
async function turnLink(path: string, places: LinkPlace[]): Promise<boolean> {
  if ((await readlink(path).catch(() => null)) === null) return false; // The agent can have something else there.
  const target = realPath(path);
  if (places.some(({ to }) => isInside(realPath(to), target))) return false;
  // Of a repository in another one, the inner one.
  const homes = places.flatMap(({ from, to }) => from.map((folder) => ({ folder: realPath(folder), to }))).sort((a, b) => b.folder.length - a.folder.length);
  const home = homes.find(({ folder }) => isInside(folder, target));
  if (!home) return false;
  await unlink(path);
  await symlink(join(home.to, relative(home.folder, target)), path);
  return true;
}

/** What agents take instructions, settings or programs from by themselves. In a copy with the work of others those are not of the user. */
const AGENT_FILES = /(^|\/)(\.(claude|codex|agents|agent|gemini)(?=\/|$)|(\.mcp\.json|(CLAUDE|AGENTS|GEMINI)(\.local|\.override)?\.md)$)/i;

async function withoutAgentFiles(top: string) {
  const paths = (await git(top, ['ls-files', '-z'])).split('\0').flatMap((path) => {
    const found = AGENT_FILES.exec(path);
    return found ? [path.slice(0, found.index + found[0].length)] : [];
  });
  for (const path of new Set(paths)) await rm(join(top, path), { recursive: true, force: true });
}

/** The same place in the folder of the user, of one in a copy. */
function turnedBack(target: string, places: { top: string; there: string | null }[]): string | null {
  for (const { top, there } of places.toSorted((a, b) => b.top.length - a.top.length)) {
    const home = there && [top, realPath(top)].find((one) => isInside(one, target));
    if (home) return join(there, relative(home, target));
  }
  return null;
}
