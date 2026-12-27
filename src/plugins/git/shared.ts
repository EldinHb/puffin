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

/** What goes out by a rule goes one after the other, so that each sees what the one before did. */
export class OneByOne {
  private readonly waiting = new Set<string>();
  private last: Promise<void> = Promise.resolve();
  constructor(private readonly tools: Pick<Tools, 'goOn'>) {}

  add(url: string, work: () => Promise<void>) {
    if (this.waiting.has(url)) return;
    this.waiting.add(url);
    const next = this.last.then(work).finally(() => void this.waiting.delete(url));
    this.last = next.catch(() => {});
    this.tools.goOn(next);
  }
}

export const listed = (names: string[]) => new Intl.ListFormat('en-GB').format(names);

/** So many agents work or read for pull requests at the same time. The others wait for their turn. */
export class AtOnce {
  /** By address of the pull request. */
  private readonly now = new Set<string>();
  private readonly waiting: (() => void)[] = [];
  constructor(private readonly most: number) {}

  has = (url: string) => this.now.has(url);
  /** False when it has to wait. */
  take(url: string): boolean {
    if (!this.now.has(url) && this.now.size >= this.most) return false;
    this.now.add(url);
    return true;
  }
  give(url: string) {
    if (this.now.delete(url)) for (const tell of this.waiting) tell();
  }
  onFree = (tell: () => void) => void this.waiting.push(tell);
}

/** From here on agents leave the rest of the week to the user, in percent. */
const PART = 80;
/** Throws while the rest of the week is for the user. */
export function checkPart(host: Host, { leavesPart }: { leavesPart: boolean }, agentId: string, modelId: string) {
  if (!leavesPart) return;
  const agent = host.agents.get(agentId);
  const full = agent?.subscription?.windows.find(({ name, usedPercent, resetsAt }) => {
    const [week, ofModel] = name.split(', ');
    return week === 'Week' && (!ofModel || modelId.toLowerCase().includes(ofModel.toLowerCase())) && usedPercent >= PART && (resetsAt === null || resetsAt > Date.now());
  });
  if (full) throw new ProblemError('over-limit', `${Math.round(full.usedPercent)}% of the week of ${agent!.name} is used, and the rest is for you.`, 'Agents go on with pull requests when a new week begins. You can change that in Settings, Pull requests.');
}

/** Nobody says yes to what they did not see, so a yes names exactly what goes out: the commit, and each answer or comment. */
export const lookAgain = () => new ProblemError('outdated', 'Look at it again, it changed.', 'Nothing was sent. What is there now is shown.');
interface Named {
  commit?: string | null;
  ids: string[];
}
export function mustName(given: Named, there: Named) {
  if (given.commit !== (there.commit ?? null) || given.ids.length !== there.ids.length || new Set(given.ids).size !== given.ids.length || !given.ids.every((one) => there.ids.includes(one))) throw lookAgain();
}

/** With the line that says who wrote it. The user can take it out. */
export const signed = (text: string, signature: string) => [text.trim(), signature].filter(Boolean).join('\n\n');

type Projects = { id: string; repositories: { repositoryId: string }[] }[];
/** The one that has only this, or else the first. */
export function projectOf<T extends Projects[number]>(projects: T[], repositoryId: string): T | undefined {
  const all = projects.filter(({ repositories }) => repositories.some((one) => one.repositoryId === repositoryId));
  return all.find(({ repositories }) => repositories.length === 1) ?? all[0];
}
