import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentTool, NewItem, TopicValue } from '../../plugin-api/index.ts';
import { ProblemError, toProblem, visible, type PluginWait, type Source, type WatchItem } from '../../protocol/index.ts';
import { placesOf } from './address.ts';
import { byGitHub, type Doing, type Place } from './all-pulls.ts';
import { askChecks, type Checks, type Failed } from './checks.ts';
import { INSTEAD, MEANS, MOST_ROUNDS, NOT_WITH, type Before as BeforeOf, type Chosen, type git as contract, type Own, type PullSettings, type PullsForAll } from './contract.ts';
import { isSame, named, NotDone, SignInNeeded, type Address } from './github.ts';
import { commitUrl, IsPaused, NoRoom, sourceOf, Unsure, type About } from './outward.ts';
import type { Facts } from './pull-facts.ts';
import { heldBy, sendsRound, watchedThere } from './pull-status.ts';
import {
  asShown, branchIn, checksOf, commentsOf, commitOf, describe, errandOf, fewOf, hashOf, ifRefused, instructionsFor, isCheck, isOpen, isOver, isSolved, isBegun, isHalf, isUnsent, KEY, LEFT, LEFT_OLDER, MARK, markOf, marksIn, messageFrom, newRound, noAgent, notOfAgent, notPlain, placeOf, placesIn, refFor, shown, threadsOf, unitOf, WHY, wordOf,
  type Before, type Kept, type Kind, type OwnPull, type Part, type Round, type Unit, type Why,
} from './rounds.ts';
import { askAboutKeys, keyIn, sensitiveIn } from './sensitive.ts';
import { checkPart, findItem, mustName, projectOf, signed, type AtOnce, type ItemId, type Tools } from './shared.ts';
import { SignIns } from './sign-ins.ts';
import { askFull, askMayWrite, askShort, nameOf, WATCH_QUESTIONS, type Pull, type Talk, type Written } from './watch-questions.ts';

// Watching a pull request. What is known and done is in one record per pull request, which is stored
// before each step that others can see and after it. So this always goes on from the record, and it
// makes no difference whether it was running or a new engine reads it: see docs/tools.md, section 7.

export interface WatchPaces {
  /** Between two looks for what is due, in milliseconds. This contacts nobody. */
  tick: number;
  /** Between two short questions, while something happened in the last hour. Five times as long otherwise. */
  short: number;
  full: number;
  /** After the last new comment, so that a review of ten comments is one round. */
  quiet: number;
}
export const WATCH_PACES: WatchPaces = { tick: 10_000, short: 60_000, full: 15 * 60_000, quiet: 2 * 60_000 };

type Answer = ItemId & { goOn: boolean; text: string | null; also: string[]; how?: 'as-asked' | 'keep' | 'myself'; commit?: string | null; answers?: { commentId: string; text: string | null }[]; isMeant?: boolean };

const HOUR = 60 * 60_000;
const LONGEST_PAUSE = 30 * 60_000;
/** How often work that was cut off begins again, before the user is asked. */
const MOST_CUTS = 2;
/** What GitHub takes as a name. */
const LOGIN = /^[a-z\d][a-z\d-]{0,38}$/i;
/** How often a round fails because nobody is signed in, although the agent says that somebody is, before the user is asked. */
const MOST_SIGNED_OUT = 5;
/** What agents say after how to sign in. It is about a chat of the user: a watch has no such button. */
const THEN_CONTINUE = 'Then choose Continue.';
/** At the limit of the agent. */
const BY_ITSELF = 'Puffin goes on by itself when that is over.';
/** The same thread comes back this often before the user is asked. */
const MOST_AGAIN = 2;
const LONGEST_OUTPUT = 6000;
/** Of comments from before, in the list. */
const MOST_FROM = 10;
/** `text` is `visible` already, and no character is cut in two, because half of one is nothing that can be shown. */
const firstWords = (text: string) => {
  const line = [...text.replace(/\s+/g, ' ').trim()];
  return line.length > 200 ? `${line.slice(0, 199).join('')}…` : line.join('');
};
/** What comes in this often during a round joins it. After that it is for the next one. */
const MOST_JOINS = 5;

const LONGEST_ANSWER = 1500;

/**
 * GitHub says in whole seconds when a pull request changed. What comes in right after a look can have the same time
 * as what was seen, so such a look does not count as the last one. The rest is for a clock that is not quite right.
 */
const SAME_MOMENT = 10_000;
const isJustBefore = (askedAt: number, { updatedAt }: Pull) => askedAt - Date.parse(updatedAt) < SAME_MOMENT;

/** What the user chose in the list of all pull requests, and what is known there. */
export interface OwnList {
  settingsOf(repositoryId: string): PullSettings;
  forAll(): PullsForAll;
  ownOf(url: string, settings: PullSettings): { does: Own; agent?: Chosen | null };
  /** When agents were turned on for this one. */
  since(repositoryId: string, url: string): number;
  alsoFrom(repositoryId: string): string[];
  /** These people count in the whole repository from now on. */
  letCount(repositoryId: string, names: string[]): void;
  /** The chat that made it, when there is one. */
  homeOf(url: string): string | null;
  find(url: string): { facts: Facts } | undefined;
  setOne(url: string, change: { agent: Chosen }): void;
  changed(): void;
}

export class Watching {
  private readonly all = new Map<string, Kept>();
  /** By address: what it works on now. */
  private readonly busy = new Set<string>();
  /** By address: of these the list saw something new that was not read yet. Each time it is another object. */
  private readonly unread = new Map<string, object>();
  private readonly followers = new Set<() => void>();
  private readonly installation: string;
  private readonly stopping = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private readonly tools: Tools;
  private readonly paces: WatchPaces;
  private readonly list: () => OwnList;
  private readonly signIns: SignIns;
  /** By address: what waits until somebody is signed in, without a card. */
  private readonly held = new Set<string>();
  /** By address: when its last turn could not begin because nobody was signed in, although the agent says that somebody is. */
  private readonly failedAt = new Map<string, number>();
  /**
   * By address: what tries it sooner because the user is there. That does not count for the card, so it is done once
   * for each time that counts: otherwise somebody who keeps working in Puffin would never get the card.
   */
  private readonly hurried = new Map<string, 'waits' | 'tried'>();

  /** By address: the user chose something else right before it went out. */
  private readonly judgesAgain = new Set<string>();

  /** The rounds and reviews of the list that are going on. */
  private readonly atWork: AtOnce;
  /** By address: the user's chat waits until the round is over. */
  private readonly resting = new Map<string, () => void>();

  constructor(tools: Tools, paces: WatchPaces, list: () => OwnList, atOnce: AtOnce) {
    this.tools = tools;
    this.atWork = atOnce;
    atOnce.onFree(() => this.nextTurn());
    this.list = list;
    this.paces = paces;
    this.signIns = new SignIns((agentId) => tools.host.chats.signedOut(agentId), paces.short);
    this.stopping.signal.addEventListener('abort', tools.host.onUser(() => this.userIsHere()));
    this.stopping.signal.addEventListener('abort', tools.host.onSignedIn((agentId) => {
      this.signIns.forget(agentId);
      this.goOnSooner();
    }));
    const { store } = tools.host;
    const known = store.get('installation') as string | undefined;
    this.installation = known ?? randomUUID().slice(0, 13);
    if (!known) store.write({ installation: this.installation });
    for (const { key, value } of store.list(KEY)) this.all.set(key.slice(KEY.length), value as Kept);
    // What came in while the engine was away, and what was going on when it went.
    for (const one of this.all.values()) {
      Object.assign(one, { nextAt: 0, fullAt: 0 });
      this.rest(one);
    }
    tools.goOn(Promise.resolve().then(() => {
      // Of an earlier version, without what a yes has to name.
      for (const one of this.all.values()) if (one.card && one.round && sendsRound(one.card.why) && tools.host.chats.item(one.card.id) && tools.host.chats.item(one.round.itemId)) {
        this.show(one);
        tools.host.chats.changeItem(one.card.id, { roundId: one.round.itemId });
      }
    }));
    this.later(0);
  }

  // ---- For the user ----

  async start({ repositoryId, number, projectId, agentId, modelId, effortId, mostRounds, limit, signature, comments, asksFirst, withLeftOut = false }: {
    repositoryId: string; number: number; projectId: string; agentId: string; modelId: string; effortId: string | null; mostRounds: number; limit: number | null; signature: string | null; comments: string[]; asksFirst: boolean; withLeftOut?: boolean;
  }) {
    const { host, github, topOf } = this.tools;
    const not = NOT_WITH.find((one) => one.agentId === agentId);
    if (not) throw new ProblemError('invalid', not.reason, 'Choose another agent.');
    const { own, base } = await placesOf(host, await topOf(repositoryId));
    const pull = await askFull(github, base.address, number);
    const before = this.all.get(pull.url);
    if (before && !before.hasEnded) {
      if (!before.own) return { chatId: before.chatId };
      this.checkIsOff(before, before.own);
    }
    if (!pull.isMine) throw new ProblemError('invalid', 'Only your own pull requests can be watched.');
    if (pull.state !== 'OPEN') throw new ProblemError('invalid', `This pull request is ${pull.state === 'MERGED' ? 'merged' : 'closed'} already.`);
    const place = branchIn([own, base], pull);
    const source: Source = { kind: 'pull-request', url: pull.url, repository: pull.repository, number, title: pull.title };
    const all = pull.talks.flatMap(({ said }) => said);
    const wanted = new Set(comments);
    const pick = (isWanted: boolean) => Object.fromEntries(all.filter((one) => wanted.has(one.id) === isWanted).map(({ id, hash }) => [id, hash]));
    const now = Date.now();
    const chatId = host.chats.open({ projectId, agentId, modelId, effortId, limit: limit ?? undefined, repositories: [{ repositoryId, access: 'change' }], text: `Watch pull request ${number}`, source }, { alone: { withLeftOut } });
    const one: Kept = {
      source, chatId, repositoryId, at: base.address, number, remote: place.remote, from: place.address, branch: pull.branch, account: pull.login, signature: signature?.trim() ? visible(signature).trim() : null, mostRounds, roundsAtOnce: mostRounds, rounds: 0, alsoFrom: [],
      seen: pick(false), ticked: pick(true), strangers: {}, others: marksIn(pull, this.installation), again: {}, short: null, lookedAt: now, fullAt: 0, eventAt: now, nextAt: 0, quiet: null, round: null, card: null, problem: null, troubles: 0, asksFirst, isEnding: false, hasEnded: false,
    };
    // Agents were on for it, and are off. What the list knows of it ends here, so that only one of the two sends something.
    if (before?.own && !before.hasEnded) this.finish(before);
    this.all.set(pull.url, one);
    this.save(one);
    this.later(0);
    return { chatId };
  }

  /** A watch cannot begin while agents are on for it in the list, or while a part of a round from then still has to go out. */
  private checkIsOff(one: Kept, own: OwnPull) {
    if (this.mayWork(one)) throw new ProblemError('already-answered', 'Agents are on for this pull request already.', 'Look at it in the list of all pull requests.');
    if (!this.goesOn(one)) return;
    const home = own.homeId ? this.tools.host.chats.get(own.homeId) : undefined;
    const where = home?.removedAt === null ? ` in the chat “${home.title}”` : '';
    throw one.card
      ? new ProblemError('already-answered', 'A round from when agents were on waits for your answer. A part of it is on GitHub already.', `Answer it${where}, and start watching after that.`)
      : new ProblemError('already-answered', 'Puffin still sends the rest of a round from when agents were on. A part of it is on GitHub already.', `Look at it${where}, and start watching when it is done.`);
  }

  end(url: string) {
    const one = this.all.get(url);
    if (!one || one.hasEnded) return;
    // The user says it again while it waits for something.
    if (one.isEnding && one.problem) this.finish(one);
    else this.letGo(one);
  }

  /** It ends, and first finishes what is on its way: no push without its answers. */
  private letGo(one: Kept) {
    if (!isHalf(one)) return this.finish(one);
    one.isEnding = true;
    this.save(one);
  }

  /** The chat that shows it was removed. It can still be written in, for when it comes back. */
  private isGone = ({ own, chatId }: Kept) => (this.tools.host.chats.get(own ? (own.homeId ?? '') : chatId)?.removedAt ?? null) !== null;

  async answer({ open = [], ...answer }: Answer & { open?: string[] }) {
    const { one, item } = this.answerable(answer);
    // Of what the agent wrote, the card said it already.
    const changed = this.toSend(one, item, answer)?.flatMap(({ text, isChanged }) => (isChanged && text ? [text] : [])) ?? [];
    if (changed.length) await askAboutKeys(this.tools.host, changed, answer.isMeant);
    if (!answer.goOn || !open.length) return this.take(answer);
    await this.tools.host.chats.openFor(one.chatId, open);
    this.take(answer); // It can be answered or ended meanwhile.
  }

  private answerable({ goOn, also, ...id }: ItemId & { goOn: boolean; also: string[] }) {
    const item = findItem(this.tools.host, id, 'watch');
    const one = this.all.get(item.source.url);
    if (item.state !== 'open' || !one || one.hasEnded) throw new ProblemError('already-answered', 'This was already answered, or watching ended.');
    const from = item.comments.map(({ author }) => author.toLowerCase());
    const unknown = also.find((name) => !from.includes(name.toLowerCase()));
    if (goOn && unknown !== undefined) throw new ProblemError('invalid', `“${unknown}” wrote none of these comments.`);
    return { item, one };
  }

  /** The answers of a yes that sends the round, as the user left them. Null when this sends nothing. */
  private toSend(one: Kept, item: WatchItem, { goOn, text, how, commit, answers = [] }: Answer): { number: number; text: string | null; isChanged: boolean }[] | null {
    const { round, card } = one;
    if (!goOn || text || how === 'myself' || !round || card?.id !== item.id || !sendsRound(card.why)) return null;
    const all = round.answers.filter(({ number }) => unitOf(round, number).kind !== 'check').map((it) => ({ ...it, commentId: unitOf(round, it.number).parts.at(-1)!.id }));
    mustName({ commit, ids: answers.map(({ commentId }) => commentId) }, { commit: commitOf(round), ids: all.map(({ commentId }) => commentId) });
    const signature = this.signatureOf(one);
    return all.map(({ number, text: known, commentId }) => {
      const { text: words } = answers.find((it) => it.commentId === commentId)!;
      if (words !== null && [known, signed(known, signature)].some((it) => it.trim() === words.trim())) return { number, text: known, isChanged: false };
      if ((round.sent[number]?.state ?? 'before') !== 'before') throw new ProblemError('invalid', 'One of these answers can be on GitHub already, so it stays as it is.', 'Change it on GitHub.');
      // It is added again when it goes.
      return { number, text: words && visible(signature && words.trimEnd().endsWith(signature) ? words.trimEnd().slice(0, -signature.length).trim() || words : words), isChanged: true };
    });
  }

  private named(one: Kept, own: OwnPull | undefined, sends: { number: number; text: string | null }[]) {
    const round = one.round!;
    this.decided(one, round.units);
    const left = sends.flatMap(({ number, text }) => (text === null ? [number] : []));
    round.answers = round.answers.flatMap((it) => (left.includes(it.number) ? [] : [{ ...it, text: sends.find(({ number }) => number === it.number)?.text ?? it.text }]));
    round.leftOut = left;
    if (own) own.left = [...new Set([...own.left, ...left.map((number) => unitOf(round, number).talkId)])];
  }

  private take(answer: Answer) {
    const { host } = this.tools;
    const { item, one } = this.answerable(answer);
    const { goOn, text, also } = answer;
    if (one.own) return this.takeOwn(one, one.own, item, answer);
    if (item.why === 'ready') this.takeReady(one, item, answer);
    else if (!goOn) {
      host.chats.changeItem(item.id, { state: 'done' });
      return this.finish(one);
    } else if (item.why === 'stranger') {
      one.alsoFrom = [...new Set([...one.alsoFrom, ...also.map((name) => name.toLowerCase())])];
      Object.assign(one, { fullAt: 0, nextAt: 0 });
    } else {
      if (one.card?.id !== item.id) throw new ProblemError('already-answered', 'This was already answered.');
      const sends = this.toSend(one, item, answer);
      this.resume(one, item.why, text);
      if (sends) this.named(one, undefined, sends);
      Object.assign(one, { card: null, problem: null, troubles: 0, nextAt: 0 });
    }
    this.save(one);
    host.chats.changeItem(item.id, { state: 'done' });
    this.show(one);
    this.later(0);
  }

  /** The user saw all of a round before any of it went out. A no is about that round only. */
  private takeReady(one: Kept, item: WatchItem, answer: Answer) {
    const { card, round, own } = one;
    if (card?.id !== item.id || !round) throw new ProblemError('already-answered', 'This was already answered.');
    if (!answer.goOn || answer.how === 'myself') {
      this.leave(one, card.units);
      if (!own) one.rounds++; // The agent worked, and that is what the user put a number to.
    } else if (answer.text) Object.assign(round, { phase: 'check', toSay: answer.text });
    else {
      this.named(one, own, this.toSend(one, item, answer)!);
      Object.assign(round, { phase: 'sending', isYes: true });
    }
    Object.assign(one, { card: null, problem: null, troubles: 0, nextAt: 0 });
  }

  /** What the round that waits does next. */
  private resume(one: Kept, why: Why, text: string | null) {
    const { round } = one;
    if (why === 'limit') {
      const { limit, used } = this.tools.host.chats.get(one.chatId)!;
      if (limit !== null && (used?.dollars ?? 0) >= limit) throw new ProblemError('over-limit', 'This chat used what you allowed, so the agent cannot go on.', 'Choose a higher limit for the chat first.');
    }
    if (!round) return;
    if (text && !isUnsent(round)) throw new ProblemError('invalid', 'A part of this round is on GitHub already, so the agent does not start with it again.', 'Go on without words, and it sends the rest. Or stop watching.');
    if (why === 'rounds') one.mostRounds += one.roundsAtOnce;
    if (why === 'sensitive' && !text) return void (round.phase = 'sending');
    if (why === 'unknown-send') {
      for (const [number, { state }] of Object.entries(round.sent)) if (state === 'sending') this.tools.out.again(errandOf(round, Number(number)));
      return;
    }
    // Work that waited can be about something that changed meanwhile, so it begins again.
    const { id, itemId, units } = round;
    const said = why === 'rounds' || why === 'limit' || why === 'clash' || why === 'signed-out' ? round.note : 'The user looked at this, and wants you to go on with all of these comments.';
    one.round = { ...newRound(units), id, itemId, note: text ? `The user says about it: ${text}` : said };
    for (const { talkId } of units) one.again[talkId] = 0;
  }

  /** Another agent does the rounds in which this chat works. That of a watch of its own stays. */
  withOther(chatId: string, agent: Chosen): boolean {
    const one = [...this.all.values()].find((it) => it.own && it.chatId === chatId && !it.hasEnded);
    if (one) this.list().setOne(one.source.url, { agent });
    return one !== undefined;
  }

  /** What the window shows, and again at each change. */
  follow(send: (value: TopicValue<typeof contract, 'watches'>) => void) {
    const tell = () => send({ watches: [...this.all.values()].filter(({ own }) => !own).map(shown), means: MEANS, notWith: NOT_WITH });
    this.followers.add(tell);
    tell();
    return () => void this.followers.delete(tell);
  }

  /** For the list of all pull requests. */
  doing(facts: Facts): Doing | null {
    const one = this.all.get(facts.url);
    if (!one || one.hasEnded || (one.own && !this.mayWork(one))) return null;
    const { round, card, own, problem, mostRounds } = one;
    const { chats, agents } = this.tools.host;
    const chatId = own ? own.homeId : one.chatId;
    // A card that does not hold up the rest.
    const aside = own && [...Object.values(one.strangers), ...Object.values(own.asides)].map((id) => chats.item(id)).find((it) => isOpen(it));
    const item = card ? chats.item(card.id) : aside;
    const about = { problem, chat: chatId ? { chatId, turnId: item?.turnId ?? null, itemId: item?.id ?? null } : null, workId: (own && one.chatId) || null };
    const who = [...new Set((card ?? round)?.units.flatMap(({ kind, parts }) => (kind === 'check' ? [] : parts).map(({ author }) => author)) ?? [])];
    if (card) return { ...about, status: card.why === 'ready' ? { is: 'ready' } : card.why === 'left' ? { is: 'left', who } : { is: 'stopped', why: card.why } };
    if (problem) return { ...about, status: heldBy(problem, agents.get(chats.get(one.chatId)?.agentId ?? '')?.name) };
    if (round) {
      // An agent that is at work ends its turn.
      if (this.isHeldByPause(round) && !(this.busy.has(facts.url) && (round.phase === 'agent' || round.phase === 'check'))) return { ...about, status: { is: 'paused' } };
      if (round.phase === 'sending') return { ...about, status: { is: 'sends' } };
      // Also while it looks whether there is a place by now: no agent works yet, and the row would say so for a moment each time.
      const { agentId } = chats.get(one.chatId) ?? {};
      if (own && round.phase === 'begin' && (!this.atWork.has(facts.url) || (agentId && !chats.hasRoom(agentId)))) return { ...about, status: { is: 'turn' } };
      const checks = round.units.filter(({ kind }) => kind === 'check').length;
      return { ...about, status: { is: 'works', comments: round.units.length - checks, who, checks, round: one.rounds + 1, of: mostRounds } };
    }
    if (!own) return null;
    if (item?.kind === 'watch') return { ...about, status: { is: 'stopped', why: item.why } };
    // What the agent answered waits for the others. Only what the user took on is theirs.
    return { ...about, status: byGitHub({ ...facts, openThreads: own.left.filter((id) => !isCheck(id)).length }) };
  }

  /** What of an agent a merge at this moment would leave behind, for the user. */
  leftBy(url: string): string | null {
    const one = this.all.get(url);
    if (!one || one.hasEnded || (one.own && !this.goesOn(one))) return null;
    const { round, card } = one;
    // Until it has read what is new, nobody can tell that nothing there is for it. "quiet": it waits until nobody writes any more.
    if (!card) return round || one.quiet || this.unread.has(url) ? 'An agent is not done with what came in.' : null;
    if (!round || !sendsRound(card.why)) return 'The agent stopped, and waits for you.';
    if (commitOf(round)) return 'A change of the agent waits for your yes, and is not in it.';
    const { length } = round.answers.filter(({ number }) => unitOf(round, number).kind !== 'check');
    return length === 1 ? 'The answer of the agent waits for your yes.' : length ? 'The answers of the agent wait for your yes.' : 'The agent is done, and waits for your yes.';
  }

  isDecided = (url: string, id: string, hash: string) => this.all.get(url)?.decided?.[id] === hash;
  private decided(one: Kept, units: Unit[]) {
    for (const { kind, parts } of units) if (kind === 'review') one.decided = { ...one.decided, ...Object.fromEntries(parts.map(({ id, hash }) => [id, hash])) };
  }

  /** What was there before agents were on, and waits for a yes or a no. */
  beforeOf(url: string): BeforeOf | undefined {
    const one = this.all.get(url);
    if (!one?.own || one.hasEnded || !this.mayWork(one)) return undefined;
    const { before, beforeFrom: from = [] } = one.own;
    const checks = Object.keys(before).filter(isCheck).length;
    return from.length || checks ? { comments: from.length, checks, from: from.slice(0, MOST_FROM) } : undefined;
  }

  inProject = (projectId: string) => watchedThere(this.in(projectId).map(({ number }) => String(number)));

  /** It does not begin again by itself when the project comes back. */
  onProject(projectId: string, change: 'removed' | 'restored') {
    if (change === 'removed') for (const one of this.in(projectId)) this.letGo(one);
  }

  private in = (projectId: string) => [...this.all.values()].filter((one) => !one.hasEnded && !one.own && this.tools.host.chats.get(one.chatId)?.projectId === projectId);

  running(): string[] {
    const { length } = [...this.all.values()].filter(({ hasEnded, own }) => !hasEnded && !own);
    return length ? [length === 1 ? 'watching 1 pull request' : `watching ${length} pull requests`] : [];
  }

  /** One for all pull requests, because one sign-in is enough. */
  waiting(): PluginWait[] {
    const out = [...this.all.values()].filter((one) => !one.hasEnded && one.problem && one.signedOutAt !== undefined && (!one.own || this.goesOn(one))).sort((a, b) => a.signedOutAt! - b.signedOutAt!);
    const [first] = out;
    if (!first) return [];
    const note = `${out.length === 1 ? 'The pull request that Puffin watches waits' : `${out.length} pull requests that Puffin watches wait`} until then. Nothing that came in is lost.`;
    return [{ id: 'sign-in', version: first.problem!.message, since: first.signedOutAt!, projectId: null, title: 'Sign in to GitHub again', about: 'Pull requests wait until then', problem: first.problem!, note, opens: null }];
  }

  stop() {
    clearTimeout(this.timer);
    this.stopping.abort();
  }

  // ---- The record ----

  /** Throws when it cannot be stored, or when the plugin stops. Then the step after it does not happen. */
  private save(one: Kept) {
    this.stopping.signal.throwIfAborted();
    // A step that was on its way when a watch took its place stores nothing over that.
    if (this.all.get(one.source.url) !== one && one.hasEnded) return;
    this.tools.host.store.write({ [KEY + one.source.url]: one.own && one.hasEnded ? undefined : one });
    this.rest(one);
    for (const tell of this.followers) tell();
    this.tools.host.changed();
    if (one.own) this.list().changed();
  }

  /** The chat of the user in which this is shown. One that Puffin did not make gets one now. */
  private talkOf(one: Kept): string {
    const { own, chatId, source, repositoryId } = one;
    if (!own) return chatId;
    const { host } = this.tools;
    const { chats, agents } = host;
    own.homeId ??= this.list().homeOf(source.url);
    const home = own.homeId ? chats.get(own.homeId) : undefined;
    if (home && (home.removedAt === null || isHalf(one))) return home.id;
    const project = projectOf(host.projects(), repositoryId);
    if (!project) throw new ProblemError('invalid', 'No project of yours has this repository any more.');
    const usual = agents.usual();
    if (!usual) throw noAgent();
    own.homeId = chats.open({ projectId: project.id, ...usual, repositories: [{ repositoryId, access: 'change' }], text: `Pull request ${one.number}`, source }, one.branch ? { onPull: { number: one.number, remote: one.remote, branch: one.branch } } : {});
    // The chat of the rounds says it itself when another one works in them.
    if (!this.chosenFor(one)) this.tellAgent(own.homeId, `${nameIn(host, usual)} works on this pull request, as in your newest chat. You can choose another agent for it in the pull request.`);
    return own.homeId;
  }

  /** Not while the round itself waits and nothing of it is out: that can take days. */
  private holdsChat = ({ round, card, hasEnded, problem }: Kept) =>
    round !== null && round.phase !== 'begin' && !card && !hasEnded && !(isUnsent(round) && (problem !== null || this.isHeldByPause(round)));
  private isHeldByPause = (round: Round) => this.tools.out.isPaused() && !round.isYes;

  /** The user paused everything. What waits for that says so. */
  paused() {
    for (const one of this.all.values()) if (one.own && !one.hasEnded) this.showWait(one);
  }

  /** Why its round waits is something else now. */
  private showWait(one: Kept) {
    this.rest(one);
    if (one.round && this.tools.host.chats.item(one.round.itemId)) this.show(one);
  }

  /** While a round is going on, what the user writes in their chat waits. */
  private rest(one: Kept) {
    const { own, source: { url } } = one;
    const holds = own?.homeId && this.holdsChat(one);
    if (holds && !this.resting.has(url)) this.resting.set(url, this.tools.host.chats.rest(own.homeId!));
    if (!holds) {
      this.resting.get(url)?.();
      this.resting.delete(url);
    }
  }

  /** The chat shows what the record says, also when the engine stopped between the two. */
  private show(one: Kept, hasTurn = false) {
    const { host } = this.tools;
    const { round, card, source, own } = one;
    const signature = this.signatureOf(one);
    if (!round && !card) return;
    const chatId = this.talkOf(one);
    const put = (id: string, item: NewItem) => {
      if (host.chats.item(id)) host.chats.changeItem(id, item);
      else host.chats.addItem(chatId, item, id);
    };
    // Not before its own turn began: it would stand in the one before.
    if (round && (hasTurn || own || host.chats.item(round.itemId)) && (!own || round.phase !== 'begin' || host.chats.item(round.itemId))) {
      put(round.itemId, {
        kind: 'round', source, round: one.rounds + 1, comments: commentsOf(round.units), threads: threadsOf(round.units), ...(own && { mostRounds: one.mostRounds, workId: one.chatId, checks: checksOf(round.units), problem: one.problem, isPaused: this.isHeldByPause(round), holdsChat: this.holdsChat(one) }), files: round.work?.files ?? [], tests: round.tests, commit: commitOf(round),
        pushed: round.push === 'done' && round.work ? { commit: round.work.commit, branch: one.branch, at: round.pushedAt! } : null,
        answers: round.answers.filter(({ number }) => unitOf(round, number).kind !== 'check').map(({ number, text }) => ({ commentId: unitOf(round, number).parts.at(-1)!.id, text: (own || one.asksFirst) && !round.sent[number] ? text : signed(text, signature), url: round.sent[number]?.url ?? null, isResolved: round.sent[number]?.isResolved ?? false })),
        askedAgain: Object.entries(round.askAgain ?? {}).flatMap(([login, isDone]) => (isDone ? [login] : [])), state: card?.why === 'ready' && !one.hasEnded ? 'ready' : card || one.hasEnded ? 'stopped' : round.phase === 'sending' ? 'sending' : 'working',
      });
    }
    if (card && !host.chats.item(card.id)) put(card.id, { kind: 'watch', source, why: card.why, text: card.text, note: card.note, comments: commentsOf(card.units), threads: threadsOf(card.units), ...(own && { checks: checksOf(card.units) }), ...(round && sendsRound(card.why) && { roundId: round.itemId }), ...(card.asksFor && { asksFor: card.asksFor }), state: 'open' });
  }

  private signatureOf = (one: Kept) => (one.own ? this.list().forAll().signature : one.signature) ?? '';

  /** Waits for the user. */
  private ask(one: Kept, why: Why, text: string, note: string | null = null, units = one.round?.units ?? [], asksFor?: string[], signIn?: { saidNo: boolean }): false {
    if (one.hasEnded) return false;
    // Nobody would see it. What is there stays, and the rest does not go.
    if (isHalf(one) && this.isGone(one)) {
      if (one.own) this.putDown(one);
      else this.finish(one);
      return false;
    }
    const sent = one.round && !isUnsent(one.round);
    one.card = { id: randomUUID(), why, text: why === 'ready' || why === 'left' ? text : `${text}${sent ? ' What was sent until then is in this round.' : ' Nothing was pushed or answered.'}`, note: note && visible(note), units, ...(asksFor && { asksFor }), ...(signIn && { signIn }) };
    this.save(one);
    this.show(one);
    return false;
  }

  private finish(one: Kept) {
    if (one.hasEnded && this.all.get(one.source.url) !== one) return;
    const { host } = this.tools;
    const { card, round } = one;
    const isWorking = round?.phase === 'agent' || round?.phase === 'check';
    if (one.own) this.forgetAsked(one);
    one.hasEnded = true;
    for (const some of [this.held, this.failedAt, this.hurried]) some.delete(one.source.url);
    this.save(one);
    if (host.chats.get(one.own ? (one.own.homeId ?? '') : one.chatId)) {
      this.show(one);
      for (const id of [card?.id, ...Object.values(one.strangers), ...Object.values(one.own?.asides ?? {})]) if (id && isOpen(host.chats.item(id))) host.chats.changeItem(id, { state: 'dropped' });
      if (isWorking) host.chats.stop(one.chatId);
    }
    if (one.own) return void this.all.delete(one.source.url);
    // Only what is asked again when the user starts it once more has to stay.
    Object.assign(one, { round: null, card: null, seen: {}, ticked: {}, quiet: null });
    this.save(one);
  }

  // ---- Looking ----

  private later(time: number) {
    if (this.stopping.signal.aborted) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.tools.goOn(this.tick().finally(() => this.later(this.paces.tick)));
    }, time);
  }

  private async tick() {
    const now = Date.now();
    for (const one of this.all.values()) if (!one.hasEnded && one.card?.signIn && one.nextAt <= now) this.askAgain(one, one.card);
    const due = [...this.all.values()].filter((one) => !one.hasEnded && !one.card && one.nextAt <= now && !this.busy.has(one.source.url) && (!one.own || this.goesOn(one)));
    const isSmall = (one: Kept) => !one.own && !one.round && !one.quiet && now - one.fullAt < this.paces.full && one.short !== null;
    for (const one of due) if (!isSmall(one)) this.kick(one);
    const byHost = Map.groupBy(due.filter(isSmall), ({ at }) => at.host);
    await Promise.all([...byHost.values()].map(async (some) => {
      const news = some.map((one) => this.unread.get(one.source.url));
      const found = await askShort(this.tools.github, some).catch((error: unknown) => error as Error);
      if (this.stopping.signal.aborted) return;
      for (const [index, one] of some.entries()) {
        if (one.hasEnded || this.busy.has(one.source.url)) continue;
        const short = found instanceof Error ? found : found[index];
        if (short instanceof Error || !short) this.trouble(one, short ?? new ProblemError('not-found', 'GitHub does not show this pull request any more.'));
        else if (hashOf(short) !== hashOf(one.short)) this.kick(one);
        else {
          Object.assign(one, { lookedAt: Date.now(), problem: null, troubles: 0 });
          this.wait(one);
          this.save(one);
          this.read(one.source.url, news[index]);
        }
      }
    }));
  }

  /** Works on it for as long as there is something to do now. */
  private kick(one: Kept) {
    const { url } = one.source;
    if (this.busy.has(url)) return;
    this.busy.add(url);
    this.tools.goOn((async () => {
      const news = this.unread.get(url);
      try {
        while (!one.hasEnded && !one.card && (await this.step(one))) {
          if (one.problem) Object.assign(one, { problem: null, troubles: 0 });
          this.save(one);
        }
        this.read(url, news);
      } catch (error) {
        if (error instanceof IsPaused) this.heldBack(one);
        else if (error instanceof NoRoom) Object.assign(one, { problem: null, nextAt: Date.now() + this.paces.tick }); // What is stored is what there was before this try.
        else if (!one.own || this.goesOn(one)) this.trouble(one, error);
      } finally {
        this.busy.delete(url);
        this.atWork.give(url);
        if (this.judgesAgain.delete(url)) this.later(0);
      }
    })());
  }

  /** What did not go out is stored as that, or after a restart it would count as sent. */
  private heldBack(one: Kept) {
    if (this.stopping.signal.aborted) return;
    const isPaused = this.tools.out.isPaused();
    // The list of all goes on with it at once after the pause. Without one the user chose something else, so it is judged again now.
    one.nextAt = !one.own ? Date.now() + this.paces.tick : isPaused ? Date.now() + this.paces.full : 0;
    try {
      if (one.own && !isPaused && !this.goesOn(one)) return this.putDown(one);
      this.save(one);
      if (!one.hasEnded) this.show(one);
    } catch (fault) {
      this.tools.host.fault('storing what a watch knows', fault);
    }
    if (one.own && !isPaused) this.judgesAgain.add(one.source.url);
  }

  /** The agent is signed in, as far as it knows itself. While it says no nothing starts, everything stays as it is, and it is asked again. */
  private async canWork(one: Kept): Promise<boolean> {
    const { chats } = this.tools.host;
    const { url } = one.source;
    const { problem, askAt } = await this.signIns.ask(chats.get(one.chatId)!.agentId);
    if (one.hasEnded || this.stopping.signal.aborted) return false;
    if (!problem) {
      this.held.delete(url);
      const { agentId, modelId } = chats.get(one.chatId)!;
      const full = chats.fullNow(agentId, modelId);
      if (!full && chats.hasRoom(agentId)) return true;
      // A turn now would only fail, or be one too many.
      delete one.signedOutAt;
      Object.assign(one, full ? { problem: { ...full, fix: BY_ITSELF }, nextAt: full.until ?? Date.now() + 5 * this.paces.short } : { problem: null, nextAt: Date.now() + this.paces.tick });
      this.save(one);
      this.show(one);
      return false;
    }
    this.held.add(url);
    delete one.signedOutAt; // This one is about the agent.
    Object.assign(one, { problem: { ...problem, ...(problem.fix && { fix: problem.fix.replace(THEN_CONTINUE, 'Puffin goes on by itself after that.') }) }, nextAt: askAt });
    this.save(one);
    this.show(one);
    return false;
  }

  /** They can have signed in, or chosen another agent. */
  private userIsHere() {
    this.signIns.hurry();
    this.goOnSooner();
    // The agent says that somebody is signed in, and its turns fail on that. Each try is a turn, so not one for each click.
    for (const one of this.all.values()) {
      const { url } = one.source;
      if (one.hasEnded || one.card || this.held.has(url) || this.hurried.has(url) || one.problem?.code !== 'agent-not-signed-in') continue;
      const next = (this.failedAt.get(url) ?? 0) + this.paces.short / 6;
      if (next >= one.nextAt) continue;
      one.nextAt = next;
      this.hurried.set(url, 'waits');
      if (next <= Date.now()) this.later(0);
    }
  }

  /** What waits for a yes of its agent. */
  private goOnSooner() {
    const waiting = [...this.all.values()].filter((one) => !one.hasEnded && (one.card ? one.card.signIn : this.held.has(one.source.url)));
    for (const one of waiting) {
      const chat = this.tools.host.chats.get(one.chatId);
      if (chat) one.nextAt = Math.min(one.nextAt, this.signIns.nextFor(chat.agentId));
    }
    if (waiting.some(({ nextAt }) => nextAt <= Date.now())) this.later(0);
  }

  /** While a card about signing in waits for the user. */
  private askAgain(one: Kept, card: NonNullable<Kept['card']>) {
    const { url } = one.source;
    if (this.busy.has(url)) return;
    this.busy.add(url);
    this.tools.goOn((async () => {
      const { chats } = this.tools.host;
      try {
        const chat = chats.get(one.chatId);
        const pause = 5 * this.paces.short;
        const { problem, askAt } = chat && chat.removedAt === null ? await this.signIns.ask(chat.agentId, pause) : { problem: null, askAt: 0 };
        if (one.card !== card || one.hasEnded || this.stopping.signal.aborted) return;
        one.nextAt = problem ? askAt : Date.now() + pause;
        const isBack = card.signIn!.saidNo && !problem;
        card.signIn!.saidNo ||= problem !== null;
        if (isBack) {
          const { id, itemId, units, note } = one.round!;
          Object.assign(one, { round: { ...newRound(units), id, itemId, note }, card: null, problem: null, troubles: 0, nextAt: 0 });
        }
        this.save(one);
        if (isBack) chats.changeItem(card.id, { state: 'dropped' });
        if (isBack) this.show(one);
      } catch (error) {
        one.nextAt = Date.now() + LONGEST_PAUSE;
        if (!this.stopping.signal.aborted) this.tools.host.fault('asking whether somebody is signed in', error);
      } finally {
        this.busy.delete(url);
      }
    })());
  }

  /** It tries again, each time later. */
  private trouble(one: Kept, error: unknown) {
    if (this.stopping.signal.aborted) return;
    if (!(error instanceof ProblemError)) this.tools.host.fault('watching a pull request', error);
    one.troubles++;
    const since = one.problem ? one.signedOutAt : undefined;
    if (error instanceof SignInNeeded) one.signedOutAt = since ?? Date.now();
    else delete one.signedOutAt;
    one.problem = toProblem(error);
    one.nextAt = Date.now() + Math.min(LONGEST_PAUSE, this.paces.short * 2 ** Math.min(Math.max(one.troubles, one.round?.signedOut ?? 0) - 1, 10));
    if (one.problem.code === 'agent-at-limit' && one.problem.until !== undefined) one.nextAt = Math.max(one.nextAt, one.problem.until);
    try {
      this.save(one);
      this.show(one);
    } catch (fault) {
      this.tools.host.fault('storing what a watch knows', fault); // Such as with a full disk. It goes on from what is stored.
    }
  }

  private wait(one: Kept) {
    const now = Date.now();
    one.nextAt = now + (one.own ? this.paces.full : this.paces.short * (now - one.eventAt < HOUR ? 1 : 5));
  }

  /** What was new when it began to look is read now, so that holds up no merge any more. */
  private read(url: string, news: object | undefined) {
    if (!news || this.unread.get(url) !== news || this.stopping.signal.aborted) return; // Or something newer came meanwhile.
    this.unread.delete(url);
    this.list().changed();
  }

  /** One thing. False when there is nothing more to do now. */
  private step(one: Kept): Promise<boolean> | boolean {
    if (one.own) return this.stepOwn(one, one.own);
    const chat = this.tools.host.chats.get(one.chatId);
    if (!chat || (chat.removedAt !== null && !isHalf(one))) {
      this.finish(one);
      return false;
    }
    if (chat.removedAt !== null) one.isEnding = true;
    if (!one.round) return this.look(one);
    this.show(one);
    return this.stepIn(one, one.round);
  }

  private stepIn(one: Kept, round: Round): Promise<boolean> | boolean {
    return round.phase === 'begin' ? this.begin(one, round) : round.phase === 'agent' ? this.afterAgent(one, round) : round.phase === 'check' ? this.check(one, round) : this.send(one, round);
  }

  private async full(one: Kept): Promise<Pull> {
    const askedAt = Date.now();
    const pull = await askFull(this.tools.github, one.at, one.number);
    if (one.own && isJustBefore(askedAt, pull)) one.own.facts = ''; // So the next look at the list comes back to it.
    one.mergesItself = pull.mergesItself;
    if (pull.login !== one.account) throw new SignInNeeded(`\`gh\` is signed in as ${pull.login}, and this pull request is of ${one.account}.`, `Run \`gh auth switch --user ${one.account}\` in a terminal. Puffin notices it by itself.`);
    return pull;
  }

  private async look(one: Kept): Promise<boolean> {
    this.wait(one); // First, because the user can want it sooner while this waits for GitHub.
    const askedAt = Date.now();
    const pull = await this.full(one);
    const now = Date.now();
    Object.assign(one, { lookedAt: now, fullAt: now, short: isJustBefore(askedAt, pull) ? null : { updatedAt: pull.updatedAt, state: pull.state, headRefOid: pull.head }, problem: null, troubles: 0 });
    if (pull.state !== 'OPEN' || one.isEnding) {
      this.finish(one);
      return false;
    }
    const others = marksIn(pull, this.installation).filter((mark) => !one.others.includes(mark));
    if (others.length) {
      one.others.push(...others); // Once is enough: the user may want both.
      return this.ask(one, 'clash', 'Another Puffin answers in this pull request too, so the two would work on the same comments.');
    }
    const { units, strangers } = await this.newIn(one, pull);
    for (const [name, said] of strangers) this.tellStranger(one, name, said);
    if (!units.length) {
      one.quiet = null;
      this.save(one);
      return false;
    }
    // The user has just chosen these, so there is nothing to wait for. The others wait until nobody writes any more.
    const chosen = units.filter(({ parts }) => parts.every(({ id, hash }) => one.ticked[id] === hash));
    const key = hashOf(units.map(({ parts }) => parts.map(({ id, hash }) => [id, hash])));
    if (one.quiet?.key !== key) {
      one.quiet = { key, since: now };
      one.eventAt = now;
    }
    if (!chosen.length && now - one.quiet.since < this.paces.quiet) {
      one.nextAt = Math.min(now + this.paces.short, one.quiet.since + this.paces.quiet);
      this.save(one);
      return false;
    }
    one.quiet = null;
    const ready = chosen.length ? chosen : units;
    one.round = newRound(ready);
    if (one.rounds >= one.mostRounds) return this.ask(one, 'rounds', `An agent worked on comments here ${one.rounds} times, which is as often as you allowed. There are new ones.`);
    const again = ready.filter(({ talkId }) => (one.again[talkId] ?? 0) >= MOST_AGAIN);
    if (again.length) return this.ask(one, 'unclear', 'The same thread came back after two answers, so the agent does not seem to understand it.', null, again);
    return true;
  }

  /** What was written since the last round, by those who count and by others. */
  private async newIn(one: Kept, pull: Pull) {
    const asked = new Map<string, Promise<boolean>>();
    const counts = (who: Written['author']): Promise<boolean> => {
      const name = nameOf(who).toLowerCase();
      if ((one.own ? this.list().alsoFrom(one.repositoryId) : one.alsoFrom).includes(name)) return Promise.resolve(true);
      if (who.isBot) return Promise.resolve(false);
      if (!asked.has(name)) asked.set(name, askMayWrite(this.tools.github, one.at, who.login));
      return asked.get(name)!;
    };
    const units: Unit[] = [];
    const strangers = new Map<string, { talk: Talk; parts: Part[] }[]>();
    for (const talk of pull.talks) {
      if (isOver(one, talk)) continue;
      const isOwnWord = (it: Written) => it.isMine && !MARK.test(it.raw);
      const last = talk.said.findLastIndex(isOwnWord);
      const parts: Part[] = [];
      for (const [index, it] of talk.said.entries()) {
        if (it.isMine || one.seen[it.id] === it.hash || one.own?.before[it.id] === it.hash) continue;
        const isTicked = one.ticked[it.id] === it.hash;
        // The user answered it already. When it was edited after that, it counts again.
        if (index < last && !isTicked && !one.seen[it.id]) {
          one.seen[it.id] = it.hash;
          continue;
        }
        const part = { id: it.id, hash: it.hash, author: nameOf(it.author), text: it.text, url: it.url };
        const isByOther = it.editor !== null && nameOf(it.editor) !== nameOf(it.author) && it.editor.login !== one.account;
        if (isTicked || ((await counts(it.author)) && (!isByOther || (await counts(it.editor!))))) parts.push(part);
        else {
          const who = isByOther && (await counts(it.author)) ? nameOf(it.editor!) : part.author;
          const all = strangers.get(who) ?? [];
          if (all.at(-1)?.talk !== talk) all.push({ talk, parts: [] });
          all.at(-1)!.parts.push({ ...part, author: who });
          strangers.set(who, all);
        }
      }
      if (!parts.length) continue;
      const others: Before[] = [];
      for (const it of talk.said) if (!parts.some(({ id }) => id === it.id) && (it.isMine || (await counts(it.author)))) others.push(wordOf(it));
      const before = fewOf(others);
      const people = pull.talks.flatMap(({ said }) => said).filter(({ id, author }) => parts.some((part) => part.id === id) && !author.isBot).map(({ author }) => author.login);
      units.push({ number: units.length + 1, kind: talk.kind, talkId: talk.id, path: talk.path, line: talk.line, replyTo: talk.replyTo, before, parts, ...placesIn(talk, before, parts), reviewers: talk.kind === 'comment' ? [] : [...new Set(people)] });
    }
    return { units, strangers };
  }

  /** Once for each. Meanwhile it goes on with what others write. */
  private tellStranger(one: Kept, name: string, said: { talk: Talk; parts: Part[] }[]) {
    const known = one.strangers[name.toLowerCase()];
    const { host } = this.tools;
    if (one.own && !this.isFirst(one, name)) return;
    if (known && host.chats.item(known)) return;
    const id = known ?? randomUUID();
    one.strangers[name.toLowerCase()] = id;
    this.save(one);
    const threads = threadsOf(said.map(({ talk, parts }) => {
      const before = fewOf(talk.said.filter((it) => !parts.some((part) => part.id === it.id)).map(wordOf));
      return { ...talk, talkId: talk.id, before, ...placesIn(talk, before, parts) };
    }));
    host.chats.addItem(this.talkOf(one), {
      kind: 'watch', source: one.source, why: 'stranger', note: null, state: 'open', comments: commentsOf(said.map(({ talk, parts }) => ({ kind: talk.kind, parts }))), threads,
      text: `GitHub does not say that ${name} can write in this repository, so Puffin does nothing with their comments. You can let them count for ${one.own ? 'all pull requests of this repository' : 'this pull request'}.`,
    }, id);
  }

  // ---- A round ----

  private async begin(one: Kept, round: Round): Promise<boolean> {
    const { host } = this.tools;
    if (!(await this.canWork(one))) return false;
    const pull = await this.full(one);
    if (pull.state !== 'OPEN') {
      this.finish(one);
      return false;
    }
    // What somebody solved, took away or wrote otherwise meanwhile is looked at again.
    const isStill = ({ talkId, parts, check }: Unit) => {
      if (check) return one.ticked[talkId] !== undefined || parts[0]!.hash === pull.head;
      const talk = pull.talks.find(({ id }) => id === talkId);
      return talk && !isOver(one, talk) && parts.every((part) => talk.said.some(({ id, hash }) => id === part.id && hash === part.hash));
    };
    round.units = round.units.filter(isStill);
    round.answers = []; // Of the work before this. One of a point that is gone could not be shown.
    if (!round.units.length) {
      one.round = null;
      return true;
    }
    await this.checkPlace(one, pull);
    round.head = await host.remote.fetch(one.repositoryId, placeOf(one), `${refFor(one)}/head`);
    Object.assign(round, { work: null, tests: null, isReminded: false, isFixing: false, hasToFix: false, isYes: false, toSay: null });
    const about = round.units.map((unit) => describe(unit)).join('\n\n---\n\n');
    return this.letWork(one, round, { text: about, instructions: instructionsFor(one, round), commit: round.head });
  }

  private async letWork(one: Kept, round: Round, message: { text: string; instructions: string; commit?: string }): Promise<boolean> {
    const { chats } = this.tools.host;
    round.turnBefore = (await chats.afterTurn(one.chatId)).id;
    // Asked again: others can have begun while this one was fetched.
    if (message.commit && !chats.hasRoom(chats.get(one.chatId)!.agentId)) throw new NoRoom();
    round.phase = 'agent';
    this.save(one);
    try {
      chats.goOn(one.chatId, { ...message, source: one.source });
    } catch (error) {
      round.phase = 'begin';
      if (error instanceof ProblemError && error.problem.code === 'over-limit') return this.ask(one, 'limit', 'This chat used what you allowed.');
      throw error;
    }
    this.show(one, true);
    return true;
  }

  private async afterAgent(one: Kept, round: Round): Promise<boolean> {
    const { chats } = this.tools.host;
    const turn = await chats.afterTurn(one.chatId);
    if (one.hasEnded || one.round !== round || this.stopping.signal.aborted) return false;
    if (turn.id === round.turnBefore) {
      round.phase = 'begin';
      return true;
    }
    this.show(one, true); // The engine can have stopped before it did.
    if (turn.state === 'stopped' && turn.stoppedBy === 'limit') return this.ask(one, 'limit', 'This chat used what you allowed.');
    if (turn.state === 'stopped' && turn.stoppedBy === 'user') return this.ask(one, 'unclear', 'You stopped the agent.');
    if (turn.state !== 'done') {
      // The agent did nothing, so this was no try.
      if (turn.problem?.code === 'agent-not-signed-in' && chats.didNothing(turn.id)) {
        round.phase = 'begin';
        const { url } = one.source;
        this.failedAt.set(url, Date.now());
        const counted = round.signedOut ?? 0;
        const isHurried = counted > 0 && this.hurried.get(url) === 'waits';
        if (isHurried) this.hurried.set(url, 'tried');
        else this.hurried.delete(url);
        round.signedOut = isHurried ? counted : counted + 1;
        one.troubles = round.signedOut - 1; // The pauses go by the times that count as well.
        if (round.signedOut >= MOST_SIGNED_OUT) {
          this.ask(one, 'signed-out', `The agent could not begin ${MOST_SIGNED_OUT} times. ${turn.problem.message} ${turn.problem.fix?.replace(THEN_CONTINUE, 'Then choose Go on.') ?? ''}`.trim(), null, round.units, undefined, { saidNo: false });
          return false;
        }
        throw new ProblemError(turn.problem.code, turn.problem.message, turn.problem.fix?.replace(THEN_CONTINUE, 'Puffin tries it again by itself.'));
      }
      if (turn.problem?.code === 'agent-at-limit') {
        round.phase = 'begin';
        const { code, message, until } = turn.problem;
        throw new ProblemError(code, message, BY_ITSELF, until);
      }
      if (round.cuts >= MOST_CUTS) return this.ask(one, 'unclear', `The work was broken off ${MOST_CUTS + 1} times.${turn.problem ? ` The last time: ${turn.problem.message}` : ''}`);
      round.cuts++;
      round.phase = 'begin';
      if (turn.problem) throw new ProblemError(turn.problem.code, turn.problem.message, turn.problem.fix);
      return true;
    }
    const missing = round.units.filter(({ number }) => !round.answers.some((answer) => answer.number === number));
    if (missing.length && !round.isReminded) {
      if (!(await this.canWork(one))) return false;
      round.isReminded = true;
      return this.letWork(one, round, { text: '', instructions: `You did not give an answer for number ${missing.map(({ number }) => number).join(', ')}. Use the tool propose_answers for ${missing.length === 1 ? 'it' : 'each of them'}, also when you could not do what it asks.` });
    }
    if (missing.length) return this.ask(one, 'unclear', `The agent gave no answer for ${missing.length === 1 ? 'a comment' : `${missing.length} comments`}.`, null, missing);
    // In the list of all a no goes to who asked, with its reason. After the last round the user hears of it.
    const against = round.answers.filter(({ number, kind }) => (one.own && unitOf(round, number).kind !== 'check' ? kind !== 'disagree' : true) && (WHY[kind] || (kind === 'answer' && unitOf(round, number).kind === 'check')));
    if (against.length) {
      const isAboutCheck = unitOf(round, against[0]!.number).kind === 'check';
      const why = (!isAboutCheck && WHY[against[0]!.kind]) || 'unclear';
      const text = isAboutCheck ? 'The agent could not solve why a check fails.' : { disagrees: 'The agent does not agree with a comment.', unclear: 'The agent does not understand a comment well enough.', 'too-much': 'A comment asks for more than this pull request is about.' }[why];
      return this.ask(one, why, text, against.map((answer) => answer.text).join('\n\n'), against.map(({ number }) => unitOf(round, number)));
    }
    const work = await chats.work(one.chatId, (proposed) => messageFrom(proposed, one.number));
    if (one.round !== round) return false;
    round.work = work;
    const left = round.work ? null : chats.leftOut(one.chatId);
    if (!round.work && round.answers.some(({ kind }) => kind === 'done')) return this.ask(one, 'unclear', `The agent says that it did what a comment asks, but nothing changed${left ? ` that Puffin sends. ${left}` : '.'}`, round.answers.map(({ text }) => text).join('\n\n'));
    // Or git could throw it away before it is pushed.
    if (round.work) await this.tools.host.git(await this.tools.topOf(one.repositoryId), ['update-ref', `${refFor(one)}/ours`, round.work.commit]);
    round.phase = 'check';
    return true;
  }

  private async check(one: Kept, round: Round): Promise<boolean> {
    const { host, topOf } = this.tools;
    this.show(one);
    if (round.toSay) {
      if (!(await this.canWork(one))) return false;
      const instructions = `The user looked at your work and your answers, and says about it: ${round.toSay}\n\nDo what they say, and give your answers again with propose_answers where they changed.`;
      Object.assign(round, { toSay: null, isFixing: false });
      return this.letWork(one, round, { text: '', instructions });
    }
    if (round.work) {
      if (!round.hasToFix) round.tests = await host.chats.runTests(one.chatId, round.isFixing);
      if (one.hasEnded || one.round !== round) return false;
      if (round.tests?.state === 'failed') {
        const { wants, wantsAbout } = round.tests;
        const closed = wants ? ` They ask for something of yours that is closed when an agent works by itself. ${wantsAbout ?? ''} You can open it for this pull request. Then the agent can read it too.` : '';
        if (round.isFixing) return this.ask(one, 'tests-fail', `The tests still fail after the agent tried to solve it.${closed}`, round.tests.output.slice(-LONGEST_OUTPUT), round.units, wants);
        round.hasToFix = true;
        if (!(await this.canWork(one))) return false;
        round.hasToFix = false;
        round.isFixing = true;
        return this.letWork(one, round, { text: round.tests.output.slice(-LONGEST_OUTPUT), instructions: `The tests of the project fail with your work: \`${round.tests.command}\`. What it printed is below. Solve it, and give your answers again with propose_answers where they changed. When they failed before your work too, or cannot run here, say so in your answer and stop.` });
      }
    }
    const env = await host.env();
    const sensitive =
      round.answers.map(({ text }) => keyIn(text, env)).find((one) => one !== null) ??
      (round.work && (keyIn(round.work.message, env) ?? (await sensitiveIn(host, await topOf(one.repositoryId), round.head!, round.work.commit, env))));
    const found = [sensitive, round.work && notOfAgent(round.work)].filter((one) => typeof one === 'string');
    const warning = found.length ? `There is something in it that Puffin does not send by itself: ${visible(found.join('. And '))}.` : null;
    if (one.own) {
      if (one.round !== round) return false;
      if (await this.joins(one, round)) return true;
    }
    if (this.does(one) === 'prepare') return this.ask(one, 'ready', ['The work and the answers are there. Nothing goes out before you say yes.', one.mergesItself && round.work && 'GitHub merges this pull request by itself, so this change could go in without a look of anybody else.', warning].filter(Boolean).join(' '));
    if (warning) return this.ask(one, 'sensitive', `${warning} When you go on, it is sent as it is now.`);
    round.phase = 'sending';
    return true;
  }

  // ---- What others can see. Always in this order, and each only when the one before is there. ----

  private async send(one: Kept, round: Round): Promise<boolean> {
    if (one.isEnding && isUnsent(round)) {
      this.finish(one);
      return false;
    }
    // Hours can have gone by since the work was looked at: a pause, sleep, or a yes that came late.
    if (!one.own && isUnsent(round)) {
      const { state } = await this.full(one);
      if (state !== 'OPEN' && !canStillGo(round, state)) {
        this.finish(one);
        return false;
      }
    }
    if (one.own && isUnsent(round) && (await this.joins(one, round))) return true;
    if (isUnsent(round) && this.does(one) === 'prepare' && !round.isYes) {
      round.phase = 'check';
      return true;
    }
    if (round.work && round.push !== 'done') return this.push(one, round);
    const next = round.answers.find(({ number }) => unitOf(round, number).kind !== 'check' && !['done', 'gone'].includes(round.sent[number]?.state ?? 'before'));
    if (next) return this.reply(one, round, next);
    if (!round.isResolving || round.askAgain === null || Object.values(round.askAgain).includes(false)) return this.settle(one, round);

    for (const { talkId, parts } of round.units) {
      for (const { id, hash } of parts) one.seen[id] = hash;
      one.again[talkId] = (one.again[talkId] ?? 0) + 1;
    }
    if (one.own) this.tellHome(one, one.own, round);
    this.closeRound(one, round);
    one.rounds++;
    Object.assign(one, { round: null, short: null, eventAt: Date.now() });
    return true;
  }

  /** Asked right before each thing goes out, because the user can turn it off while Puffin waits for an answer of GitHub. */
  private mayStill = (one: Kept, round: Round) => () => {
    if (one.round !== round || one.hasEnded) return false;
    if (isBegun(round)) return true;
    const does = this.does(one);
    return does === 'by-itself' || (does === 'prepare' && round.isYes === true);
  };

  /** What is the same for all that goes out in a round. */
  private errandFor(one: Kept, round: Round, facts: string[] = [], more: Partial<About> = {}): { url: string; by: 'yes' | 'itself'; about: About } {
    const { host } = this.tools;
    const { url } = one.source;
    const chatId = one.own ? one.own.homeId : one.chatId;
    const why = round.isYes ? 'You said yes to it.' : one.own ? 'You let agents work on your pull requests by themselves.' : 'You let an agent watch this pull request.';
    const projectId = (chatId && host.chats.get(chatId)?.projectId) || projectOf(host.projects(), one.repositoryId)?.id || null;
    return { url, by: round.isYes ? 'yes' : 'itself', about: { projectId, chatId, source: sourceOf(one.source), url, facts: [why, ...facts], ...more } };
  }

  private closeRound(one: Kept, round: Round) {
    this.show(one);
    this.tools.host.chats.changeItem(round.itemId, { state: 'done' });
  }

  private async push(one: Kept, round: Round): Promise<boolean> {
    const { remote } = this.tools.host;
    const { commit } = round.work!;
    await this.checkPlace(one);
    const place = placeOf(one);
    const there = await remote.tip(one.repositoryId, place);
    const thing = `push:${one.source.url}:${commit}`;
    if (there === commit) this.tools.out.isThere(thing);
    else {
      if (there !== round.head) {
        const units = round.units.filter(({ number }) => !round.leftOut?.includes(number));
        if (round.hasMoved || !isUnsent(round) || !units.length) return this.ask(one, 'clash', there ? `Somebody else pushed to ${one.branch} while the agent worked.` : `The branch ${one.branch} is not on GitHub any more.`);
        // The first time the agent does its work again, on what is there now.
        Object.assign(round, { hasMoved: true, phase: 'begin', units });
        return true;
      }
      round.push = 'sending';
      this.save(one);
      const may = this.mayStill(one, round);
      const find = async () => ((await remote.tip(one.repositoryId, place)) === commit ? commit : null);
      await this.tools.out.send({
        ...this.errandFor(one, round, ['It went to the branch of the pull request.'], { commit, url: commitUrl(one.from, commit) }), thing, what: 'push', may, find,
        // Whatever it said: only the branch tells whether it is there.
        go: async () => {
          await remote.push(one.repositoryId, place, commit, round.head!);
          const there = await find();
          if (!there) throw new ProblemError('github-unavailable', 'GitHub took the push, but the branch does not have it yet.');
          return there;
        },
      }).catch((error: unknown) => {
        if (error instanceof IsPaused) round.push = 'before';
        throw error;
      });
    }
    Object.assign(round, { push: 'done', pushedAt: Date.now() });
    this.save(one);
    this.show(one);
    return true;
  }

  private async reply(one: Kept, round: Round, { number, text }: Round['answers'][number]): Promise<boolean> {
    const { github, out } = this.tools;
    const unit = unitOf(round, number);
    const sent = (round.sent[number] ??= { state: 'before', url: null, isResolved: false });
    const mark = markOf(this.installation, round.id, number);
    const mayBeThere = sent.state === 'sending';
    if ((one.own || one.asksFirst) && !mayBeThere && !(await this.isAsItWas(one, unit))) {
      sent.state = 'gone'; // Somebody solved it, answered it or wrote it otherwise. What is new in it is for the next round.
      return true;
    }
    sent.state = 'sending';
    this.save(one);
    const at = `repos/${named(one.at)}`;
    const may = this.mayStill(one, round);
    const body = `${signed(text, this.signatureOf(one))}\n\n${mark}`;
    const where = unit.replyTo === null ? `\n\nAbout ${unit.parts.at(-1)!.url}` : '';
    try {
      const url = await out.send({
        ...this.errandFor(one, round), id: errandOf(round, number), what: 'answer', shown: (there) => ({ url: there }), mayBeThere, may,
        find: async () => (await this.full(one)).talks.flatMap(({ said }) => said).find((it) => it.isMine && it.raw.includes(mark))?.url ?? null,
        go: async (ticket) => (unit.kind === 'thread' && unit.replyTo !== null
          ? await github.send<{ html_url: string }>(ticket, one.at, 'POST', `${at}/pulls/${one.number}/comments/${unit.replyTo}/replies`, { body })
          : await github.send<{ html_url: string }>(ticket, one.at, 'POST', `${at}/issues/${one.number}/comments`, { body: `${signed(`${text}${where}`, this.signatureOf(one))}\n\n${mark}` })).html_url,
      });
      Object.assign(sent, { state: 'done', url });
    } catch (error) {
      if (error instanceof Unsure) return this.ask(one, 'unknown-send', 'GitHub did not say whether it took an answer, and does not show it. When you go on, Puffin looks once more, and sends it when it is not there.', text, [unit]);
      const isCertain = error instanceof IsPaused || (error instanceof NotDone && error.isCertain);
      if (!isCertain) throw error;
      if (error instanceof NotDone && (error.status === 404 || error.status === 410)) sent.state = 'gone';
      else {
        sent.state = 'before';
        throw error;
      }
    }
    this.save(one);
    this.show(one);
    return true;
  }

  /** Doing these twice changes nothing, but the first look saves a message to people. */
  private async settle(one: Kept, round: Round): Promise<boolean> {
    const { github, out } = this.tools;
    const pull = await this.full(one);
    const errand = { ...this.errandFor(one, round), may: this.mayStill(one, round) };
    for (const { number, kind } of round.answers) {
      const unit = unitOf(round, number);
      const sent = round.sent[number]!;
      const talk = pull.talks.find(({ id }) => id === unit.talkId);
      if (kind !== 'done' || unit.kind !== 'thread' || sent.state !== 'done' || !talk) continue;
      const thing = `solve:${unit.talkId}`;
      if (talk.isResolved) out.isThere(thing);
      else {
        // Somebody wrote more in it since. That is for the next round, and it would be out of sight.
        const isLast = talk.said.at(-1)!.raw.includes(markOf(this.installation, round.id, number));
        if (!talk.canResolve || !isLast) continue;
        const isTaken = await out.send({
          ...errand, thing, what: 'solve', find: async () => ((await this.full(one)).talks.find(({ id }) => id === unit.talkId)?.isResolved || null),
          go: (ticket) => github.change(ticket, one.at, WATCH_QUESTIONS.resolve, { thread: unit.talkId }).then(() => true as const),
        }).catch(ifRefused);
        if (!isTaken) continue; // It stays open, for the people there.
      }
      sent.isResolved = true;
      if (one.own) one.own.solved = [...new Set([...one.own.solved, unit.talkId])];
      this.save(one);
    }
    round.isResolving = true;
    round.askAgain ??= Object.fromEntries(round.work ? [...new Set(round.units.flatMap(({ reviewers }) => reviewers))].filter((login) => login !== one.account && login !== 'ghost').map((login) => [login, false]) : []);
    this.save(one);
    for (const [login, isDone] of Object.entries(round.askAgain)) {
      if (isDone) continue;
      const thing = `ask-review:${one.source.url}:${login}`;
      if (pull.asked.some((name) => name.toLowerCase() === login.toLowerCase())) out.isThere(thing);
      else {
        const isTaken = await out.send({
          ...errand, ...(LOGIN.test(login) && this.errandFor(one, round, [`It asked ${login} to look again.`])), thing, what: 'ask-review', find: async () => ((await this.full(one)).asked.some((name) => name.toLowerCase() === login.toLowerCase()) || null),
          go: (ticket) => github.send(ticket, one.at, 'POST', `repos/${named(one.at)}/pulls/${one.number}/requested_reviewers`, { reviewers: [login] }).then(() => true as const),
        }).catch(ifRefused);
        if (!isTaken) {
          delete round.askAgain[login]; // Not everyone who comments can be asked.
          continue;
        }
      }
      round.askAgain[login] = true;
      this.save(one);
    }
    this.show(one);
    return true;
  }

  /** The remote can have another address by now. Then nothing goes there. */
  private async checkPlace(one: Kept, pull?: Pull) {
    const { host, topOf } = this.tools;
    const { own, base } = await placesOf(host, await topOf(one.repositoryId));
    if (one.own && pull) {
      const { remote, address } = branchIn([own, base], pull);
      Object.assign(one, { remote, from: address, branch: pull.branch });
    }
    if (![own, base].some(({ remote, address }) => remote === one.remote && isSame(address, one.from))) throw new ProblemError('invalid', `The remote ${one.remote} of your folder does not go to ${named(one.from)} any more, so Puffin pushes nothing.`, one.own ? 'Set it back, or turn agents off for this pull request.' : 'Set it back, or stop watching.');
  }

  // ---- In the list of all pull requests: the user turned agents on for a repository ----

  /** After each look at the list. */
  seen({ repositoryId, at, login }: Place, pulls: Facts[]) {
    for (const facts of pulls) {
      const { url, isMine } = facts;
      if (!isMine) continue;
      let one = this.all.get(url);
      if (one && !one.own && !one.hasEnded) {
        // A watch of its own takes care of it. What is new it reads at once, so that no merge goes ahead of that.
        if (!one.round && !one.card && one.short && Date.parse(one.short.updatedAt) !== facts.updatedAt) {
          this.unread.set(url, {});
          one.nextAt = 0;
        }
        continue;
      }
      if (!one?.own) {
        one = this.newOwn(facts, repositoryId, at, login!);
        if (!this.mayWork(one)) continue;
        this.all.set(url, one);
      } else if (one.repositoryId !== repositoryId) {
        // The same repository in another folder.
        if (one.round || this.mayWork(one)) continue;
        one.repositoryId = repositoryId;
      }
      const own = one.own!;
      Object.assign(one.source, { title: facts.title });
      if (!this.goesOn(one)) continue;
      if (own.homeId && (one.round || one.card) && !isHalf(one) && this.tools.host.chats.get(own.homeId)?.removedAt !== null) {
        this.putDown(one); // It begins again, in a new chat.
        own.facts = '';
      }
      const now = hashOf([facts.updatedAt, facts.head, facts.checks, facts.failedChecks]);
      if (own.facts === now) continue;
      own.facts = now;
      if (one.card) this.lookAgain(one, own, one.card);
      else if (!one.round) {
        this.unread.set(url, {});
        one.nextAt = 0;
      }
    }
    // Merged or closed, or further down than the list goes.
    for (const one of this.all.values()) if (one.own && one.repositoryId === repositoryId && !pulls.some(({ url }) => url === one.source.url)) {
      if (one.card) this.lookAgain(one, one.own, one.card);
      else if (!one.round) one.nextAt = 0;
    }
    this.later(0);
  }

  /** Nobody has to answer a card of what is merged or closed. Of the list of all, "seen" does it. */
  gone(_: Place, { url }: Facts) {
    const one = this.all.get(url);
    if (!one || one.own || one.hasEnded) return;
    if (one.card) return this.finish(one);
    if (!one.round) one.nextAt = 0;
    this.later(0);
  }

  /** The user chose something else, or let everything go on. */
  judge() {
    for (const one of this.all.values()) {
      if (!one.own || one.hasEnded) continue;
      if (!this.goesOn(one)) {
        if (one.round || one.card) this.putDown(one);
      } else if (!one.card) one.nextAt = 0;
      this.showWait(one);
    }
    this.later(0);
  }

  /** What was there before agents were turned on. */
  takeBefore({ url, isYes }: { url: string; isYes: boolean }) {
    const one = this.all.get(url);
    if (!one?.own || !Object.keys(one.own.before).length) throw new ProblemError('already-answered', 'Nothing from before waits here any more.');
    for (const [id, hash] of Object.entries(one.own.before)) {
      if (isYes) one.ticked[id] = hash;
      else one.seen[id] = isCheck(id) ? LEFT : hash;
    }
    Object.assign(one.own, { before: {}, beforeFrom: [] });
    one.nextAt = 0;
    this.save(one);
    this.later(0);
  }

  private newOwn = ({ url, repository, number, title }: Facts, repositoryId: string, at: Address, login: string): Kept => ({
    source: { kind: 'pull-request', url, repository, number, title }, chatId: '', repositoryId, at, number, remote: '', from: at, branch: '', account: login, signature: null, mostRounds: MOST_ROUNDS, roundsAtOnce: MOST_ROUNDS, rounds: 0, alsoFrom: [],
    seen: {}, ticked: {}, strangers: {}, others: [], again: {}, short: null, lookedAt: null, fullAt: 0, eventAt: 0, nextAt: 0, quiet: null, round: null, card: null, problem: null, troubles: 0, isEnding: false, hasEnded: false,
    own: { homeId: null, since: null, before: {}, facts: '', solved: [], left: [], asides: {}, saidInstead: false },
  });

  private does = (one: Kept): Own => {
    const does = this.chosen(one);
    // Where GitHub merges by itself, a commit can go in as soon as it is there. Somebody has to look at it before that.
    return does === 'by-itself' && one.mergesItself && one.round?.work ? 'prepare' : does;
  };
  private chosen(one: Kept): Own {
    if (!one.own) return one.asksFirst ? 'prepare' : 'by-itself';
    const settings = this.list().settingsOf(one.repositoryId);
    return settings.isOn ? this.list().ownOf(one.source.url, settings).does : 'nothing';
  }
  private mayWork = (one: Kept) => this.does(one) !== 'nothing';
  /** Also when the user turned it off: a round of which a part is there already is finished. */
  private goesOn = (one: Kept) => this.mayWork(one) || (one.round?.phase === 'sending' && !isUnsent(one.round));

  /** Nothing of it went out, and nothing will. What it was about counts as from before when the user turns it on again. */
  private putDown(one: Kept) {
    const { chats } = this.tools.host;
    const { round, card } = one;
    Object.assign(one, { round: null, card: null, problem: null, troubles: 0 });
    this.save(one);
    if (round && chats.item(round.itemId)) chats.changeItem(round.itemId, { state: 'stopped' });
    if (card && isOpen(chats.item(card.id))) chats.changeItem(card.id, { state: 'dropped' });
    if (round?.phase === 'agent' || round?.phase === 'check') chats.stop(one.chatId);
  }

  private stepOwn(one: Kept, own: OwnPull): Promise<boolean> | boolean {
    const { round, source: { url } } = one;
    if (!this.goesOn(one)) {
      if (round) this.putDown(one);
      this.wait(one);
      return false;
    }
    if (!round) return this.lookOwn(one, own);
    this.show(one);
    if (round.phase !== 'sending') {
      if (round.phase === 'begin' && this.tools.out.isPaused()) throw new IsPaused();
      if (!this.atWork.take(url)) {
        one.nextAt = Date.now() + this.paces.short;
        return false;
      }
      if (round.phase === 'begin') {
        this.closedChat(one, own);
        const { agentId, modelId } = this.tools.host.chats.get(one.chatId)!;
        checkPart(this.tools.host, this.list().forAll(), agentId, modelId);
      }
    }
    return this.stepIn(one, round);
  }

  private nextTurn() {
    if (this.stopping.signal.aborted) return;
    for (const one of this.all.values()) if (one.own && one.round?.phase === 'begin' && !one.problem) one.nextAt = 0;
    this.later(0);
  }

  /** The agent that reads what others wrote works in a chat of its own, which can reach nothing. */
  private closedChat(one: Kept, own: OwnPull) {
    const { host } = this.tools;
    const { chats, agents } = host;
    const asked = this.chosenFor(one);
    const home = chats.get(this.talkOf(one))!;
    const can = (id: string) => !NOT_WITH.some(({ agentId }) => agentId === id);
    const wanted = asked ?? (can(home.agentId) ? { agentId: home.agentId, modelId: home.modelId, effortId: home.effortId } : null);
    const last = chats.get(one.chatId);
    const isThere = last?.removedAt === null;
    if (isThere && (!wanted || (last.agentId === wanted.agentId && last.modelId === wanted.modelId && (wanted.effortId === null || last.effortId === wanted.effortId)))) return;
    const claude = agents.get('claude');
    const instead = claude && !claude.problem && claude.models.length ? { agentId: claude.id, modelId: claude.defaultModelId ?? claude.models[0]!.id, effortId: null } : agents.usual(can);
    const chosen = wanted ?? instead;
    if (!chosen) throw noAgent();
    one.chatId = chats.open(
      { projectId: home.projectId, ...chosen, repositories: [{ repositoryId: one.repositoryId, access: 'change' }], text: `Work on pull request ${one.number}`, source: one.source },
      { alone: { withLeftOut: false }, forPull: { url: one.source.url, does: 'round', chatId: home.id } },
    );
    if (asked || isThere) this.tellAgent(home.id, `${nameIn(host, chosen)} works on this pull request from now on.`);
    else if (!wanted && !own.saidInstead) {
      own.saidInstead = true;
      this.tellAgent(home.id, INSTEAD.replace('Claude Code', agents.get(chosen.agentId)?.name ?? chosen.agentId));
    }
    this.save(one);
  }

  private chosenFor = (one: Kept) => this.list().ownOf(one.source.url, this.list().settingsOf(one.repositoryId)).agent ?? null;
  private tellAgent = (chatId: string, title: string) => this.tools.host.chats.addItem(chatId, { kind: 'step', action: 'other', title, detail: null, note: null, helper: null, output: null, state: 'done' });

  private async checksNow(one: Kept, pull: Pull): Promise<Checks | null> {
    const known = [one.seen, one.ticked, one.own!.before, one.own!.asides].some((some) => Object.keys(some).some(isCheck));
    if (!known && this.list().find(one.source.url)?.facts.checks !== 'failed') return null;
    return askChecks(this.tools.github, one.at, one.number, pull.base);
  }

  private async lookOwn(one: Kept, own: OwnPull): Promise<boolean> {
    this.wait(one); // First, because the list can see something newer while this waits for GitHub.
    const pull = await this.full(one);
    if (pull.state !== 'OPEN') {
      this.finish(one);
      return false;
    }
    const checks = await this.checksNow(one, pull);
    // A chat that Puffin makes for it begins there. When no remote goes there, the round says so.
    if (!own.homeId) await this.checkPlace(one, pull).catch(() => {});
    const now = Date.now();
    Object.assign(one, { lookedAt: now, fullAt: now, problem: null, troubles: 0 });
    this.sortBefore(one, own, pull, checks);
    const others = marksIn(pull, this.installation).filter((mark) => !one.others.includes(mark));
    if (others.length) {
      one.others.push(...others);
      return this.ask(one, 'clash', 'Another Puffin answers in this pull request too, so the two would work on the same comments.');
    }
    const { units, strangers } = await this.newIn(one, pull);
    if (one.hasEnded || !this.mayWork(one)) return false;
    for (const [name, said] of strangers) this.tellStranger(one, name, said);
    units.push(...this.failedIn(one, own, checks, units.length));
    if (!units.length) {
      this.save(one);
      return false;
    }
    own.left = own.left.filter((id) => !units.some(({ talkId }) => talkId === id));
    one.round = newRound(units);
    if (one.rounds < one.mostRounds) return true;
    const last = units.flatMap(({ before }) => before.findLast(({ isMine }) => isMine)?.text.replace(/\s*<!--.*?-->/g, '').trim() ?? []);
    return this.ask(one, 'left', `After ${one.rounds} rounds ${units.length === 1 ? 'one point is' : `${units.length} points are`} left.`, last.join('\n\n') || null);
  }

  /** What was there when the user turned this on waits for a yes. What is over goes. */
  private sortBefore(one: Kept, own: OwnPull, pull: Pull, checks: Checks | null) {
    const since = this.list().since(one.repositoryId, one.source.url);
    if (own.since !== since) {
      Object.assign(own, { since, before: {} });
      for (const talk of pull.talks) {
        if (isSolved(one, talk)) continue;
        // Puffin or the user answered it.
        const last = talk.said.findLastIndex(({ isMine }) => isMine);
        for (const [index, { id, hash, isMine, at }] of talk.said.entries()) {
          if (isMine || at >= since || one.seen[id] === hash) continue;
          (index < last ? one.seen : own.before)[id] = hash;
        }
      }
      for (const { id, at } of checks?.failed ?? []) if (at < since && one.seen[id] === undefined) own.before[id] = LEFT;
    }
    const open = pull.talks.filter((talk) => !isSolved(one, talk));
    const isThere = (id: string) => (isCheck(id) ? (checks?.failed.some((it) => it.id === id) ?? false) : open.some(({ said }) => said.some((it) => it.id === id)));
    own.before = Object.fromEntries(Object.entries(own.before).filter(([id]) => isThere(id)));
    const isApproved = this.list().find(one.source.url)?.facts.review === 'approved';
    own.beforeFrom = [];
    for (const { kind, isAsking, path, said } of open) {
      const waits = said.filter(({ id }) => own.before[id] !== undefined);
      if (!waits.length) continue;
      // What asks for nothing is no question, and nothing for the agent.
      if (isAsking && !(isApproved && kind === 'review')) {
        const { author, text, url } = waits.at(-1)!;
        own.beforeFrom.push({ author, text: firstWords(text), url, path, isRequest: kind === 'review' });
      } else for (const { id } of waits) {
        one.seen[id] = own.before[id]!;
        delete own.before[id];
      }
    }
    own.beforeFrom.reverse();
    own.solved = own.solved.filter((id) => pull.talks.some((talk) => talk.id === id && talk.isResolved));
    own.left = own.left.filter((id) => (isCheck(id) ? isThere(id) : open.some((talk) => talk.id === id && !talk.said.at(-1)!.isMine)));
  }

  /** The failed checks that are for the agent. One that fails without the change too goes to the user, once. */
  private failedIn(one: Kept, own: OwnPull, checks: Checks | null, count: number): Unit[] {
    if (!checks) return [];
    const { chats } = this.tools.host;
    for (const id of checks.passed.map((name) => `check:${name}`)) {
      for (const some of [one.seen, one.ticked, own.before]) delete some[id];
      if (isOpen(chats.item(own.asides[id] ?? ''))) chats.changeItem(own.asides[id]!, { state: 'dropped' });
      delete own.asides[id];
    }
    const units: Unit[] = [];
    for (const check of checks.failed) {
      const { id, isOlder } = check;
      const known = one.seen[id];
      if (own.before[id] || known === LEFT || known === checks.head || (known === LEFT_OLDER && isOlder)) continue;
      if (isOlder && !one.ticked[id]) {
        this.tellOlder(one, own, check);
        continue;
      }
      units.push({ number: count + units.length + 1, kind: 'check', talkId: id, path: null, line: null, replyTo: null, before: [], parts: [{ id, hash: checks.head, author: '', text: '', url: check.url ?? '' }], reviewers: [], check });
    }
    return units;
  }

  private tellOlder(one: Kept, own: OwnPull, check: Failed) {
    if (own.asides[check.id]) return;
    const { chats } = this.tools.host;
    const id = randomUUID();
    const chatId = this.talkOf(one);
    own.asides[check.id] = id;
    this.save(one);
    chats.addItem(chatId, { kind: 'watch', source: one.source, why: 'check', text: 'This check fails without your change too, so the agent leaves it alone.', note: null, comments: [], checks: [asShown(check)], state: 'open' }, id);
  }

  /** Each person is asked about once in a repository, also when they write in several pull requests. */
  private isFirst({ repositoryId, source: { url } }: Kept, name: string): boolean {
    const { store } = this.tools.host;
    const asked = (store.get(`pulls-asked:${repositoryId}`) ?? {}) as Record<string, string>;
    const at = asked[name.toLowerCase()];
    if (!at) store.write({ [`pulls-asked:${repositoryId}`]: { ...asked, [name.toLowerCase()]: url } });
    return !at || at === url;
  }

  /** They can be asked about again, because the card went away without an answer. */
  private forgetAsked({ repositoryId, strangers }: Kept) {
    const { store, chats } = this.tools.host;
    const asked = { ...(store.get(`pulls-asked:${repositoryId}`) as Record<string, string> | undefined) };
    for (const [name, id] of Object.entries(strangers)) if (isOpen(chats.item(id))) delete asked[name];
    store.write({ [`pulls-asked:${repositoryId}`]: asked });
  }

  /** Whether its comments are there as the agent read them, and nobody took care of them meanwhile. */
  private async isAsItWas(one: Kept, unit: Unit, pull?: Pull): Promise<boolean> {
    if (unit.kind === 'check') return true;
    const talk = (pull ?? (await this.full(one))).talks.find(({ id }) => id === unit.talkId);
    if (!talk || isOver(one, talk) || !unit.parts.every(({ id, hash }) => talk.said.some((it) => it.id === id && it.hash === hash))) return false;
    const last = talk.said.findIndex(({ id }) => id === unit.parts.at(-1)!.id);
    return !talk.said.slice(last + 1).some(({ isMine, raw }) => isMine && !MARK.test(raw));
  }

  /**
   * Nothing of the round is out yet, so what came in meanwhile belongs to it, and what is over leaves it. True when
   * that changed what comes next. After a yes of the user only what they saw counts, so new things wait.
   */
  private async joins(one: Kept, round: Round, card: Kept['card'] = null): Promise<boolean> {
    const pull = await this.full(one);
    const { chats } = this.tools.host;
    if (one.round === round && canStillGo(round, pull.state)) return false;
    if (pull.state !== 'OPEN') {
      this.finish(one);
      return true;
    }
    const checks = await this.checksNow(one, pull);
    const { units: fresh, strangers } = await this.newIn(one, pull);
    if (one.round !== round || one.card !== card) return true;
    for (const [name, said] of strangers) this.tellStranger(one, name, said);
    if (checks?.head === round.head) fresh.push(...this.failedIn(one, one.own!, checks, 0));
    const isSame = (a: Unit, b: Unit) => a.parts.length === b.parts.length && a.parts.every(({ id, hash }, index) => b.parts[index]!.id === id && b.parts[index]!.hash === hash);
    const isLate = round.isYes || (round.joins ?? 0) >= MOST_JOINS;
    const joined: Unit[] = [];
    const kept: Unit[] = [];
    for (const unit of round.units) {
      const now = fresh.find(({ talkId }) => talkId === unit.talkId);
      if (unit.kind === 'check' || (now && isSame(now, unit)) || (await this.isAsItWas(one, unit, pull) && (!now || isLate))) kept.push(unit);
      else if (now) joined.push({ ...now, number: unit.number });
    }
    let number = Math.max(0, ...round.units.map((unit) => unit.number));
    if (!isLate) for (const unit of fresh) if (!round.units.some(({ talkId }) => talkId === unit.talkId)) joined.push({ ...unit, number: ++number });
    if (kept.length === round.units.length && !joined.length) return false;
    if (card) {
      one.card = null;
      chats.changeItem(card.id, { state: 'dropped' });
    }
    round.units = [...kept, ...joined].sort((a, b) => a.number - b.number);
    round.answers = round.answers.filter((answer) => kept.some((unit) => unit.number === answer.number));
    if (!round.units.length) {
      one.round = null;
      this.save(one);
      if (chats.item(round.itemId)) chats.changeItem(round.itemId, { state: 'done' });
      return true;
    }
    if (!joined.length) {
      if (card) round.phase = 'check';
      this.save(one);
      this.show(one);
      return card !== null;
    }
    Object.assign(round, { joins: (round.joins ?? 0) + 1, work: null, tests: null, isReminded: false, isFixing: false, hasToFix: false, isYes: false, phase: 'begin' });
    // When nobody is signed in it begins from the start, as soon as somebody is.
    if (!(await this.canWork(one)) || one.round !== round) return true;
    const instructions = `More came in before your work was sent, or was written otherwise. It is below, with its numbers. Treat it as what came in before, on top of the work that you did, and give an answer for each of these numbers with propose_answers. Your answers to the others stay.`;
    return this.letWork(one, round, { text: joined.map(describe).join('\n\n---\n\n'), instructions });
  }

  /** Something changed on GitHub while a card waits. */
  private lookAgain(one: Kept, own: OwnPull, card: NonNullable<Kept['card']>) {
    const { url } = one.source;
    if (this.busy.has(url)) {
      own.facts = '';
      return;
    }
    this.busy.add(url);
    this.tools.goOn((async () => {
      try {
        if (card.why === 'ready') await this.joins(one, one.round!, card);
        else {
          const pull = await this.full(one);
          if (one.card !== card || one.hasEnded) return;
          if (pull.state !== 'OPEN') return this.finish(one);
          const still = await Promise.all(card.units.map((unit) => this.isAsItWas(one, unit, pull)));
          if (!card.units.length || still.includes(true) || one.card !== card) return;
          this.leave(one, card.units, false);
          Object.assign(one, { card: null, nextAt: 0 });
          this.save(one);
          this.tools.host.chats.changeItem(card.id, { state: 'dropped' });
        }
      } catch (error) {
        own.facts = ''; // The next look at the list comes back to it.
        if (!(error instanceof ProblemError) && !this.stopping.signal.aborted) this.tools.host.fault('looking again at a pull request', error);
      } finally {
        this.busy.delete(url);
        if (!one.card) {
          one.nextAt = 0;
          this.later(0);
        }
      }
    })());
  }

  /** These are for the user, or for nobody. The round goes on with the others. */
  private leave(one: Kept, units: Unit[], isForUser = true) {
    const { round, own } = one;
    if (isForUser) this.decided(one, units);
    for (const { talkId, parts, kind, check } of units) {
      for (const { id, hash } of parts) one.seen[id] = kind === 'check' ? (check!.isOlder ? LEFT_OLDER : LEFT) : hash;
      if (isForUser && own) own.left = [...new Set([...own.left, talkId])];
    }
    if (!round) return;
    const isOne = ({ number }: { number: number }) => units.some((unit) => unit.number === number);
    if (!isUnsent(round)) {
      for (const unit of units) if (round.sent[unit.number]?.state !== 'done') round.sent[unit.number] = { state: 'gone', url: null, isResolved: false };
      return;
    }
    round.units = round.units.filter((unit) => !isOne(unit));
    round.answers = round.answers.filter((answer) => !isOne(answer));
    if (round.units.length) return;
    one.round = null;
    const { chats } = this.tools.host;
    if (chats.item(round.itemId)) chats.changeItem(round.itemId, { state: 'stopped' });
  }

  /** The answer to a card. */
  private takeOwn(one: Kept, own: OwnPull, item: WatchItem, answer: Answer) {
    const { goOn, text, also, how } = answer;
    const { chats } = this.tools.host;
    const { card, round } = one;
    const aside = Object.entries(own.asides).find(([, id]) => id === item.id)?.[0];
    if (item.why === 'stranger') {
      if (goOn) this.list().letCount(one.repositoryId, also);
      for (const it of this.all.values()) if (it.own && it.repositoryId === one.repositoryId && !it.card) it.nextAt = 0;
    } else if (aside) {
      delete own.asides[aside];
      if (goOn) one.ticked[aside] = 'yes';
      else {
        one.seen[aside] = LEFT_OLDER;
        own.left.push(aside);
      }
      if (!one.card) one.nextAt = 0;
    } else {
      if (!card || card.id !== item.id) throw new ProblemError('already-answered', 'This was already answered.');
      if (card.why === 'ready') this.takeReady(one, item, answer);
      else if (!goOn || how === 'myself') this.leave(one, card.units);
      else if (card.why === 'left' && round) {
        const decided = how === 'keep' ? 'The user decided that it stays as it is. Change nothing for it, and say in your answer, kindly, why.' : 'The user decided: do what is asked, also when you do not agree.';
        round.note = [decided, text && `The user says about it: ${text}`].filter(Boolean).join(' ');
      } else {
        const sends = this.toSend(one, item, answer);
        this.resume(one, item.why, text);
        if (sends) this.named(one, own, sends);
        if (one.round?.phase === 'sending') one.round.isYes = true; // They saw what it is about.
      }
      Object.assign(one, { card: null, problem: null, troubles: 0, nextAt: 0, rounds: 0 });
    }
    this.save(one);
    chats.changeItem(item.id, { state: 'done' });
    this.show(one);
    this.later(0);
  }

  /** For the agent of the user's chat: what was done, and none of the words. */
  private tellHome(one: Kept, own: OwnPull, round: Round) {
    if (!own.homeId || this.tools.host.chats.get(own.homeId)?.removedAt !== null) return;
    this.tools.host.chats.tellOfRound(own.homeId, {
      url: one.source.url, commit: round.push === 'done' ? round.work!.commit : null, checks: round.units.flatMap(({ check }) => check?.url ?? []),
      comments: round.units.filter(({ kind }) => kind !== 'check').map(({ number, parts }) => {
        const sent = round.sent[number];
        return { url: parts.at(-1)!.url, did: sent?.state !== 'done' ? 'left' : round.answers.find((it) => it.number === number)?.kind === 'done' ? 'changed' : 'answered', isSolved: sent?.isResolved ?? false };
      }),
    });
  }

  // ---- For the agent ----

  toolsFor(chatId: string): AgentTool[] {
    const one = [...this.all.values()].find((it) => it.chatId === chatId && !it.hasEnded);
    const id = one?.round?.phase === 'agent' ? one.round.id : null;
    if (!one || !id) return [];
    return [{
      name: 'propose_answers',
      description: 'Gives your answer to the comments and failed checks of this round. Puffin checks them and sends them after your turn, together with your work; you send nothing. Call it when your work is finished, with one answer for each number. A later call for the same number takes the place of the one before. An answer about a check goes to nobody: it says what was wrong.',
      input: {
        answers: z.array(z.object({
          comment: z.number().int().positive().describe('The number of the comment or check.'),
          kind: z.enum(['done', 'answer', 'disagree', 'unclear', 'too-much']).describe('done: you changed what it asks. answer: it is a question, or needs no change. disagree: you think it is wrong, so you changed nothing for it. unclear: you cannot tell what is meant. too-much: it asks for much more than this pull request is about, or for something else than work on this code. With the last three the user decides, and nothing is sent.'),
          text: z.string().trim().min(1).max(LONGEST_ANSWER).describe('For whoever wrote it: what you did or found, in one to three plain sentences. No links, HTML, pictures or names with an @. Do not say who or what wrote it: Puffin adds that.'),
        })).min(1).max(100),
      },
      call: ({ answers }: { answers: { comment: number; kind: Kind; text: string }[] }) => {
        const { round } = one;
        if (round?.id !== id || round.phase !== 'agent' || one.hasEnded) return Promise.reject(new ProblemError('too-late', 'These comments are not waiting for an answer any more.'));
        for (const { comment, text } of answers) {
          if (!round.units.some(({ number }) => number === comment)) return Promise.reject(new ProblemError('invalid', `There is no comment ${comment} in this round. Nothing was kept.`, `The numbers are ${round.units.map(({ number }) => number).join(', ')}.`));
          const wrong = notPlain(text);
          if (wrong) return Promise.reject(new ProblemError('invalid', `The answer to comment ${comment} has ${wrong}. Nothing was kept.`, 'Say it in plain words.'));
        }
        const given = answers.map(({ comment: number, kind, text }) => ({ number, kind, text: visible(text) }));
        round.answers = [...round.answers.filter(({ number }) => !given.some((it) => it.number === number)), ...given].sort((a, b) => a.number - b.number);
        this.save(one);
        const left = round.units.filter(({ number }) => !round.answers.some((it) => it.number === number));
        return Promise.resolve(left.length ? `Kept. Still without an answer: ${left.map(({ number }) => number).join(', ')}.` : 'Kept. Every comment has an answer now, so you can end your turn.');
      },
    }];
  }
}

/** After a yes, answers can go to one that is merged since. A commit cannot come in any more, and its answers would say that it did. */
const canStillGo = (round: Round, state: Pull['state']) => state === 'MERGED' && round.isYes === true && !round.work;

/** Such as "Claude Code, Haiku". */
function nameIn(host: Tools['host'], { agentId, modelId }: Pick<Chosen, 'agentId' | 'modelId'>): string {
  const agent = host.agents.get(agentId);
  return [agent?.name ?? agentId, agent?.models.find(({ id }) => id === modelId)?.name].filter(Boolean).join(', ');
}
