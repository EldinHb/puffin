import type { Accepted, Stands } from './copies.ts';
import type { Store } from './store.ts';
import type { Chat, ChatBranch, ChatRepository } from '../protocol/index.ts';

// Which branches a chat made, and on which one it stands. How they are now is for `Copies.branches`.

export interface BranchPlace {
  repositoryId: string;
  /** Null is the default branch. */
  branch: string | null;
}
export type Targets = { repositoryId: string; branch: string | null }[];

const SHARED = /^(main|master|develop|development|dev|trunk|staging|production|releases?\/.+|release-.+)$/i;
/** Whether people share a branch with this name. */
export const isSharedName = (name: string) => SHARED.test(name);

/** Others could push what the copy began on, and which commit that was does not matter any more. */
const UNKNOWN = 'a pull request';

const withBranch = (known: ChatBranch[], one: ChatBranch) => (known.some(({ name }) => name === one.name) ? known : [...known, one]);

/** The pull request that the chat began on. What the chat has to know to go back there stays, also when it goes on elsewhere. */
export function withPull(known: ChatBranch[], onPull: ChatRepository['onPull']): ChatBranch[] {
  if (!onPull) return known;
  const { number, remote, branch } = onPull;
  const all = known.some(({ name }) => name === branch) ? known : [{ name: branch, base: null }, ...known];
  return all.map((one) => (one.name === branch && !one.onPull ? { ...one, onPull: { number, remote } } : one));
}

/** With all branches that this chat made, also before Puffin wrote those down, and the pull requests that it opened from them. */
export function withBranches(store: Store, chat: Chat): Chat {
  const items = store.items(chat.id);
  const repositories = chat.repositories.map((one): ChatRepository => {
    const id = one.repositoryId;
    let branches = one.branches ?? [];
    // It began there, so that one belongs to it too.
    branches = withPull(branches, one.onPull);
    for (const item of items) {
      if (item.kind !== 'result') continue;
      const accepted = item.repositories.find(({ repositoryId }) => repositoryId === id)?.accepted;
      if (accepted?.isNewBranch) branches = withBranch(branches, { name: accepted.branch, base: null });
    }
    for (const item of items) {
      if (item.kind !== 'pull-request') continue;
      const draft = item.drafts.find(({ repositoryId }) => repositoryId === id);
      const opened = draft?.opened;
      if (opened) branches = branches.map((it) => (it.name === draft.branch && !it.pull ? { ...it, pull: { number: opened.number, url: opened.url } } : it));
    }
    return branches.length ? { ...one, branches } : one;
  });
  return { ...chat, repositories };
}

/** What the chat does next belongs on the branch that it made. */
export function afterNewBranch(chat: Chat, accepted: Pick<Accepted, 'repositoryId' | 'branch' | 'isNewBranch' | 'base' | 'first'>[]): Chat {
  const repositories = chat.repositories.map((one) => {
    const made = accepted.find(({ repositoryId, isNewBranch }) => isNewBranch && repositoryId === one.repositoryId);
    if (!made || !one.worktree) return one;
    return { ...one, branches: withBranch(one.branches ?? [], { name: made.branch, base: made.base ?? null, ...(made.first && { first: made.first }) }), worktree: { ...one.worktree, target: made.branch } };
  });
  return { ...chat, repositories };
}

/**
 * Whether others can have written what is in this copy, without the user having taken it in. Then the hooks, allow rules and MCP servers of the project stay
 * off. That never ends: files that git ignores, such as packages, and what the agent read stay in the chat, whatever branch it goes to.
 */
export const hasOfOthers = ({ onPull, onRemote, isAsPulled }: ChatRepository) => onPull !== undefined || (onRemote !== undefined && !isAsPulled);

/** The copies are on these from here on. What the chat had stays in the list, also when it began on a pull request. */
export function standsOn(chat: Chat, to: Stands[]): Chat {
  const repositories = chat.repositories.map((one): ChatRepository => {
    const next = to.find(({ repositoryId }) => repositoryId === one.repositoryId);
    if (!next || !one.worktree) return one;
    const { onPull, ...rest } = one;
    const isOff = hasOfOthers(one) || next.onPull !== undefined || (next.onRemote !== undefined && !next.isAsPulled);
    const onRemote = next.onRemote ?? one.onRemote ?? (onPull && UNKNOWN);
    return { ...rest, ...(onRemote && { onRemote, isAsPulled: isOff ? undefined : true }), ...(next.onPull && { onPull: next.onPull }), worktree: { ...one.worktree, target: next.branch } };
  });
  return { ...chat, repositories };
}

/** An Accept made these commits just now. */
export function withLast(chat: Chat, made: { repositoryId: string; branch: string; title: string }[]): Chat {
  const repositories = chat.repositories.map((one) => {
    const it = made.find(({ repositoryId }) => repositoryId === one.repositoryId);
    return it && one.branches ? { ...one, branches: one.branches.map((branch) => (branch.name === it.branch ? { ...branch, last: { title: it.title, at: Date.now() } } : branch)) } : one;
  });
  return { ...chat, repositories };
}

export const targetsOf = (chat: Chat): Targets => chat.repositories.flatMap(({ repositoryId, worktree }) => (worktree ? [{ repositoryId, branch: worktree.target }] : []));

/** Undefined, as in turns from before Puffin wrote it down, changes nothing. */
export function onTargets(chat: Chat, targets: Targets | undefined): Chat {
  const repositories = chat.repositories.map((one) => {
    const to = targets?.find(({ repositoryId }) => repositoryId === one.repositoryId);
    return to && one.worktree ? { ...one, worktree: { ...one.worktree, target: to.branch } } : one;
  });
  return { ...chat, repositories };
}
