import { withBranches, withPull } from './chat-branches.ts';
import { branchesIn, isMergedHere } from './branch-state.ts';
import { orElse, repositoryOf } from './git.ts';
import { logFault } from './log.ts';
import type { Store } from './store.ts';
import { ProblemError, type Change, type Chat, type ChatBranch } from '../protocol/index.ts';

/** What happens within this time is one look, in milliseconds. */
const TOGETHER = 1000;
const FOUND = 'branches-found';

/** What a list of pull requests says of one. */
export interface PullSeen {
  branch: string;
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  /** The commit that it has on the remote. */
  head: string;
}

/** While nothing changes, this is how often it is written down that somebody looked, in milliseconds. */
const SEEN_AGAIN = 5 * 60_000;

/** What a look at a pull request makes of what is written down with its branch. */
export function noted(before: ChatBranch['pull'], { number, url, state }: Pick<PullSeen, 'number' | 'url' | 'state'>): NonNullable<ChatBranch['pull']> {
  const now = Date.now();
  if (before?.url === url) {
    const was = before.endedAt === undefined ? 'open' : before.wasMerged ? 'merged' : 'closed';
    if (was === 'merged') return before; // Nobody takes that back.
    if (was === state && before.seenAt !== undefined && now - before.seenAt < SEEN_AGAIN) return before;
    if (was === state) return { ...before, seenAt: now };
  }
  return { number, url, seenAt: now, ...(state !== 'open' && { endedAt: now, wasMerged: state === 'merged' }) };
}

/**
 * Keeps what the records of all chats say about their branches as it is now, so that a list of chats needs no question. One look is one
 * command for each repository, however many chats it has, and only what changed is written. No remote is asked.
 */
export class BranchRecords {
  private timer: NodeJS.Timeout | undefined;
  private looking: Promise<void> | null = null;
  private isLate = false;
  private hasStopped = false;

  constructor(private readonly store: Store, private readonly hasWindows: () => boolean) {}

  /** Chats from before Puffin wrote their branches down. Once, because it reads all that is in them. */
  start() {
    if (this.store.setting(FOUND) === null) {
      for (const id of this.store.chatsWithNewBranch()) this.find(id);
      this.store.setSetting(FOUND, 'yes');
    }
    this.acted();
  }

  /** Writes down what the items of a chat say. */
  private find(chatId: string) {
    const chat = this.store.chat(chatId);
    if (!chat) return;
    this.change(chat, withBranches(this.store, chat));
  }

  private change(before: Chat, after: Chat) {
    if (JSON.stringify(before.repositories) !== JSON.stringify(after.repositories)) this.store.putChat(after);
  }

  saw(change: Change) {
    if (this.hasStopped) return;
    if (change.type === 'item' && change.item.kind === 'pull-request' && change.item.drafts.some(({ opened }) => opened)) this.find(change.item.chatId);
    if (change.type === 'chat' && change.chat.repositories.some(({ branches, onPull }) => (branches ?? []).some(({ last, isGone, onPull: began }) => !last && !isGone && !began) || (onPull && !branches))) this.acted();
  }

  /** Somebody can have changed a branch. */
  readonly acted = () => {
    if (this.hasStopped) return;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.look();
    }, TOGETHER);
  };

  look(): Promise<void> {
    if (this.looking) {
      this.isLate = true;
      return this.looking;
    }
    if (!this.hasWindows()) return Promise.resolve(); // Nobody sees it, and a window that comes is told.
    this.looking = this.lookNow().catch((error: unknown) => logFault('looking at the branches of the chats', error)).finally(() => {
      this.looking = null;
      if (this.isLate) this.acted();
      this.isLate = false;
    });
    return this.looking;
  }

  private async lookNow() {
    const all = this.store.chats().filter((chat) => !chat.lead);
    const ids = new Set(all.flatMap(({ repositories }) => repositories.filter(({ branches, onPull }) => branches?.length || onPull).map(({ repositoryId }) => repositoryId)));
    for (const id of ids) {
      const folder = this.store.repository(id)?.folder;
      if (!folder) continue;
      const now = await repositoryOf(folder).then(async (top) => ({ top, ...(await branchesIn(top)) })).catch((error: unknown) => {
        if (!(error instanceof ProblemError) && !this.hasStopped) logFault('looking at the branches of a repository', error);
        return null; // Such as on a disk that is away. What is known stays.
      });
      if (!now) continue;
      const merged = new Set<string | undefined>();
      for (const { repositories } of all) for (const one of repositories) if (one.repositoryId === id) for (const it of one.branches ?? []) {
        if (it.first && !it.pull && (await isMergedHere(now.top, now, it).catch(orElse(false)))) merged.add(it.first);
      }
      for (const { id: chatId } of all) {
        if (this.hasStopped || !this.store.isOpen) return;
        const chat = this.store.chat(chatId); // As it is now, because git took a moment.
        if (!chat || chat.removedAt !== null) continue;
        this.change(chat, { ...chat, repositories: chat.repositories.map((one) => {
          if (one.repositoryId !== id || (!one.branches?.length && !one.onPull)) return one;
          return { ...one, branches: withPull(one.branches ?? [], one.onPull).map((it) => asIn(now.heads.get(it.name), it, merged.has(it.first))) };
        }) });
      }
    }
  }

  /** From a list that Puffin asked GitHub for anyway. An old pull request can have the name of a new branch, so without its `url` its commit has to be there. */
  async pullsSeen(repositoryId: string, pulls: PullSeen[]) {
    const isAbout = (chat: Chat) => chat.repositories.some((one) => one.repositoryId === repositoryId && one.branches?.some(({ name }) => pulls.some(({ branch }) => branch === name)));
    const chats = this.store.chats().filter(isAbout);
    const folder = this.store.repository(repositoryId)?.folder;
    if (!chats.length || !folder) return;
    const now = await repositoryOf(folder).then((top) => branchesIn(top)).catch((error: unknown) => {
      if (this.hasStopped) return null;
      throw error;
    });
    if (!now) return;
    const { heads, tracking } = now;
    const known = new Set([...tracking.values(), ...[...heads.values()].map(({ commit }) => commit)]);
    for (const { id } of chats) {
      const chat = this.store.isOpen ? this.store.chat(id) : undefined;
      if (!chat || this.hasStopped) continue;
      this.change(chat, { ...chat, repositories: chat.repositories.map((one) => (one.repositoryId !== repositoryId || !one.branches ? one : { ...one, branches: one.branches.map((it) => {
        const about = pulls.filter(({ branch }) => branch === it.name);
        const pull = about.find(({ url }) => url === it.pull?.url) ?? about.find(({ state, head }) => state === 'open' && known.has(head));
        // An open one that somebody made counts, and the end of an older one does not.
        const next = about.find((other) => other !== pull && other.state === 'open' && known.has(other.head) && pull?.state !== 'open') ?? pull;
        return next ? { ...it, pull: noted(it.pull, next) } : it;
      }) })) });
    }
  }

  stop() {
    this.hasStopped = true;
    clearTimeout(this.timer);
  }
}

/** The branch of a pull request that the chat began on can be only on the remote. That is not gone. One that is merged stays so when it is gone. */
const asIn = (now: { title: string; at: number } | undefined, one: ChatBranch, isMerged: boolean): ChatBranch =>
  (now ? { ...one, isGone: undefined, isMerged: isMerged || undefined, last: { title: now.title, at: now.at } } : { ...one, isGone: !one.onPull || undefined });
