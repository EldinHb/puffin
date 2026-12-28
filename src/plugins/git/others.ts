import { ProblemError, toProblem, type Problem, type ReviewItem } from '../../protocol/index.ts';
import { byGitHub, isChangedAfter, type Doing, type Place, type Worker } from './all-pulls.ts';
import type { Chosen, PullSettings, PullsForAll } from './contract.ts';
import type { Address } from './github.ts';
import { IsPaused, NoRoom, Unsure } from './outward.ts';
import type { Facts } from './pull-facts.ts';
import { asReviewed, heldBy } from './pull-status.ts';
import { askAccounts } from './read-facts.ts';
import { HasOwn, isEarlier, type Reviews } from './review.ts';
import { notPlain } from './rounds.ts';
import { keyIn } from './sensitive.ts';
import { checkPart, projectOf, type AtOnce, type Tools } from './shared.ts';
import type { Trial } from './trial.ts';
import { askShort } from './watch-questions.ts';

// Pull requests of others: an agent reads each new one, and again when its commits change. It works closed off
// and runs nothing of them. What it says waits for the user, or goes out as comments when they chose that.

const KEY = 'other:';
/** It looks again so often when new commits come. After that the user decides. */
const MOST_LOOKS = 3;
/** So often a look that was broken off begins again. */
const MOST_CUTS = 2;
/** Trying costs little until the agent begins, and that happens only a few times. */
const LONGEST_PAUSE = 10 * 60_000;
/** At the limit of the agent. */
const BY_ITSELF = 'Puffin goes on by itself when that is over.';

export interface Read {
  url: string;
  repositoryId: string;
  at: Address;
  number: number;
  /** Null until the first look has its commit. */
  chatId: string | null;
  commit: string | null;
  /** The branch that it went into then. */
  into?: string;
  /** The commit and the branch are the same, and still it would bring something else now. */
  isOld?: boolean;
  /** How often it looked again after the first time. */
  looks: number;
  cuts: number;
  /** "begin": a look is due. "stopped": it did not work, and the user hears why. */
  state: 'begin' | 'reading' | 'read' | 'stopped';
  itemId: string | null;
  /** The comments still have to go out by themselves. Kept, so that a pause or a crash does not lose it. */
  toPost: boolean;
  /** The user asked for this look, so it counts whatever the settings say. */
  isByHand: boolean;
  /** Of one by hand that the user did not answer yet. They see it before it goes, also when newer commits are read since. */
  isForUser?: boolean;
  problem: Problem | null;
  troubles: number;
  nextAt: number;
  /** The user gave this look to it. */
  agent?: Chosen;
}

interface Lists {
  settingsOf(repositoryId: string): PullSettings;
  forAll(): PullsForAll;
  /** When agents were turned on for all of others. */
  sinceReviews(repositoryId: string): number;
  find(url: string): { place: Place; facts: Facts } | undefined;
  changed(): void;
}

export class Others implements Worker {
  private readonly all = new Map<string, Read>();
  private readonly busy = new Set<string>();
  private readonly tools: Tools;
  private readonly reviews: Reviews;
  private readonly list: () => Lists;
  private readonly atOnce: AtOnce;
  private readonly trial: Trial;
  /** An agent is done with one. */
  private readonly isRead: (url: string) => void;
  /** After something went wrong, in milliseconds. It doubles each time. */
  private readonly pause: number;
  private hasStopped = false;

  constructor(tools: Tools, reviews: Reviews, list: () => Lists, atOnce: AtOnce, trial: Trial, pause: number, isRead: (url: string) => void) {
    this.isRead = isRead;
    this.tools = tools;
    this.reviews = reviews;
    this.list = list;
    this.atOnce = atOnce;
    this.trial = trial;
    this.pause = pause;
    for (const { value } of tools.host.store.list(KEY)) this.all.set((value as Read).url, value as Read);
    atOnce.onFree(() => this.goOn());
    // What was going on when the engine ended.
    for (const one of this.all.values()) if (one.state === 'reading') this.kick(one);
    tools.goOn(Promise.resolve().then(() => {
      // Made right before the engine ended, so nobody waits for it.
      const known = new Set([...this.all.values()].map(({ chatId }) => chatId));
      for (const chatId of reviews.alone()) if (!known.has(chatId)) tools.host.chats.remove(chatId);
      this.goOn();
    }));
  }

  stop() {
    this.hasStopped = true;
  }

  // ---- For the list ----

  doing(facts: Facts): Doing | null {
    const one = this.all.get(facts.url);
    const { chats } = this.tools.host;
    const byHand = one && (one.state === 'begin' || one.state === 'reading' || isWaiting(chats.item(one.itemId ?? ''))) ? null : this.reviews.going(facts.url);
    if (byHand) {
      const { chatId, item } = byHand;
      return { status: item ? asReviewed(item) : { is: 'reviews' }, problem: null, chat: { chatId, turnId: item?.turnId ?? null, itemId: item?.id ?? null }, workId: null, ...(isEarlier(byHand, facts) && { isOfEarlier: true }) };
    }
    if (!one) return null;
    const { chatId, problem, state } = one;
    const item = one.itemId ? chats.item(one.itemId) : undefined;
    const isOpen = item?.kind === 'review' && item.state === 'open';
    const about = { problem, chat: chatId && chats.get(chatId)?.removedAt === null ? { chatId, turnId: (isOpen && item.turnId) || null, itemId: (isOpen && item.id) || null } : null, workId: chatId };
    if (state === 'stopped') return { ...about, status: { is: 'stopped', why: 'unclear' } };
    if (state === 'begin' || state === 'reading') {
      if (problem) return { ...about, status: heldBy(problem, this.tools.host.agents.get(this.agentOf(one)?.agentId ?? '')?.name) };
      if (this.tools.out.isPaused() && !one.isByHand && state === 'begin') return { ...about, status: { is: 'paused' } };
      return { ...about, status: { is: state === 'begin' && !this.atOnce.has(one.url) ? 'turn' : 'reviews' } };
    }
    // Whoever wrote it can count on an approval that nobody gave to this.
    if (isChangedAfter(facts)) return { ...about, status: { is: 'changed-after' } };
    if (isOther(one, facts) && one.looks >= MOST_LOOKS) return { ...about, status: { is: 'changed-often' } };
    if (isOpen) return { ...about, status: asReviewed(item), ...(isOther(one, facts) && { isOfEarlier: true }) };
    return { ...about, status: byGitHub(facts) };
  }

  /** The card with what the agent said of this commit, as it goes into this branch. Null when the user wants to see it first, or decided about it. */
  cardOf(facts: Pick<Facts, 'url' | 'head' | 'base'>): ReviewItem | null {
    const one = this.all.get(facts.url);
    if (one?.state !== 'read' || one.into === undefined || isOther(one, facts) || one.isForUser || one.isByHand) return null;
    const item = this.tools.host.chats.item(one.itemId ?? '');
    return item?.kind === 'review' && item.state === 'open' ? item : null;
  }

  /** It would bring something else now than what the agent read, so the next look at the list lets it read again. */
  readAgain(url: string) {
    const one = this.all.get(url);
    if (one?.state === 'read') this.put({ ...one, isOld: true });
  }

  seen({ repositoryId, at }: Place, pulls: Facts[]) {
    const settings = this.list().settingsOf(repositoryId);
    for (const facts of pulls) {
      if (facts.isMine) continue;
      const { url, number } = facts;
      const known = this.all.get(url);
      const byHand = this.reviews.going(url);
      /** The user has one of this commit already. */
      const isStarted = byHand !== null && byHand.chatId !== known?.chatId && !isEarlier(byHand, facts);
      if (!known) {
        if (!isStarted && this.isWanted(facts, settings, repositoryId)) this.put({ url, repositoryId, at, number, chatId: null, commit: null, looks: 0, cuts: 0, state: 'begin', itemId: null, toPost: false, isByHand: false, problem: null, troubles: 0, nextAt: 0 });
        continue;
      }
      if (known.repositoryId !== repositoryId || known.commit === null || isStarted || !isOther(known, facts)) continue;
      const isOver = known.state === 'read' || known.state === 'stopped';
      if (isOver && known.looks < MOST_LOOKS && settings.isOn && settings.reviews !== 'nothing' && !facts.isDraft) this.put({ ...known, isForUser: known.isForUser && (known.state === 'stopped' || isWaiting(this.tools.host.chats.item(known.itemId ?? ''))), state: 'begin', toPost: false, looks: known.looks + 1, cuts: 0, isByHand: false, problem: null, troubles: 0, nextAt: 0 });
    }
    for (const one of this.all.values()) if (one.repositoryId === repositoryId && !pulls.some(({ url }) => url === one.url)) this.forget(one);
    this.goOn();
  }

  judge() {
    for (const one of this.all.values()) {
      if (one.problem?.code === 'agent-at-limit') one.nextAt = 0; // It can have another agent now.
      const { isOn, reviews } = this.list().settingsOf(one.repositoryId);
      if ((isOn && reviews !== 'nothing') || one.isByHand || (one.state !== 'begin' && one.state !== 'reading')) continue;
      // It never said anything, so the next time it begins as new.
      if (one.chatId) this.tools.host.chats.stop(one.chatId);
      this.forget(one);
    }
    this.goOn();
  }

  /** The user wants it to be read now, whatever the settings say, also while everything is paused. */
  now(url: string) {
    const found = this.list().find(url);
    if (!found) throw new ProblemError('not-found', 'This is not an open pull request in the list any more.');
    const { facts, place: { repositoryId, at } } = found;
    if (facts.isMine) throw new ProblemError('invalid', 'This is your own pull request.', 'Start a review of it from its tab.');
    const known = this.all.get(url);
    if (known?.state === 'reading' && this.busy.has(url)) {
      // It goes on, and now the user wants to see it.
      this.put({ ...known, isForUser: true });
      return;
    }
    this.put({ chatId: null, commit: null, itemId: null, toPost: false, repositoryId, at, number: facts.number, ...known, url, looks: 0, cuts: 0, state: 'begin', isByHand: true, isForUser: true, problem: null, troubles: 0, nextAt: 0 });
    this.goOn();
  }

  /** Another agent does the review in this chat, from the start. */
  withOther(chatId: string, agent: Chosen): boolean {
    const one = [...this.all.values()].find((it) => it.chatId === chatId && it.state === 'begin');
    if (!one) return false;
    if (!this.reviews.canAlone(agent.agentId)) throw new ProblemError('invalid', `${this.tools.host.agents.get(agent.agentId)?.name ?? 'This agent'} cannot review by itself in a way that is safe enough.`, 'Choose another agent.');
    this.put({ ...one, agent, problem: null, troubles: 0, nextAt: 0 });
    this.goOn();
    return true;
  }

  /** What asks for the user is read whenever it came. Of all others only what is new since they chose that. */
  private isWanted({ isDraft, asksYou, createdAt, yours, head }: Facts, { isOn, reviews }: PullSettings, repositoryId: string): boolean {
    if (!isOn || reviews === 'nothing' || isDraft || yours?.commit === head) return false;
    return asksYou || (reviews === 'all' && createdAt >= this.list().sinceReviews(repositoryId));
  }

  // ---- A look ----

  private put(one: Read) {
    if (this.hasStopped) return;
    this.all.set(one.url, one);
    this.tools.host.store.write({ [KEY + one.url]: one });
    this.list().changed();
  }

  /** Merged, closed or turned off. The chat stays for two weeks. */
  private forget(one: Read) {
    const { host } = this.tools;
    this.all.delete(one.url);
    host.store.write({ [KEY + one.url]: undefined });
    if (one.chatId && host.chats.get(one.chatId)?.removedAt === null) host.chats.remove(one.chatId);
    this.list().changed();
  }

  private goOn() {
    if (this.hasStopped) return;
    for (const one of this.all.values()) {
      if (one.nextAt > Date.now() || this.busy.has(one.url)) continue;
      const isPaused = this.tools.out.isPaused();
      // One that is read and that nobody follows had a fault. What the agent said is still there.
      if (one.state === 'begin' ? isPaused && !one.isByHand : one.state !== 'reading' && (isPaused || !(one.state === 'read' && one.toPost))) continue;
      if (this.atOnce.take(one.url)) this.kick(one);
    }
  }

  private kick({ url }: Read) {
    this.busy.add(url);
    this.atOnce.take(url);
    this.tools.goOn((async () => {
      try {
        const one = this.all.get(url)!;
        if (one.state === 'begin') await this.begin(one);
        const now = this.all.get(url);
        if (now?.state === 'reading') await this.finish(now);
        const read = this.all.get(url);
        if (read?.state === 'read' && read.toPost) await this.postByItself(read);
      } catch (error) {
        const one = this.all.get(url);
        // The list begins it again when that one is put away.
        if (error instanceof HasOwn) {
          if (one && !one.isByHand) this.forget(one);
        } else if (one && error instanceof NoRoom) this.put({ ...one, problem: null, troubles: 0, nextAt: Date.now() + this.pause });
        else this.trouble(url, error);
      } finally {
        this.busy.delete(url);
        this.atOnce.give(url);
      }
    })());
  }

  private trouble(url: string, error: unknown) {
    const one = this.all.get(url);
    if (!one || this.hasStopped) return;
    if (!(error instanceof ProblemError)) this.tools.host.fault('reading a pull request', error);
    const troubles = one.troubles + 1;
    const problem = toProblem(error);
    const next = Date.now() + Math.min(LONGEST_PAUSE, this.pause * 2 ** Math.min(troubles, 10));
    this.put({ ...one, problem, troubles, nextAt: problem.code === 'agent-at-limit' ? Math.max(next, problem.until ?? 0) : next });
  }

  private agentOf = (one: Read) => one.agent ?? this.list().forAll().reviewer ?? this.tools.host.agents.usual((id) => this.reviews.canAlone(id));

  private async begin(one: Read) {
    const { host } = this.tools;
    const project = projectOf(host.projects(), one.repositoryId);
    if (!project) throw new ProblemError('invalid', 'No project of yours has this repository any more.');
    const agent = this.agentOf(one);
    if (!agent) throw new ProblemError('agent-unavailable', 'No agent on this computer can do this.', 'Install Claude Code or Codex and sign in to it.');
    if (!one.isByHand) checkPart(host, this.list().forAll(), agent.agentId, agent.modelId);
    const signedOut = await host.chats.signedOut(agent.agentId);
    if (signedOut) throw new ProblemError(signedOut.code, signedOut.message, signedOut.fix);
    const full = host.chats.fullNow(agent.agentId, agent.modelId);
    if (full) throw new ProblemError(full.code, full.message, BY_ITSELF, full.until);
    const known = this.list().find(one.url);
    const { chatId, commit, into, base, files } = await this.reviews.startAlone({ repositoryId: one.repositoryId, number: one.number, projectId: project.id, ...agent }, one.isByHand);
    if (this.all.get(one.url) !== one) return host.chats.remove(chatId); // Turned off, or closed, in the meantime.
    this.put({ ...one, chatId, commit, into, isOld: false, state: 'reading', problem: null });
    if (known && this.list().settingsOf(one.repositoryId).isOn) {
      // The list can be of a moment before or after this commit. The next look at it tells.
      this.trial.began({ url: one.url, repositoryId: one.repositoryId, commit, into, base, files, facts: { ...known.facts, base: into } });
      this.trial.accounts(one.url, commit, await askAccounts(this.tools.github, one.at, one.number));
    }
    await this.reviews.replace(one.url, chatId);
    if (!one.chatId || host.chats.get(one.chatId)?.removedAt !== null) return;
    host.chats.remove(one.chatId);
  }

  private async finish({ url, chatId }: Read) {
    const { host } = this.tools;
    const turn = await host.chats.afterTurn(chatId!);
    const { item, isClean } = await this.reviews.saidIn(chatId!);
    const one = this.all.get(url);
    if (this.hasStopped || one?.chatId !== chatId || one?.state !== 'reading') return;
    if (item) {
      this.trial.said(url, one.commit!, { isClean, comments: item.comments.length });
      this.put({ ...one, agent: undefined, state: 'read', itemId: item.id, toPost: item.comments.length > 0 && this.mayPost(one), problem: null, troubles: 0 });
      return this.isRead(url);
    }
    if (turn.state === 'stopped' && turn.stoppedBy === 'user') return this.put({ ...one, state: 'stopped', problem: null });
    if (turn.problem?.code === 'agent-at-limit') {
      this.put({ ...one, state: 'begin' });
      throw new ProblemError(turn.problem.code, turn.problem.message, BY_ITSELF, turn.problem.until);
    }
    if (one.cuts < MOST_CUTS && turn.state !== 'done') {
      this.put({ ...one, state: 'begin', cuts: one.cuts + 1 });
      throw turn.problem ? new ProblemError(turn.problem.code, turn.problem.message, turn.problem.fix) : new ProblemError('internal', 'The review was broken off.');
    }
    this.put({ ...one, state: 'stopped', problem: turn.problem ?? { code: 'invalid', message: 'The agent ended without a review.', fix: 'Let it look again.' } });
  }

  private mayPost({ url, repositoryId, chatId }: Read): boolean {
    const { isOn, reviews, comments } = this.list().settingsOf(repositoryId);
    const one = this.all.get(url);
    return !this.hasStopped && isOn && reviews !== 'nothing' && comments === 'post' && one?.chatId === chatId && !one.isForUser && !one.isByHand;
  }

  /** Only comments, only of what was read, and only when the user chose that. All else waits for them. */
  private async postByItself(one: Read) {
    const { host, github, out } = this.tools;
    const over = () => {
      const now = this.all.get(one.url);
      if (now?.chatId === one.chatId && now.toPost) this.put({ ...now, toPost: false });
    };
    const item = host.chats.item(one.itemId!);
    if (item?.kind !== 'review' || item.state !== 'open' || !this.mayPost(one)) return over();
    const texts = [item.text, ...item.comments.map(({ text }) => text)];
    const env = await host.env();
    if (texts.some((text) => keyIn(text, env) !== null || notPlain(withoutCode(text)) !== null)) return over();
    const [now] = await askShort(github, [{ at: one.at, number: one.number }]);
    if (now?.state !== 'OPEN' || now.headRefOid !== one.commit || now.baseRefName !== one.into) return over(); // The next look at the list comes back to it.
    if (out.isPaused()) return;
    await this.reviews.post({ chatId: item.chatId, turnId: item.turnId, itemId: item.id, says: 'comment', commit: item.commit ?? null, text: item.text, comments: item.comments.map(({ id, text }) => ({ id, text })) }, () => this.mayPost(one)).then(over, (error: unknown) => {
      if (error instanceof IsPaused) return; // After the pause, or never when the user chose otherwise.
      over(); // It waits for the user, with the reason on its card.
      if (!(error instanceof Unsure || error instanceof ProblemError)) throw error;
    });
  }
}

/** Another commit, or another branch to go into: what the agent read says nothing of it. */
const isOther = ({ commit, into, isOld }: Read, { head, base }: Pick<Facts, 'head' | 'base'>) => commit !== head || (into !== undefined && into !== base) || isOld === true;
const isWaiting = (item: { kind: string; state?: unknown } | undefined) => item?.kind === 'review' && item.state === 'open';
/** Between backticks GitHub acts on nothing. */
const withoutCode = (text: string) => text.replace(/(`{3,})[\s\S]*?\1/g, '').replace(/`[^`\n]+`/g, '');
