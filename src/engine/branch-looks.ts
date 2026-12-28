import { isSharedName, withBranches } from './chat-branches.ts';
import { branchesIn, isMergedHere, placeOf, stateOf, trackingOf, type Branches } from './branch-state.ts';
import { noted } from './branch-records.ts';
import type { StateOf } from './branch-refusals.ts';
import type { PullNow, PullOf } from './copies.ts';
import { git } from './git.ts';
import { logFault } from './log.ts';
import { tipOf, type RemoteBranch } from './push.ts';
import type { Store } from './store.ts';
import { ProblemError, toProblem, visible, type BranchesOf, type Chat, type ChatBranch, type ChatRepository, type Problem } from '../protocol/index.ts';

/** How long an Accept or a list waits for a remote, in milliseconds. */
const LONGEST_LOOK = 15_000;
const MOST_SUBJECTS = 20;

/** What a remote said last. */
interface Seen {
  tip: string | null;
  /** The remote said that it has no such branch. */
  isGone: boolean;
  /** What was known here then. After a fetch or a push that says more. */
  tracking: string | null;
}

/** How the branches of chats are, here and on their remotes. */
export class BranchLooks {
  private readonly seen = new Map<string, Seen>();
  /** The remote with the pull request of a branch, for one that git does not know there: somebody pushed it from another clone. */
  private readonly found = new Map<string, string>();
  pullOf: PullOf | undefined;

  constructor(private readonly store: Store) {}

  /** All to which the work of this chat can go. */
  async list(chat: Chat, one: ChatRepository, repository: string, looks: boolean): Promise<BranchesOf> {
    const all = await branchesIn(repository);
    const target = one.worktree?.target ?? null;
    const open = [...all.heads].find(([, { isOpen }]) => isOpen)?.[0] ?? null;
    const own = (one.branches ?? []).toReversed();
    const names = [...new Set([target, ...own.map(({ name }) => name), open, all.trunk])].filter((name) => name !== null);
    let problem: Problem | null = null;
    const branches = await Promise.all(names.map(async (name) => {
      const made = own.find((it) => it.name === name);
      const now = await this.stateOf(chat, one.repositoryId, repository, all, name, made, looks && made !== undefined);
      problem ??= now.problem;
      const { state, pull, toPush, isMerged } = now;
      const isDefault = name === all.trunk;
      const head = all.heads.get(name);
      const last = head ? { title: head.title, at: head.at } : made?.last;
      return { name, base: made?.base ?? null, ...(last && { last }), isOnRemote: this.placeOf(one.repositoryId, all, name) !== null || (!head && state === 'here'), isOfChat: made !== undefined, isOpen: name === open, isDefault, isShared: isDefault || isSharedName(name), state, ...(isMerged && { isMerged }), ...(pull && { pull }), ...(toPush && { toPush }) };
    }));
    return { repositoryId: one.repositoryId, hasRemote: all.remotes.length > 0, target, branches, problem };
  }

  /** Where this branch is on a remote of the user, as far as git knows here, or else as its pull request said. */
  placeOf(repositoryId: string, all: Branches, name: string): RemoteBranch | null {
    const remote = this.found.get(keyOf(repositoryId, name));
    return placeOf(all, name) ?? (remote !== undefined && all.remotes.includes(remote) ? { remote, branch: name } : null);
  }

  /** `there` is the newest commit on the remote that anybody knows of. The `problem` says why Puffin could not look. */
  async stateOf(chat: Chat, repositoryId: string, repository: string, all: Branches, name: string, made: ChatBranch | undefined, looks: boolean): Promise<StateOf & { there: string | null; problem: Problem | null }> {
    const place = this.placeOf(repositoryId, all, name) ?? (made?.onPull ? { remote: made.onPull.remote, branch: name } : null);
    const tracking = trackingOf(all, place);
    const key = keyOf(repositoryId, name);
    let problem: Problem | null = null;
    let known = made?.pull;
    if (looks) {
      const before = this.seen.get(key);
      const asked = this.pull(repositoryId, name, known?.url, made?.first);
      const looked = async () => {
        if (place) return this.tip(repository, place);
        const pull = await asked.catch(() => null); // What went wrong is told below.
        return pull?.state === 'open' && all.remotes.includes(pull.remote) ? this.tip(repository, { remote: pull.remote, branch: name }) : null;
      };
      const [tip, pull] = await Promise.allSettled([looked(), asked]);
      // Only what the remote itself said counts: without that nobody knows what is in the pull request.
      if (tip.status === 'fulfilled' && !tip.value) this.found.delete(key);
      else if (tip.status === 'fulfilled' && !place && pull.status === 'fulfilled' && pull.value) this.found.set(key, pull.value.remote);
      for (const one of [tip, pull]) if (one.status === 'rejected') problem ??= toProblem(one.reason);
      const seen = { tip: tip.status === 'fulfilled' ? tip.value : (before?.tracking === tracking ? before.tip : tracking), isGone: tip.status === 'fulfilled' && tip.value === null, tracking }; // A fetch or a push since says more than an older look.
      this.seen.set(key, seen);
      if (pull.status === 'fulfilled' && pull.value) known = { ...this.note(chat.id, repositoryId, name, pull.value), seenAt: Date.now() };
    }
    const seen = this.seen.get(key);
    const there = seen && seen.tracking === tracking ? seen.tip : tracking;
    const here = all.heads.get(name)?.commit ?? null;
    const state = !here && made?.onPull && !seen?.isGone ? 'here' : await stateOf(repository, here, there, tracking);
    const pull = known && pullIn(known);
    const isMerged = !pull && made !== undefined && (await isMergedHere(repository, all, made));
    const toPush = pull && (pull.state === 'open' || pull.state === 'unknown') && here && there && state === 'ahead' ? await this.toPush(chat, repositoryId, repository, name, here, there) : null;
    return { state, there, problem, ...(isMerged && { isMerged }), ...(pull && { pull }), ...(toPush && { toPush }) };
  }

  /** The last work of the chat that went into this branch. */
  newestAccepted(chatId: string, repositoryId: string, name: string) {
    return this.store.items(chatId).flatMap((item) => (item.kind === 'result' ? item.repositories.filter((one) => one.repositoryId === repositoryId && one.accepted?.branch === name).map((one) => ({ commit: one.accepted!.commit, result: { turnId: item.turnId, itemId: item.id } })) : [])).at(-1);
  }

  /** What is not on the remote yet: up to the newest accepted work of the chat, and when that is there, up to the last commit. */
  private async toPush(chat: Chat, repositoryId: string, repository: string, name: string, tip: string, there: string) {
    const accepted = this.newestAccepted(chat.id, repositoryId, name);
    // The user, or another chat, can have commits there too. The user can also have taken the accepted one out of the branch.
    for (const { commit, result } of [...(accepted ? [accepted] : []), { commit: tip, result: undefined }]) {
      const range = [commit, `^${there}`];
      const [count, isOut] = await Promise.all([git(repository, ['rev-list', '--count', ...range]), git(repository, ['rev-list', '--count', commit, `^${tip}`])]).catch(() => ['0', '1']);
      if (!Number(count) || Number(isOut)) continue;
      const subjects = (await git(repository, ['log', '--format=%s', `--max-count=${MOST_SUBJECTS}`, ...range])).split('\n').filter(Boolean).map((one) => visible(one));
      return { commit, count: Number(count), subjects, ...(result && { result }) };
    }
    return null;
  }

  private tip = async (repository: string, place: RemoteBranch | null) => (place ? tipOf(repository, place, AbortSignal.timeout(LONGEST_LOOK)) : null);

  private async pull(repositoryId: string, name: string, url: string | undefined, first: string | undefined): Promise<PullNow | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProblemError('github-unavailable', 'GitHub did not answer in time.', 'Look whether you are online, then try again.')), LONGEST_LOOK);
    });
    return Promise.race([this.pullOf?.(repositoryId, name, url, first) ?? null, late]).finally(() => clearTimeout(timer));
  }

  /** Written down, so that the chat still knows it without a connection and when the branch is gone. */
  private note(chatId: string, repositoryId: string, name: string, { number, url, state }: PullNow): NonNullable<ChatBranch['pull']> {
    const chat = this.store.chat(chatId);
    const known = chat && withBranches(this.store, chat).repositories.find((one) => one.repositoryId === repositoryId)?.branches;
    const before = known?.find((one) => one.name === name)?.pull;
    const pull = noted(before, { number, url, state });
    if (!chat || !known || JSON.stringify(before) === JSON.stringify(pull)) return pull;
    try {
      this.store.putChat({ ...chat, repositories: chat.repositories.map((one) => (one.repositoryId === repositoryId ? { ...one, branches: known.map((it) => (it.name === name ? { ...it, pull } : it)) } : one)) });
    } catch (error) {
      logFault('keeping what became of a pull request', error); // The next look finds it again.
    }
    return pull;
  }
}

const keyOf = (repositoryId: string, name: string) => `${repositoryId}\0${name}`;

/** As somebody saw it last. */
export const pullIn = ({ number, url, seenAt, endedAt, wasMerged }: NonNullable<ChatBranch['pull']>): NonNullable<StateOf['pull']> => ({
  number, url, state: endedAt !== undefined ? (wasMerged ? 'merged' : 'closed') : seenAt === undefined ? 'unknown' : 'open', ...(seenAt !== undefined && { seenAt }),
});
