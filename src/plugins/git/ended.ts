import type { BranchSide, MergedBranch, TopicValue } from '../../plugin-api/index.ts';
import { isSharedName, ProblemError, toProblem, type Source } from '../../protocol/index.ts';
import { addressIn, pushAddressOf } from './address.ts';
import type { Place, Worker } from './all-pulls.ts';
import type { After, EndedPull, git as contract, Side } from './contract.ts';
import { isSame, named, type Address } from './github.ts';
import { askNow, type Facts, type Now } from './pull-facts.ts';
import { readLink } from './questions.ts';
import { lookAgain, OnePerItem, type Tools } from './shared.ts';

// What becomes of a pull request of the user after it is merged or closed: what the user sees of it for good, and the
// removal of its branch when they chose that. Who merged it does not matter: Puffin, GitHub by itself, or somebody on
// the website, also while Puffin was off.
//
// The choice is kept by the address of the pull request. When it ends, one record takes the place of the choice, and it
// stays. Which sides are still to go is written down before anything goes, and a side only goes at exactly the commit
// that was merged, so after a crash it goes on without removing anything twice or anything else.

/** The user chose that the branch of this one goes after its merge. */
const CHOICE = 'removes:';
/** What they chose last in this repository, with what it was about (`Last`). A new pull request begins with it. */
const LAST = 'removes-last:';
/** One of the user that was open, so that it is asked about when it is not any more, also after a restart. */
const MINE = 'mine:';
const ENDED = 'ended:';
/** So often a pull request is asked about again while something is not known. */
const AGAIN = 5 * 60_000;
/** So often what is in a chat is looked at again when it is opened. */
const LOOK = 60_000;

const INTO = 'query Into($owner: String!, $name: String!, $base: String!) { repository(owner: $owner, name: $name) { pullRequests(baseRefName: $base, states: OPEN, first: 1) { nodes { number } } } }';

const WAITS = 'Waits while pull requests are paused.';
const CLOSED: Side = { is: 'stays', why: 'It was closed without being merged, so Puffin left its branches as they are.', canRemove: false };
const FORK = 'Its branch is in another repository, so Puffin does not remove it.';
const SHARED = 'Puffin does not remove the default branch or a branch that people share.';
const intoIt = (number: number) => `Pull request #${number} is open and goes into it, so it stays.`;
const WHICH: Side = { is: 'stays', why: 'Puffin cannot tell in which of your folders this branch is to go, so it stays on this computer. Remove it there yourself.', canRemove: false };
const OTHER: Side = { is: 'stays', why: 'Puffin removes it only in the folder that the pull request was opened from, and this chat has it in another one.', canRemove: false };

type Where = 'here' | 'there';

/** As the fields of `Choice` of the same names. */
type Last = Pick<Choice, 'onlyHere'>;

interface Choice {
  repositoryId: string;
  /** As GitHub dates it: one that was opened again after this is not the one that they chose about. */
  since: number;
  /** GitHub removed branches there by itself then, so the user was told that this is about the one on this computer. */
  onlyHere: boolean;
}

interface Kept extends Omit<EndedPull, 'there' | 'here'> {
  there: Side;
  here: Side;
  /** The folder that `here` is about. Null when that cannot be told, and absent before anybody looked. */
  hereId?: string | null;
  /** The commit that was merged. */
  head: string;
  /** The branch is in another repository than the pull request. */
  isFork: boolean;
  chatId: string | null;
  /** The sides that go by themselves: as the user chose or clicked, each until there is an answer for it. */
  due: Where[];
  /** Puffin began to remove the one on the remote, so when it is not there any more it is gone by that. */
  isBegunThere?: true;
}
interface Lists {
  find(url: string): { place: Place; facts: Facts } | undefined;
  openOf(repositoryId: string): Facts[];
  homeOf(url: string): string | null;
  changed(): void;
  wake(): void;
}
type Value = TopicValue<typeof contract, 'endedPulls'>;

export class Ended implements Worker {
  private readonly inTurn = new OnePerItem();
  /** By address: when GitHub or git was asked about it last. */
  private readonly asked = new Map<string, number>();
  private readonly followers = new Set<{ chatId: string; told: string; send: (value: Value) => void }>();
  /** By address, as a look said it: the list can be from before that. */
  private readonly lastReopened = new Map<string, number>();
  /** By key of the store: how often the user wrote it, so that a refusal takes back only its own. */
  private readonly written = new Map<string, number>();
  /** By address: how often the user chose it apart from a merge. */
  private readonly clicks = new Map<string, number>();
  private hasStopped = false;

  constructor(
    private readonly tools: Tools,
    private readonly list: () => Lists,
    /** Where a link of a pull request leads, only in a repository of the user. */
    private readonly locate: (url: string) => Promise<{ at: Address; number: number; repositoryId: string }>,
    private readonly folders: {
      /** The folder that it was opened from. Null when it was made elsewhere. */
      madeIn(url: string): string | null;
      /** All folders of the user of this repository. */
      foldersOf(at: Address): Promise<string[]>;
    },
  ) {}

  stop() {
    this.hasStopped = true;
  }

  doing = () => null;

  private get = (url: string) => this.tools.host.store.get(ENDED + url) as Kept | undefined;
  private put = (url: string, kept: Kept) => {
    this.tools.host.store.write({ [ENDED + url]: kept });
    this.told();
  };
  private keys = <T>(prefix: string) => this.tools.host.store.list(prefix).map(({ key, value }) => ({ url: key.slice(prefix.length), value: value as T }));
  /** True when it was not asked about for this long, and then it counts as asked now. */
  private isDue(url: string, after = AGAIN): boolean {
    if ((this.asked.get(url) ?? 0) > Date.now() - after) return false;
    this.asked.set(url, Date.now());
    return true;
  }

  // ---- The choice ----

  /** A removal or a choice of one waits, so Puffin looks at this repository, also when agents are off there. */
  isAwaited = (repositoryId: string) => this.keys<{ repositoryId: string }>(CHOICE).some(({ value }) => value.repositoryId === repositoryId) || this.keys<Kept>(ENDED).some(({ value }) => value.repositoryId === repositoryId && isPending(value));

  private choiceOf = (repositoryId: string, { url, updatedAt, deletesBranch }: Facts): Choice => ({ repositoryId, since: Math.max(updatedAt, this.lastReopened.get(url) ?? 0), onlyHere: deletesBranch });

  /** Closed and opened again since the user chose it: that choice was about how it was before. */
  reopened(url: string, at: number | null): void {
    if (at === null) return;
    this.lastReopened.set(url, at);
    const choice = this.tools.host.store.get(CHOICE + url) as Choice | undefined;
    if (!choice || at <= choice.since) return;
    this.tools.host.store.write({ [CHOICE + url]: undefined });
    this.list().changed();
  }

  /** Why its branch cannot be deleted, or null. */
  notOf({ url, branch, trunk, from, repository }: Facts, repositoryId: string): string | null {
    if (from?.toLowerCase() !== repository.toLowerCase()) return FORK;
    if (branch === trunk || isSharedName(branch)) return SHARED;
    const into = this.list().openOf(repositoryId).find((one) => one.url !== url && one.repository === repository && one.base === branch);
    return into ? intoIt(into.number) : null;
  }

  afterOf = (facts: Facts, repositoryId: string): After => {
    const not = this.notOf(facts, repositoryId);
    return { removes: not === null && this.tools.host.store.get(CHOICE + facts.url) !== undefined, byGitHub: facts.deletesBranch, not };
  };

  /** Throws when the branch of this open one cannot be removed. */
  checkRemovable(url: string): void {
    const found = this.list().find(url);
    if (!found?.facts.isMine) throw new ProblemError('invalid', 'This is not an open pull request of yours.');
    const not = this.notOf(found.facts, found.place.repositoryId);
    if (not) throw new ProblemError('invalid', not);
  }

  /** What the user chooses: everything of it goes through here. */
  private choose(values: Record<string, unknown>) {
    for (const key of Object.keys(values)) this.written.set(key, (this.written.get(key) ?? 0) + 1);
    this.tools.host.store.write(values);
  }

  /** As the user chose it. It also counts as what they chose last in the repository. Returns what takes it back. */
  set(url: string, removes: boolean): () => void {
    const found = this.list().find(url);
    if (!found) return () => {};
    const { place: { repositoryId }, facts } = found;
    const values = { [CHOICE + url]: removes ? this.choiceOf(repositoryId, facts) : undefined, [LAST + repositoryId]: removes ? ({ onlyHere: facts.deletesBranch } satisfies Last) : undefined };
    const before = Object.keys(values).map((key) => [key, this.tools.host.store.get(key)] as const);
    this.choose(values);
    const mine = new Map(Object.keys(values).map((key) => [key, this.written.get(key)]));
    this.list().changed();
    return () => {
      // Not what was chosen again meanwhile, here or on another pull request.
      this.tools.host.store.write(Object.fromEntries(before.filter(([key]) => this.written.get(key) === mine.get(key))));
      this.list().changed();
    };
  }

  clicksOf = (url: string) => this.clicks.get(url) ?? 0;

  /** As a part of a merge or auto merge. While GitHub was asked, the user can have chosen otherwise, and then that counts. */
  setWith = (url: string, removes: boolean, clicks: number): (() => void) => {
    const isChosen = this.tools.host.store.get(CHOICE + url) !== undefined;
    if (this.clicksOf(url) !== clicks && isChosen !== removes) throw lookAgain();
    return this.set(url, removes);
  };

  setRemoves(url: string, removes: boolean): void {
    this.clicks.set(url, this.clicksOf(url) + 1);
    // Also while it just merged: it can be gone from the list, and not written down as ended yet.
    if (!removes && !this.list().find(url)) return this.takeBack(url);
    if (removes) this.checkRemovable(url);
    else if (!this.list().find(url)?.facts.isMine) throw new ProblemError('invalid', 'This is not an open pull request of yours.');
    this.set(url, removes);
  }

  private takeBack(url: string) {
    const kept = this.get(url);
    const repositoryId = kept?.repositoryId ?? (this.tools.host.store.get(MINE + url) as { repositoryId: string } | undefined)?.repositoryId;
    if (repositoryId === undefined) throw new ProblemError('invalid', 'This is not an open pull request of yours.');
    this.choose({ [CHOICE + url]: undefined, [LAST + repositoryId]: undefined });
    if (!kept) return;
    // What waited for its removal does not say any more that it will go. One that is being removed now goes on.
    const back = (side: Side): Side => (side.is === 'going' && side.canRemove ? { is: 'stays', why: null, canRemove: true } : side);
    this.put(url, { ...kept, due: [], there: back(kept.there), here: back(kept.here) });
  }

  // ---- After each look ----

  seen({ repositoryId }: Place, pulls: Facts[]) {
    if (this.hasStopped) return;
    for (const facts of pulls) if (facts.isMine && !facts.asOf) this.opened(repositoryId, facts);
    // Those that ended while Puffin was off, or before it was asked.
    for (const { url, value } of this.keys<{ repositoryId: string }>(MINE)) {
      if (value.repositoryId === repositoryId && !pulls.some((one) => one.url === url) && this.isDue(url)) this.tools.goOn(this.settle(url));
    }
    for (const { url, value } of this.keys<Kept>(ENDED)) {
      if (value.repositoryId === repositoryId && isPending(value) && !this.isHeld() && this.isDue(url)) this.tools.goOn(this.act(url));
    }
  }

  private opened(repositoryId: string, facts: Facts) {
    const { store } = this.tools.host;
    const { url } = facts;
    const wasEnded = this.get(url) !== undefined;
    if (wasEnded) {
      store.write({ [ENDED + url]: undefined });
      this.told();
    }
    if (store.get(MINE + url)) return;
    // One that was closed and is opened again does not get the choice back by itself.
    const last = store.get(LAST + repositoryId) as Last | undefined;
    // What was only about the one on this computer does not grow to the remote without a new tick.
    const isAsBefore = !wasEnded && last !== undefined && (!last.onlyHere || facts.deletesBranch) && this.notOf(facts, repositoryId) === null;
    store.write({ [MINE + url]: { repositoryId }, ...(isAsBefore && { [CHOICE + url]: this.choiceOf(repositoryId, facts) }) });
  }

  gone({ repositoryId }: Place, facts: Facts) {
    // A second folder of the same repository can see it go later.
    if (this.hasStopped || !facts.isMine || this.get(facts.url)) return;
    if (!this.tools.host.store.get(MINE + facts.url)) this.tools.host.store.write({ [MINE + facts.url]: { repositoryId } });
    this.asked.set(facts.url, Date.now());
    this.tools.goOn(this.settle(facts.url));
  }

  /** The user let everything go on. */
  judge() {
    for (const { url, value } of this.keys<Kept>(ENDED)) if (isPending(value)) this.tools.goOn(this.act(url));
  }

  private isHeld = () => this.tools.out.isPaused();

  /** It was open, and may not be any more. */
  private async settle(url: string) {
    await this.inTurn.run(url, async () => {
      const mine = this.tools.host.store.get(MINE + url) as { repositoryId: string } | undefined;
      if (!mine || this.get(url)) return;
      const { at, number } = readLink(url, null);
      const now = await askNow(this.tools.github, at, number).catch(unknown);
      if (now && now.state !== 'OPEN') this.end(url, now, mine.repositoryId);
    });
    await this.act(url);
  }

  /** In one step: the record, and that the choice and the open one are not there any more. */
  private end(url: string, now: Now, repositoryId: string) {
    const { facts, state } = now;
    const { number, repository, branch, base, head, title } = facts;
    const { host, out } = this.tools;
    const isMerged = state === 'MERGED';
    const source: Source = { kind: 'pull-request', url, repository, number, title };
    const choice = host.store.get(CHOICE + url) as Choice | undefined;
    const isChosen = isMerged && choice !== undefined && (now.reopenedAt ?? 0) <= choice.since && this.notOf(facts, repositoryId) === null;
    const due: Where[] = !isChosen ? [] : choice.onlyHere || facts.deletesBranch ? ['here'] : ['here', 'there'];
    const first = (where: Where): Side => (isMerged ? { is: due.includes(where) ? 'going' : 'unknown', why: null, canRemove: false } : CLOSED);
    const isMe = now.mergedBy?.toLowerCase() === now.login.toLowerCase();
    // Also one of which the engine ended before it heard that it was done.
    const byPuffin = isMerged && out.sent('merge', (one) => one === url).some(({ id, isDone }) => isDone || (isMe && id.endsWith(`:${head}`)));
    const kept: Kept = {
      source, repositoryId, state: isMerged ? 'merged' : 'closed', at: now.endedAt ?? Date.now(), by: isMerged ? now.mergedBy : null, byPuffin, commit: now.merged, base, branch, head,
      isFork: facts.from?.toLowerCase() !== repository.toLowerCase(), chatId: this.list().homeOf(url), due, there: first('there'), here: first('here'),
    };
    host.store.write({ [ENDED + url]: kept, [MINE + url]: undefined, [CHOICE + url]: undefined });
    host.pullsSeen(repositoryId, [{ branch, number, url, state: isMerged ? 'merged' : 'closed', head }]);
    this.told();
  }

  // ---- The removal ----

  /** Looks at both sides, and removes what is due. */
  private act(url: string): Promise<void> {
    return this.inTurn.run(url, () => this.actNow(url));
  }

  /** With a click it removes exactly the sides that the click names, and a pause does not hold it. */
  private async actNow(url: string, clicked?: Where[]) {
    const found = this.get(url);
    if (!found || found.state !== 'merged' || this.hasStopped) return;
    this.asked.set(url, Date.now());
    const { branch, head, chatId } = found;
    const { host, during } = this.tools;
    const at = readLink(url, null).at;
    const hereId = await this.folderOf(url, at);
    // Without it the one on the remote can still go, from the folder where it was seen.
    const repositoryId = hereId ?? found.repositoryId;
    const into = found.isFork ? null : await this.intoOf(at, branch);
    const not = found.isFork ? FORK : typeof into === 'number' ? intoIt(into) : into?.message ?? null;
    const wanted = (remove: Where[]): MergedBranch => ({
      branch, head, remove, isBegun: found.isBegunThere === true, by: clicked ? 'user' : 'yes', chatId,
      notThere: async (name, pushes) => not ?? this.otherThan(at, repositoryId, name, pushes),
    });
    /** GitHub did not say whether another one goes into it, so it does not go now. */
    const unsure = (side: BranchSide): BranchSide => (into !== null && typeof into !== 'number' ? { is: 'unknown', why: into.message, canRemove: true } : side);

    /** Without the folder, what was seen is about another one. */
    const hereOf = (before: Side, now: BranchSide): Side => (hereId !== null ? after(before, now) : before.is === 'removed' ? before : WHICH);

    const look = await host.mergedBranch(repositoryId, wanted([]));
    let kept = this.get(url); // The user can have chosen otherwise meanwhile.
    if (!kept) return;
    const sides = { there: after(kept.there, unsure(look.there)), here: hereOf(kept.here, look.here) };
    kept = { ...kept, hereId };
    const asked = clicked ?? kept.due;
    const removable = asked.filter((where) => isRemovable(sides[where]));
    const held = !clicked && this.isHeld();
    if (held && removable.length) {
      for (const where of removable) sides[where] = waits(sides[where]);
      return this.put(url, { ...kept, ...sides });
    }
    if (removable.length) {
      for (const where of removable) sides[where] = going(sides[where]);
      this.put(url, { ...kept, ...sides, ...(removable.includes('there') && { isBegunThere: true }) });
      const done = await during('removing a merged branch', () => host.mergedBranch(repositoryId, wanted(removable)));
      kept = this.get(url);
      if (!kept) return;
      sides.there = after(sides.there, unsure(done.there));
      sides.here = hereOf(sides.here, done.here);
    }
    // A click does not take away that the other side still waits.
    for (const where of kept.due) if (!asked.includes(where) && this.isHeld()) sides[where] = waits(sides[where]);
    // What has an answer does not go again by itself.
    const due = kept.due.filter((where) => !asked.includes(where) || sides[where].is === 'unknown');
    this.put(url, { ...kept, ...sides, due, ...(sides.there.is !== 'unknown' && !due.includes('there') && { isBegunThere: undefined }) });
  }

  /** The folder where the branch on this computer goes: the one that it was opened from, or else the only one of its repository. Null when that cannot be told. */
  private async folderOf(url: string, at: Address): Promise<string | null> {
    const made = this.folders.madeIn(url);
    if (made) return this.tools.host.repositories().some(({ id }) => id === made) ? made : null;
    const all = await this.folders.foldersOf(at);
    return all.length === 1 ? all[0]! : null;
  }

  /** The number of an open pull request that goes into this branch, null when none does, or why GitHub did not say. */
  private async intoOf(at: Address, base: string): Promise<number | ProblemError['problem'] | null> {
    type Answer = { repository: { pullRequests: { nodes: ({ number: number } | null)[] } } | null };
    try {
      const { repository } = await this.tools.github.ask<Answer>(at, INTO, { owner: at.owner, name: at.name, base }, true);
      return repository?.pullRequests.nodes[0]?.number ?? null;
    } catch (error) {
      if (!(error instanceof ProblemError)) throw error;
      return toProblem(error);
    }
  }

  /** Why what the remote `name` pushes to is not where the branch of this pull request is. */
  private async otherThan(at: Address, repositoryId: string, name: string, pushes: string): Promise<string | null> {
    const { host, topOf } = this.tools;
    // A setting can send a push on to elsewhere, and then the remote's own address says what it is for. Never that of another remote.
    const there = (await addressIn(host, pushes)) ?? (await topOf(repositoryId).then((top) => pushAddressOf(host, top, name)).catch(() => null));
    return there && isSame(there, at) ? null : `What you push to is not ${named(at)}, where the branch of this pull request is, so it stays there.`;
  }

  /** The click "look again" on one that is not open any more. */
  async refresh(url: string): Promise<void> {
    if (this.list().find(url)) return;
    if (!this.get(url)) {
      const { at, number, repositoryId } = await this.locate(url);
      const now = await askNow(this.tools.github, at, number);
      if (now.state === 'OPEN' || !now.facts.isMine) return;
      await this.inTurn.run(url, () => Promise.resolve(this.get(url) ?? this.end(url, now, repositoryId)));
    }
    await this.act(url);
  }

  /** The click on "delete the branch". */
  async removeMerged(url: string, sides: Where[]): Promise<void> {
    await this.inTurn.run(url, async () => {
      const kept = this.get(url) ?? (await this.fromGitHub(url));
      if (kept.state !== 'merged') throw new ProblemError('invalid', 'It was closed without being merged, so Puffin does not remove its branch.');
      // Written down first, so that a lost connection does not lose the click.
      this.put(url, { ...kept, due: [...new Set([...kept.due, ...sides])] });
      await this.actNow(url, sides);
    });
  }

  /** One from before Puffin wrote down how they ended. */
  private async fromGitHub(url: string): Promise<Kept> {
    const { at, number, repositoryId } = await this.locate(url);
    const now = await askNow(this.tools.github, at, number);
    if (now.state === 'OPEN') throw new ProblemError('invalid', 'It is not merged yet.');
    if (!now.facts.isMine) throw new ProblemError('invalid', 'This is not a pull request of yours.');
    this.end(now.facts.url, now, repositoryId);
    return this.get(url)!;
  }

  // ---- For the card in a chat ----

  follow(chatId: string, send: (value: Value) => void) {
    const one = { chatId, told: '', send };
    this.followers.add(one);
    this.tell(one);
    this.tools.goOn(this.catchUp(chatId));
    return () => void this.followers.delete(one);
  }

  private told() {
    for (const one of this.followers) this.tell(one);
  }

  private tell(one: { chatId: string; told: string; send: (value: Value) => void }) {
    const value = this.value(one.chatId);
    const text = JSON.stringify(value);
    if (text === one.told) return;
    one.told = text;
    one.send(value);
  }

  /** The pull requests of this chat's own branches, as the chat keeps them. */
  private inChat(chatId: string) {
    const chat = this.tools.host.chats.get(chatId);
    const branches = (chat?.repositories ?? []).flatMap(({ repositoryId, branches }) => (branches ?? []).flatMap(({ name, base, isGone, onPull, pull }) => (pull ? [{ repositoryId, name, base, isGone, onPull, pull }] : [])));
    return { branches, urls: new Set([...branches.map(({ pull }) => pull.url), ...(chat?.forPull?.does === 'round' ? [chat.forPull.url] : [])]) };
  }

  private recordsOf(chatId: string, urls: Set<string>) {
    return this.keys<Kept>(ENDED).filter(({ url, value }) => value.chatId === chatId || urls.has(url));
  }

  private value(chatId: string): Value {
    const { branches, urls } = this.inChat(chatId);
    const records = this.recordsOf(chatId, urls);
    const known = new Set(records.map(({ url }) => url));
    const pulls = records.map(({ url, value: { source, repositoryId, state, at, by, byPuffin, commit, base, branch, there, here, hereId } }): EndedPull => {
      // `here` is about one folder, and this chat can have the branch in another one.
      const mine = branches.filter(({ pull }) => pull.url === url);
      const isElsewhere = !!hereId && mine.length > 0 && !mine.some((one) => one.repositoryId === hereId);
      return { source, repositoryId, state, at, by, byPuffin, commit, base, branch, there, here: !isElsewhere ? here : mine.every(({ isGone }) => isGone) ? { is: 'none', why: null, canRemove: false } : OTHER };
    });
    // One that ended before Puffin wrote that down: what the branch of the chat says.
    for (const { repositoryId, name, base, isGone, onPull, pull } of branches) {
      // A chat can have begun on one of somebody else, and then nothing here says whose it is.
      if (pull.endedAt === undefined || known.has(pull.url) || this.list().find(pull.url) || onPull?.number === pull.number) continue;
      known.add(pull.url);
      const link = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+$/.exec(pull.url);
      if (!link) continue;
      const isMerged = pull.wasMerged === true;
      const side: Side = isMerged ? { is: 'unknown', why: null, canRemove: true } : CLOSED;
      pulls.push({
        source: { kind: 'pull-request', url: pull.url, repository: link[1]!, number: pull.number, title: `Pull request ${pull.number}` }, repositoryId, state: isMerged ? 'merged' : 'closed', at: pull.endedAt, by: null, byPuffin: false, commit: null, base: base ?? '', branch: name,
        there: side, here: isMerged && isGone ? { is: 'none', why: null, canRemove: false } : side,
      });
    }
    return { pulls: pulls.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)) };
  }

  /** The chat is on the screen: what ended unseen is asked about, and what can be different now is looked at again. */
  private async catchUp(chatId: string) {
    const { branches, urls } = this.inChat(chatId);
    const { store } = this.tools.host;
    // Also one that ended before Puffin wrote that down: nothing else looks whether its branch is still there.
    const unseen = branches.filter(({ pull }) => !this.get(pull.url) && !this.list().find(pull.url) && this.isDue(pull.url));
    for (const { repositoryId, pull: { url } } of unseen) {
      if (!store.get(MINE + url)) {
        // Only when it is of the user: a chat can have begun on one of somebody else.
        const now = await this.locate(url).then(({ at, number }) => askNow(this.tools.github, at, number)).catch(unknown);
        if (!now?.facts.isMine || this.get(url)) continue;
        store.write({ [MINE + url]: { repositoryId } });
      }
      await this.settle(url);
    }
    for (const { url, value: before } of this.recordsOf(chatId, urls)) {
      // Closed, then opened again and merged while nobody looked.
      if (before.state === 'closed' && !this.list().find(url) && this.isDue(`closed:${url}`)) {
        const { at, number } = readLink(url, null);
        const now = await askNow(this.tools.github, at, number).catch(unknown);
        if (now?.state === 'MERGED') this.end(url, now, before.repositoryId);
      }
      const value = this.get(url);
      if (!value) continue;
      const isOpenStill = value.state === 'merged' && [value.there, value.here].some(({ is }) => is !== 'removed' && is !== 'none');
      if (isOpenStill && (isPending(value) || this.isDue(`look:${url}`, LOOK))) await this.act(url);
    }
    this.list().wake();
  }
}

/** A side of it is still to go. */
const isPending = ({ state, due }: Kept) => state === 'merged' && due.length > 0;

const isRemovable = ({ is, why, canRemove }: Side | BranchSide) => canRemove && (is === 'going' || (is === 'stays' && why === null));
const waits = (side: Side): Side => (isRemovable(side) ? { is: 'going', why: WAITS, canRemove: true } : side);
const going = (side: Side): Side => (isRemovable(side) ? { is: 'going', why: null, canRemove: false } : side);
/** What was going and is not there any more was removed. What was removed stays so, also while nobody can look. */
const after = (before: Side, now: BranchSide): Side => {
  if (before.is === 'removed' && (now.is === 'none' || now.is === 'unknown')) return before;
  return before.is === 'going' && now.is === 'none' ? { is: 'removed', why: null, canRemove: false } : now;
};

/** GitHub did not answer, so it is asked again later. */
const unknown = (error: unknown) => {
  if (!(error instanceof ProblemError)) throw error;
  return null;
};
