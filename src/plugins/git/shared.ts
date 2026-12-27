import type { Host } from '../../plugin-api/index.ts';
import { ProblemError, type Item, type PullRequestItem, type ReviewItem } from '../../protocol/index.ts';
import type { GitHub } from './github.ts';
import type { Outward } from './outward.ts';
import type { OwnGit } from './own.ts';

/** What the parts of this plugin about GitHub work with. */
export interface Tools {
  host: Host;
  github: GitHub;
  /** All that others can see goes through here. */
  out: Outward;
  own: OwnGit;
  topOf: (repositoryId: string) => Promise<string>;
  /** The engine stays for this, also when all windows are closed. */
  during: <T>(what: string, work: () => Promise<T>) => Promise<T>;
  /** For work that goes on after its call. */
  goOn: (work: Promise<void>) => void;
}

export interface ItemId {
  chatId: string;
  turnId: string;
  itemId: string;
}

export function findItem<K extends Item['kind']>(host: Host, { chatId, turnId, itemId }: ItemId, kind: K): Extract<Item, { kind: K }> {
  const item = host.chats.item(itemId);
  if (item?.kind !== kind || item.chatId !== chatId || item.turnId !== turnId) throw new ProblemError('not-found', 'This does not exist any more.');
  return item as Extract<Item, { kind: K }>;
}

export function openItem<K extends 'pull-request' | 'review'>(host: Host, id: ItemId, kind: K): Extract<Item, { kind: K }> {
  const item: PullRequestItem | ReviewItem = findItem<'pull-request' | 'review'>(host, id, kind);
  if (item.state !== 'open') throw new ProblemError('already-answered', 'This was already answered.');
  return item as Extract<Item, { kind: K }>;
}

/** Lets what is asked about one item go one after another, also when it is asked twice. */
export class OnePerItem {
  private readonly last = new Map<string, Promise<unknown>>();

  run<T>(itemId: string, work: () => Promise<T>): Promise<T> {
    const next = (this.last.get(itemId) ?? Promise.resolve()).then(work);
    const ended = next.catch(() => {});
    this.last.set(itemId, ended);
    void ended.then(() => this.last.get(itemId) === ended && this.last.delete(itemId));
    return next;
  }
}

/** With the line that says who wrote it. The user can take it out. */
export const signed = (text: string, signature: string) => [text.trim(), signature].filter(Boolean).join('\n\n');
