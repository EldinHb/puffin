import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import { NotDone, Ticket } from './github.ts';

// The one place through which something goes out to a pull request. Each errand is written down before it
// goes and after it came, so that a crash or a lost answer never sends it twice: what may be there is
// looked for first. See docs/tools.md, section 7.

const KEY = 'out:';
const PAUSED = 'pulls-paused';
/** How often one errand goes by itself, each time after a look whether it is there. */
const MOST_SENDS = 2;
/** A window can ask for the same one this long. */
const KEEP = 30 * 24 * 60 * 60_000;

export type What = 'push' | 'open' | 'link' | 'reply' | 'answer' | 'solve' | 'reopen' | 'ask-review' | 'review';

export interface Errand<T> {
  /** The same one has the same id, also after a restart. Without it, doing it twice changes nothing. */
  id?: string;
  what: What;
  /** The pull request, when there is one. */
  url: string | null;
  /** The user asked for exactly this, so it also goes while pull requests are paused. */
  isByHand: boolean;
  /** What the user wrote in it. A later try with other words never counts as sent because of the first. */
  words?: string;
  /** Looks whether it is there. Null when it is not. Throws `otherwise` when it is there with other words. */
  find: () => Promise<T | null>;
  /** Sends it, once. */
  go: (ticket: Ticket) => Promise<T>;
  /** Asked at the last moment. When it says no, nothing goes. */
  may?: () => boolean;
  /** An earlier version began it, and nobody knows whether it came. */
  mayBeThere?: boolean;
}

interface Entry {
  what: What;
  url: string | null;
  isByHand: boolean;
  state: 'sending' | 'done';
  tries: number;
  at: number;
  /** The hash of the words of the last try. */
  words?: string;
  result?: unknown;
}

/** Agents do nothing in pull requests until the user says Go on, or not in this one any more. */
export class IsPaused extends Error {}
/** Enough chats of this agent go on after a limit. */
export class NoRoom extends Error {}
/** It went out twice, and GitHub neither said that it took it nor shows it. */
export class Unsure extends Error {}

export class Outward {
  /** Something was sent. */
  onSent: (one: { what: What; url: string | null; isByHand: boolean }) => void = () => {};
  private readonly host: Host;
  private readonly pause: number;
  /** By id. */
  private readonly going = new Map<string, Promise<unknown>>();

  constructor(host: Host, pause: number) {
    this.host = host;
    this.pause = pause;
    const old = host.store.list(KEY).filter(({ value }) => Date.now() - (value as Entry).at > KEEP);
    if (old.length) host.store.write(Object.fromEntries(old.map(({ key }) => [key, undefined])));
  }

  isPaused = () => this.host.store.get(PAUSED) === true;
  /** Counts from this moment: only what is on its way is finished. */
  setPaused = (isPaused: boolean) => this.host.store.write({ [PAUSED]: isPaused });

  /** It was tried before, with other words. */
  hadOthers(id: string, words: string | undefined): boolean {
    const known = this.get(id)?.words;
    return known !== undefined && words !== undefined && known !== hashOf(words);
  }

  /** The user wants it to be tried again. */
  again(id: string) {
    const known = this.get(id);
    if (known?.state === 'sending') this.put(id, { ...known, tries: 0 });
  }

  /** The same one at the same time goes one after the other, so that the second finds what the first did. */
  async send<T>(errand: Errand<T>): Promise<T> {
    const { id } = errand;
    if (id === undefined) return this.sendNow(errand);
    const now = (this.going.get(id) ?? Promise.resolve()).then(() => this.sendNow(errand), () => this.sendNow(errand));
    this.going.set(id, now);
    try {
      return await now;
    } finally {
      if (this.going.get(id) === now) this.going.delete(id);
    }
  }

  private async sendNow<T>(errand: Errand<T>): Promise<T> {
    const { id = randomUUID(), what, url, isByHand, find, go, may = () => true, mayBeThere = false } = errand;
    const known = this.get(id);
    if (known?.state === 'done') {
      if (this.hadOthers(id, errand.words)) throw otherwise(what);
      return known.result as T;
    }
    const entry = (state: Entry['state'], tries: number, result?: T): Entry => ({ what, url, isByHand, state, tries, at: Date.now(), ...(errand.words !== undefined && { words: hashOf(errand.words) }), ...(result !== undefined && { result }) });
    const done = (result: T, tries: number) => {
      this.put(id, errand.id === undefined ? undefined : entry('done', tries, result));
      this.onSent({ what, url, isByHand });
      return result;
    };
    const tries = known?.tries ?? 0;
    if (known || mayBeThere) {
      const there = await this.findTwice(find);
      if (there !== null) return done(there, tries);
      if (!isByHand && tries >= MOST_SENDS) throw new Unsure();
    }
    // Nothing waits between this look and the note, so a pause that came first always holds.
    if ((!isByHand && this.isPaused()) || !may()) throw new IsPaused();
    this.put(id, entry('sending', tries + 1));
    let result: T;
    try {
      result = await go(Ticket.forOutward());
    } catch (error) {
      if (error instanceof NotDone && error.isCertain) {
        // Not this time. An earlier one was looked for, and is not there.
        this.put(id, undefined);
        throw error;
      }
      const there = await this.findTwice(find).catch((wrong: unknown) => {
        if (wrong instanceof ProblemError && wrong.problem.code === 'sent-otherwise') throw wrong;
        return null;
      });
      if (there === null) {
        if (errand.id === undefined) this.put(id, undefined);
        throw error;
      }
      result = there;
    }
    return done(result, tries + 1);
  }

  /** GitHub can need a moment to show what it took. */
  private async findTwice<T>(find: () => Promise<T | null>): Promise<T | null> {
    const first = await find();
    if (first !== null) return first;
    await sleep(this.pause);
    return find();
  }

  private get = (id: string) => this.host.store.get(KEY + id) as Entry | undefined;
  private put = (id: string, entry: Entry | undefined) => this.host.store.write({ [KEY + id]: entry });
}

/** For the user, when GitHub did not say whether it took what they sent. */
export const notSure = (what: string) => new ProblemError('github-unavailable', `GitHub did not say whether it took ${what}.`, 'Try again. Puffin first looks whether it is there, so it does not come twice.');

/** The first words are there. Those of now did not go, and are not lost. */
export const otherwise = (what: What) => (what === 'open'
  ? new ProblemError('sent-otherwise', 'It was open already, with the words of your first try. What you changed after it was not sent.', 'Change it on GitHub.')
  : new ProblemError('sent-otherwise', `Your ${what} is on GitHub already, with the words of your first try. What you changed after it was not sent.`, what === 'reply' ? 'Send it as a new reply, or change the first one on GitHub.' : 'Change it on GitHub.'));
/** Whether GitHub shows what was sent. It can write the ends of lines otherwise. */
export const isAsSent = (there: string, sent: string) => there.replace(/\s+/g, ' ').trim() === sent.replace(/\s+/g, ' ').trim();
const hashOf = (words: string) => createHash('sha256').update(words).digest('hex').slice(0, 24);
