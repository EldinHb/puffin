import { constants, existsSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { ProblemError, type Chat, type ChatRepository, type FileDiff, type Item, type Problem, type Repository, type ResultItem, type Turn, type Worktree } from '../protocol/index.ts';
import { branchOf, commitAsUser, commitAt, hiddenCommit, mergeCommits, parentsOf, treeOf } from './commits.ts';
import type { Accepted, Copies, Finished, Recovered } from './copies.ts';
import { gitPlacesOf, runsOwnHook } from './folder.ts';
import { capture, changedFiles, deleteCheckpoint, fillWorktree, git, GitError, keepCommit, putWorktree, repositoryOf, saveCheckpoint, uncommittedIn, withoutSubmodules } from './git.ts';
import type { Job, Put } from './jobs.ts';
import { logFault } from './log.ts';
import { isInside, realPath } from './paths.ts';
import { repository as repositoryWith } from './repositories.ts';
import { MADE_AGAIN } from './risks.ts';
import { runCommand } from './run-command.ts';
import type { Store } from './store.ts';
import { checkTake, doTake, InTheWay, leaveAsChanges, stateOfTake, TornError, undoing } from './take.ts';

/** A larger file is not shown line by line, in bytes. */
const LARGEST_DIFF = 1024 * 1024;
/** More than this is not worth naming one by one. */
const MOST_MISSING = 20;
/** Commit hooks that git would run when the user commits or merges by hand. */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'pre-merge-commit', 'post-merge'];

type Mine = ChatRepository & { worktree: Worktree };

const cannot = (message: string, fix: string | null = null) => new ProblemError('cannot-accept', message, fix);

/**
 * Copies as git worktrees, each on a branch of its own. Everything that must not get lost is a hidden
 * commit in the user's repository: how each copy was before a turn, what each result holds, and what
 * was thrown away or rewound. So a copy can always be made again.
 */
export class Worktrees implements Copies {
  constructor(
    private readonly store: Store,
    /** Holds a folder for each chat. Outside Puffin's data folder, which no agent may see. */
    private readonly root: string,
  ) {}

  areFor(_: Chat, repositories: Repository[]) {
    return repositories.every(({ noCheckpoints, noWorktrees }) => !noCheckpoints && !noWorktrees);
  }

  isThere({ top }: Worktree) {
    return existsSync(join(top, '.git'));
  }

  /** While a copy is being made again, the work is not in it yet. */
  private hasWork(copy: Worktree) {
    return copy.isReady && this.isThere(copy);
  }

  async create(chat: Chat, given: Repository): Promise<Worktree> {
    const { folder, copies } = given;
    const known = chat.repositories.find(({ repositoryId }) => repositoryId === given.id)?.worktree;
    const repository = await repositoryOf(folder);
    const short = chat.id.replaceAll('-', '').slice(0, 10);
    const top = known?.top ?? this.placeFor(chat, join(this.root, short), repository);
    const branch = known?.branch ?? ((await commitAt(repository, 'refs/heads/puffin')) ? `puffin-${short}` : `puffin/${short}`);
    const inside = relative(realPath(repository), realPath(folder));
    const head = await commitAt(repository, 'HEAD');
    if (!head) throw new ProblemError('no-commits', 'This repository has no commit yet, so there is nothing to copy.', 'Make a first commit, then choose Continue.');
    // What an earlier try left there. It is in our own folder, for this chat only.
    await this.removeFolder(repository, top);
    await mkdir(dirname(top), { recursive: true, mode: 0o700 });
    try {
      const last = known && this.store.checkpointIn(given.id, chat.id);
      // The setup comes first, outside the sandbox, so what the agent committed may not be there yet.
      const start = last ? ['--detach', top, await this.baseOf(given.id, known, (await parentsOf(repository, last.commit))[0]!)] : ['--no-track', '-B', branch, top, head];
      await git(repository, ['worktree', 'add', '--quiet', '--no-checkout', ...start]);
      await fillWorktree(top);
      const place = join(top, inside);
      await mkdir(place, { recursive: true }); // The commit may not have this folder yet.
      await this.copyFiles(folder, place, copies);
      if (known) return { ...known, isReady: false };
      await this.keep(chat.id, given.id, `began-${chat.id}`, await hiddenCommit(repository, await treeOf(repository, head), [head]));
      return { folder: place, top, branch, target: await branchOf(repository), ...(await this.leftOut(repository, folder, place)), isReady: false };
    } catch (error) {
      await this.removeFolder(repository, top).catch((second: unknown) => logFault('removing a copy that did not work', second));
      if (error instanceof GitError) throw new ProblemError('internal', `Puffin could not make a copy of ${given.name}. ${error.reason}`, 'Solve that, then choose Continue.');
      throw error;
    }
  }

  /**
   * The copies of a chat lie as the repositories do, seen from the nearest folder around all of them,
   * so that a path from one to another still works. Not for one from elsewhere that is added later.
   */
  private placeFor(chat: Chat, home: string, repository: string): string {
    const all = chat.repositories.map(({ repositoryId, worktree }) => ({ worktree, top: gitPlacesOf(repositoryWith(this.store, repositoryId).folder)?.top ?? repository }));
    const known = all.find((one) => one.worktree);
    const inside = known && `${sep}${relative(home, known.worktree!.top)}`;
    const around = !inside ? folderAround(all.map(({ top }) => dirname(top))) : known.top.endsWith(inside) ? known.top.slice(0, -inside.length) || sep : null;
    const name = around !== null && isInside(around, repository) ? relative(around, repository) : basename(repository);
    const others = all.flatMap(({ worktree }) => (worktree ? [worktree.top] : []));
    for (let number = 1; ; number++) {
      const top = join(home, number === 1 ? name : `${name}-${number}`);
      if (!others.some((other) => isInside(other, top) || isInside(top, other))) return top;
    }
  }

  private async removeFolder(repository: string, top: string) {
    if (!isInside(this.root, top) || top === this.root) throw new Error('This is not a copy that Puffin made.');
    await git(repository, ['worktree', 'remove', '--force', '--force', '--', top]).catch(() => {}); // It may not be one, or not any more.
    await rm(top, { recursive: true, force: true, maxRetries: 3 });
  }

  /** The files that the user listed. On most Macs this takes no extra room until one of them changes. */
  private async copyFiles(folder: string, place: string, paths: string[]) {
    for (const path of paths) {
      const from = join(folder, path);
      const to = join(place, path);
      if (!existsSync(from) || existsSync(to)) continue; // It is reported as missing, or it is in git after all.
      if (!isInside(realPath(folder), realPath(from))) continue; // A link that leads out of the project.
      await mkdir(dirname(to), { recursive: true });
      await cp(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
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

  async refill(chat: Chat, repositoryId: string) {
    const { worktree } = this.mine(chat, repositoryId);
    const last = this.store.checkpointIn(repositoryId, chat.id);
    if (!last) return;
    let head = (await parentsOf(last.repository, last.commit))[0]!;
    let tree = await treeOf(last.repository, last.commit);
    // The agent may have made a commit after that, before the copy went.
    const tip = await commitAt(last.repository, `refs/heads/${worktree.branch}`);
    if (tip && tip !== head && (await works(git(last.repository, ['merge-base', '--is-ancestor', head, tip])))) [head, tree] = [tip, await treeOf(last.repository, tip)];
    await putWorktree(worktree.top, { branch: worktree.branch, head, tree });
  }

  run(copy: Worktree, command: string, inSandbox: boolean, signal: AbortSignal) {
    return runCommand(this.store, copy, command, inSandbox, signal);
  }

  async begin(chat: Chat, turn: Turn): Promise<Turn['checkpointGaps']> {
    const gaps: Turn['checkpointGaps'] = [];
    for (const one of this.all(chat)) gaps.push(...(await this.keepNow(chat, one, turn.id)).gaps.map((what) => ({ repositoryId: one.repositoryId, what })));
    return gaps;
  }

  /** Keeps how a copy is now, with its commit as the first parent. */
  private async keepNow(chat: Chat, { repositoryId, worktree }: Mine, id: string) {
    const captured = await capture(worktree.top);
    const repository = await this.repositoryOf(repositoryId);
    await this.forget(repositoryId, chat.id, id);
    const commit = await saveCheckpoint(worktree.top, id, captured);
    this.store.addCheckpoint({ id, chatId: chat.id, commit, createdAt: Date.now() }, repositoryId, repository);
    return { ...captured, commit };
  }

  private async keep(chatId: string, repositoryId: string, id: string, commit: string) {
    const repository = await this.repositoryOf(repositoryId);
    await this.forget(repositoryId, chatId, id);
    await keepCommit(repository, id, commit);
    this.store.addCheckpoint({ id, chatId, commit, createdAt: Date.now() }, repositoryId, repository);
  }

  private async forget(repositoryId: string, chatId: string, id: string) {
    const known = this.store.checkpointIn(repositoryId, chatId, id);
    if (!known) return;
    await deleteCheckpoint(known.repository, id, known.commit).catch(() => {}); // Someone else may have.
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

  async finish(chat: Chat, turn: Turn): Promise<Finished> {
    const before = this.store.lastItems(chat.id).findLast((item) => item.kind === 'result' && item.state === 'open');
    const repositories: Finished['repositories'] = [];
    const leftOut: Finished['leftOut'] = [];
    let isNew = false;
    for (const one of this.all(chat)) {
      if (!this.hasWork(one.worktree)) continue;
      const { repositoryId, worktree, access } = one;
      const { folder, top } = worktree;
      const now = await capture(top);
      const start = this.before(chat, repositoryId, turn);
      if (access === 'read') {
        const files = start ? await changedFiles(top, folder, await treeOf(top, start.commit), now.tree) : [];
        if (files.length) leftOut.push({ repositoryId, paths: files.map(({ path }) => path) });
        // The user may have said "only read" after it was changed.
        if (before?.kind === 'result' && before.repositories.some((changed) => changed.repositoryId === repositoryId)) isNew = true;
        continue;
      }
      const head = (await commitAt(top, 'HEAD')) ?? (await commitAt(top, `refs/heads/${worktree.branch}`));
      if (!head) throw cannot('The copy of this chat has no commit any more, so Puffin cannot say what changed.', 'Rewind the chat to an earlier message.');
      const base = await this.baseOf(repositoryId, worktree, head);
      const { tree, hadSome } = await withoutSubmodules(top, now.tree, base);
      const last = before?.kind === 'result' ? await this.resultOf(chat, before, repositoryId).catch(() => null) : null;
      if (!last || last.base !== base || (await treeOf(top, last.commit)) !== tree || hadSome !== wasLeftOut(before, repositoryId)) isNew = true;
      // Also when it is the only thing: otherwise nobody hears that Accept leaves it out.
      const isOnlyThat = hadSome && start !== null && (await treeOf(top, start.commit)) !== now.tree;
      // Two parents that are the same would become one, so the base has a commit of its own.
      const commit = await hiddenCommit(top, tree, [head, await hiddenCommit(top, await treeOf(top, base), [base], 'Puffin: where this work began')], 'Puffin: a result');
      await this.keep(chat.id, repositoryId, resultName(turn.id), commit);
      const files = await changedFiles(top, folder, await treeOf(top, base), tree);
      const gaps = [...new Set([...now.gaps.filter((gap) => gap !== 'staged'), ...(hadSome ? ['submodules' as const] : [])])];
      if (files.length || isOnlyThat) repositories.push({ repositoryId, files, gaps, skippedHooks: await this.skippedHooks(top) });
    }
    return { repositories, isNew, leftOut };
  }

  /** How the copy was before this turn. In a repository that came later, that is how it began. */
  private before(chat: Chat, repositoryId: string, turn: Turn) {
    const began = this.store.checkpointIn(repositoryId, chat.id, `began-${chat.id}`);
    return this.store.checkpointIn(repositoryId, chat.id, turn.id) ?? (began && began.createdAt >= turn.startedAt ? began : null);
  }

  private async skippedHooks(top: string) {
    const found = await Promise.all(COMMIT_HOOKS.map(async (name) => ((await runsOwnHook(top, name).catch(() => false)) ? [name] : [])));
    return found.flat();
  }

  /** The commit where this work and the branch of the user part. */
  private async baseOf(repositoryId: string, { target }: Worktree, head: string): Promise<string> {
    const repository = await this.repositoryOf(repositoryId);
    const there = await commitAt(repository, target ? `refs/heads/${target}` : 'HEAD');
    return (there && (await git(repository, ['merge-base', head, there]).catch(() => null))) || head;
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
    const name = relative(top, join(folder, path));
    const sides = [];
    for (const from of [base, commit]) {
      const place = `${from}:${name}`;
      const size = await git(repository, ['cat-file', '-s', place]).catch(() => null);
      if (size === null) sides.push(null);
      else if (Number(size) > LARGEST_DIFF) return { before: null, after: null, omitted: 'too-large' };
      else sides.push(await git(repository, ['cat-file', 'blob', place], { isWhole: true }));
    }
    // The content of a large file (LFS) is not in git, only its number.
    if (sides.some((text) => text !== null && (text.includes('\0') || text.startsWith('version https://git-lfs.github.com/spec/v1\n')))) return { before: null, after: null, omitted: 'binary' };
    return { before: sides[0]!, after: sides[1]!, omitted: null };
  }

  async accept(chat: Chat, result: ResultItem) {
    const left = this.store.jobs().find((job) => job.kind === 'accept' && job.id === result.id);
    // Something is half done. The same again finishes it, unless the user went on from there.
    if (left?.kind === 'accept') {
      const places = await Promise.all(left.takes.map(async ({ repository, branch, from, to }) => [from, to].includes((await commitAt(repository, `refs/heads/${branch}`)) ?? '')));
      if (places.every(Boolean)) {
        // The agent may have worked on since then.
        const puts = await Promise.all(left.takes.map(async ({ repositoryId, to }) => this.afterAccept(chat, repositoryId, (await this.resultOf(chat, result, repositoryId)).commit, to)));
        return this.carryOut({ ...left, puts });
      }
      this.store.removeJob(left.id);
    }
    const job = await this.planAccept(chat, result);
    this.store.putJob(job);
    return this.carryOut(job);
  }

  /** Looks at all repositories before anything changes. */
  private async planAccept(chat: Chat, result: ResultItem): Promise<Extract<Job, { kind: 'accept' }>> {
    const waiting = result.repositories.filter(({ accepted }) => !accepted);
    const parts = [];
    for (const { repositoryId } of waiting) {
      try {
        parts.push(await this.planOne(chat, result, repositoryId));
      } catch (error) {
        if (!(error instanceof ProblemError) || result.repositories.length < 2) throw error;
        const { code, message, fix } = error.problem;
        throw new ProblemError(code, `${repositoryWith(this.store, repositoryId).name}: ${message}`, fix);
      }
    }
    return { kind: 'accept', id: result.id, chatId: chat.id, takes: parts.map(({ take }) => take), puts: parts.map(({ put }) => put) };
  }

  private async planOne(chat: Chat, result: ResultItem, repositoryId: string) {
    const { worktree, access } = this.mine(chat, repositoryId);
    if (access === 'read') throw cannot('This chat may only read it now. Nothing was changed.', 'Allow changes in it, then accept again.');
    const { commit, base } = await this.resultOf(chat, result, repositoryId);
    const repository = await this.repositoryOf(repositoryId);
    const branch = worktree.target ?? (await branchOf(repository));
    if (!branch) throw cannot('Your folder is on no branch, so Puffin does not know where this belongs. Nothing was changed.', 'Go to a branch, for example with `git switch main`, then accept again.');
    const from = await commitAt(repository, `refs/heads/${branch}`);
    if (!from) throw cannot(`The branch ${branch} is not there any more. Nothing was changed.`, `Make it again, for example with \`git branch ${branch}\`, then accept again.`);
    const { tree, conflicts } = await mergeCommits(repository, from, commit).catch((error: unknown) => {
      if (!(error instanceof GitError)) throw error;
      throw cannot(`This work and ${branch} have no common history any more. Nothing was changed.`, 'Start a new chat from the branch as it is now.');
    });
    if (conflicts.length) throw new ProblemError('conflict', `Newer commits on ${branch} change the same lines: ${namesOf(conflicts)}. Nothing was changed.`, 'Let the agent solve it, then accept the new result.');
    const to = tree === (await treeOf(repository, from)) ? from : await commitAsUser(repository, tree, from, await this.messageFor(chat, repository, commit, base));
    const take = { repositoryId, repository, branch, from, to, newer: Number(await git(repository, ['rev-list', '--count', `${base}..${from}`])) };
    await checkTake(take);
    return { take, put: await this.afterAccept(chat, repositoryId, commit, to) };
  }

  /** When the agent itself made one commit for all of it, its message is better than the title. */
  private async messageFor(chat: Chat, repository: string, result: string, base: string) {
    const [head] = await parentsOf(repository, result);
    const own = (await git(repository, ['rev-list', '--no-merges', `${base}..${head}`])).split('\n').filter(Boolean);
    const isAll = head !== undefined && (await treeOf(repository, head)) === (await treeOf(repository, result));
    if (own.length === 1 && isAll) return git(repository, ['log', '-1', '--format=%B', own[0]!]);
    return chat.title;
  }

  /** The copy goes on from the new commit. What was changed in it since the result was made stays in it. */
  private async afterAccept(chat: Chat, repositoryId: string, result: string, head: string): Promise<Put> {
    const { worktree } = this.mine(chat, repositoryId);
    const put = { repositoryId, top: worktree.top, branch: worktree.branch, head, tree: await treeOf(worktree.top, head).catch(() => '') };
    if (!this.hasWork(worktree)) return { ...put, tree: await treeOf(await this.repositoryOf(repositoryId), head) };
    const now = await this.keepNow(chat, this.mine(chat, repositoryId), `accept-${result.slice(0, 20)}`);
    if (now.tree === (await treeOf(worktree.top, result))) return put;
    const [mine, theirs] = [await hiddenCommit(worktree.top, put.tree, [result]), await hiddenCommit(worktree.top, now.tree, [result])];
    const { tree, conflicts } = await mergeCommits(worktree.top, mine, theirs);
    return conflicts.length ? put : { ...put, tree };
  }

  /** Does all takes, or none. Then the copies follow. */
  private async carryOut(job: Extract<Job, { kind: 'accept' }>): Promise<{ accepted: Accepted[]; problem: Problem | null }> {
    let failed: { error: unknown } | null = null;
    for (const take of job.takes) {
      failed = await doTake(take).then(() => null, (error: unknown) => ({ error }));
      if (failed) break;
    }
    if (!failed) return { accepted: await this.keepDone(job, job.takes), problem: null };
    // None then, also not of those that an earlier try left half done. Whatever happens to one, all get their turn.
    const done: typeof job.takes = [];
    let stuckIn: string | null = null;
    for (const take of job.takes.toReversed()) {
      if ((await stateOfTake(take)) === 'before' || (await works(doTake(undoing(take))))) continue;
      if (await works(doTake(take))) done.unshift(take);
      else {
        const isLeft = await leaveAsChanges(take).catch((error: unknown) => (logFault('bringing a branch back', error), true));
        if (isLeft) stuckIn = repositoryWith(this.store, take.repositoryId).folder;
      }
    }
    const problem = failed.error instanceof TornError ? failed.error.problem : failed.error;
    if (!stuckIn && !done.length && !job.done?.length) {
      this.store.removeJob(job.id);
      throw problem;
    }
    const accepted = await this.keepDone(job, done);
    return { accepted, problem: halfDone(problem, accepted.map(({ repositoryId }) => repositoryWith(this.store, repositoryId).name), stuckIn) };
  }

  /** The copies of what is accepted follow it. What is not, stays in the job for the next try. */
  private async keepDone(job: Extract<Job, { kind: 'accept' }>, takes: typeof job.takes): Promise<Accepted[]> {
    const isIn = ({ repositoryId }: { repositoryId: string }) => takes.some((one) => one.repositoryId === repositoryId);
    const done = [...(job.done ?? []), ...takes.map(accepted)];
    const after = { kind: 'put' as const, id: `after-${job.id}`, chatId: job.chatId, puts: job.puts.filter(isIn) };
    this.store.write(() => {
      if (after.puts.length) this.store.putJob(after);
      this.store.putJob({ ...job, takes: job.takes.filter((one) => !isIn(one)), puts: job.puts.filter((one) => !isIn(one)), done });
    });
    if (after.puts.length) await this.putAll(after).catch((error: unknown) => logFault('bringing a copy up to date', error)); // The next start does it.
    return done;
  }

  private async putAll(job: Extract<Job, { kind: 'put' }>) {
    this.store.putJob(job);
    for (const { repositoryId, top, ...put } of job.puts) {
      if (existsSync(join(top, '.git'))) await putWorktree(top, put);
      const repository = await this.repositoryOf(repositoryId);
      await this.keep(job.chatId, repositoryId, `now-${job.chatId}`, await hiddenCommit(repository, put.tree, [put.head]));
    }
    this.store.removeJob(job.id);
  }

  async update(chat: Chat): Promise<string[]> {
    const puts: Put[] = [];
    const clashes: string[] = [];
    const result = this.store.lastItems(chat.id).findLast((item) => item.kind === 'result' && item.state === 'open') as ResultItem;
    for (const { repositoryId } of result.repositories) {
      const { worktree } = this.mine(chat, repositoryId);
      const { target, top, branch } = worktree;
      const repository = await this.repositoryOf(repositoryId);
      const name = target ?? (await branchOf(repository));
      const head = name && (await commitAt(repository, `refs/heads/${name}`));
      if (!head) continue;
      const now = await this.keepNow(chat, this.mine(chat, repositoryId), `update-${result.id}`);
      const { base } = await this.resultOf(chat, result, repositoryId);
      const { tree, conflicts } = await mergeCommits(repository, head, await hiddenCommit(repository, now.tree, [base]));
      puts.push({ repositoryId, top, branch, head, tree });
      clashes.push(...conflicts.map((path) => relative(chat.repositories[0]!.worktree!.folder, join(top, path))));
    }
    if (clashes.length) await this.putAll({ kind: 'put', id: `put-${chat.id}`, chatId: chat.id, puts });
    return clashes;
  }

  /** The copies become clean ones of the branch as it is now. */
  async throwAway(chat: Chat, result: ResultItem) {
    const puts: Put[] = [];
    for (const one of this.changeable(chat)) {
      const { repositoryId, worktree } = one;
      const { commit } = await this.keepNow(chat, one, `thrown-${result.id}`);
      const repository = await this.repositoryOf(repositoryId);
      const [own] = await parentsOf(repository, commit);
      const head = (worktree.target && (await commitAt(repository, `refs/heads/${worktree.target}`))) || (await this.baseOf(repositoryId, worktree, own!));
      puts.push({ repositoryId, top: worktree.top, branch: worktree.branch, head, tree: await treeOf(repository, head) });
    }
    await this.putAll({ kind: 'put', id: `put-${chat.id}`, chatId: chat.id, puts });
  }

  bringBack(chat: Chat, result: ResultItem) {
    return this.putBack(chat, (id) => this.store.checkpointIn(id, chat.id, `thrown-${result.id}`));
  }

  async rewind(chat: Chat, turn: Turn) {
    for (const one of this.changeable(chat)) await this.keepNow(chat, one, `rewound-${chat.id}`);
    await this.putBack(chat, (id) => this.before(chat, id, turn));
  }

  undoRewind(chat: Chat) {
    return this.putBack(chat, (id) => this.store.checkpointIn(id, chat.id, `rewound-${chat.id}`));
  }

  private changeable(chat: Chat): Mine[] {
    const all = this.all(chat);
    if (!all.every(({ worktree }) => this.hasWork(worktree))) throw new ProblemError('folder-missing', 'The copy of this chat is not there.', 'Send a message first. Then Puffin makes it again.');
    return all;
  }

  private async putBack(chat: Chat, find: (repositoryId: string) => ReturnType<Store['checkpointIn']>) {
    const puts: Put[] = [];
    for (const { repositoryId, worktree } of this.changeable(chat)) {
      const kept = find(repositoryId);
      if (!kept) throw new ProblemError('not-found', 'Puffin no longer has the files of that moment.');
      const [head] = await parentsOf(kept.repository, kept.commit);
      puts.push({ repositoryId, top: worktree.top, branch: worktree.branch, head: head!, tree: await treeOf(kept.repository, kept.commit) });
    }
    await this.putAll({ kind: 'put', id: `put-${chat.id}`, chatId: chat.id, puts });
  }

  async remove(chat: Chat) {
    for (const { repositoryId, worktree } of this.all(chat)) {
      const repository = await this.repositoryOf(repositoryId).catch(() => null);
      if (!repository) {
        await rm(worktree.top, { recursive: true, force: true, maxRetries: 3 });
        continue;
      }
      await this.removeCopy({ kind: 'remove', id: `remove-${chat.id}-${repositoryId}`, repository, top: worktree.top, branch: worktree.branch });
    }
    await rm(join(this.root, chat.id.replaceAll('-', '').slice(0, 10)), { recursive: true, force: true, maxRetries: 3 });
  }

  private async removeCopy(job: Extract<Job, { kind: 'remove' }>) {
    this.store.putJob(job);
    await this.removeFolder(job.repository, job.top);
    if (/^puffin[/-][0-9a-f]{10}$/.test(job.branch)) await git(job.repository, ['branch', '-D', '--', job.branch]).catch(() => {}); // It may be open elsewhere, or gone.
    this.store.removeJob(job.id);
  }

  /** Only when nothing would get lost: git has everything but what a build or the setup makes again. */
  async park(chat: Chat) {
    for (const one of this.all(chat)) {
      const { repositoryId, worktree } = one;
      if (!this.isThere(worktree)) continue;
      const { copies } = repositoryWith(this.store, repositoryId);
      const found = await uncommittedIn(worktree.top);
      const isMadeAgain = (path: string) => path.split('/').some((part) => MADE_AGAIN.has(part)) || copies.includes(relative(worktree.folder, join(worktree.top, path)).replace(/\/$/, ''));
      if (!found?.ignored.every(isMadeAgain)) continue;
      await this.keepNow(chat, one, `now-${chat.id}`);
      await this.removeFolder(await this.repositoryOf(repositoryId), worktree.top);
    }
  }

  async recover(): Promise<Recovered[]> {
    const found: Recovered[] = [];
    // An Accept first, because the copies follow it.
    for (const job of this.store.jobs().sort((a, b) => Number(b.kind === 'accept') - Number(a.kind === 'accept'))) {
      try {
        if (job.kind === 'put') await this.putAll(job);
        if (job.kind === 'remove') await this.removeCopy(job);
        if (job.kind === 'accept' && this.isWaiting(job)) found.push({ chatId: job.chatId, itemId: job.id, ...(await this.carryOut(job)) });
      } catch (error) {
        // It is as it was before, or a repository is away; then it is tried again at the next start.
        if (!(error instanceof ProblemError)) logFault('finishing what was broken off', error);
      }
    }
    return found;
  }

  /** Not when the user already knows that it is half done. */
  private isWaiting({ id }: Job) {
    const item = this.store.item(id);
    return item?.kind === 'result' && item.state === 'open';
  }
}

const resultName = (turnId: string) => `result-${turnId}`;
const accepted = ({ repositoryId, to, branch, newer }: Extract<Job, { kind: 'accept' }>['takes'][number]): Accepted => ({ repositoryId, commit: to, branch, newer });
const wasLeftOut = (result: Item | undefined, repositoryId: string) => result?.kind === 'result' && result.repositories.some((one) => one.repositoryId === repositoryId && one.gaps.includes('submodules'));
/** The deepest folder that has all of these in it. */
const folderAround = (folders: string[]) => folders.reduce((around, folder) => {
  let one = around;
  while (!isInside(one, folder)) one = dirname(one);
  return one;
});
const works = (work: Promise<unknown>) => work.then(() => true, () => false);
const namesOf = (paths: string[]) => `${paths.slice(0, 5).join(', ')}${paths.length > 5 ? ` and ${paths.length - 5} more` : ''}`;

function halfDone(error: unknown, accepted: string[], stuckIn: string | null): Problem {
  const names = error instanceof InTheWay ? namesOf(error.paths) : null;
  const why = names ? `${names} changed since then` : error instanceof ProblemError ? error.message.replace(' Nothing was changed.', '').replace(/\.$/, '') : 'something went wrong';
  const has = accepted.length ? ` Only ${accepted.join(' and ')} ${accepted.length === 1 ? 'has' : 'have'} the work.` : '';
  return {
    code: 'cannot-accept',
    message: `Accept was broken off, because ${why}.${has}${stuckIn ? ` It could not be finished or undone in ${stuckIn}: a part of the work is there as changes that are not committed.` : ''}`,
    fix: names ? `Commit or undo your change in ${names}, then accept the rest.` : 'Accept the rest again.',
  };
}
