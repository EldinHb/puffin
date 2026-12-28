import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DidOne, Host } from '../../plugin-api/index.ts';
import { ProblemError, type Done, type Source } from '../../protocol/index.ts';
import { named, NotDone, Ticket, type Address } from './github.ts';

// The one place through which something goes out to a pull request. Each errand is written down before it
// goes and after it came, so that a crash or a lost answer never sends it twice: what may be there is
// looked for first. See docs/tools.md, section 7.
//
// What went out is in the record of what was done, once for each thing. That record is made before it goes and
// waits in the store as a note. It is written when the thing is there, in the same step in which the note goes
// away, so a crash in between neither loses it nor writes it twice.

const KEY = 'out:';
const NOTE = 'note:';
const PAUSED = 'pulls-paused';
/** How often one errand goes by itself, each time after a look whether it is there. */
const MOST_SENDS = 2;
/** A window can ask for the same one this long. */
const KEEP = 30 * 24 * 60 * 60_000;

/** After this long without an answer the record says that nobody knows. */
const TELL_AFTER = 10 * 60_000;
const NOT_KNOWN = 'Puffin does not know whether it arrived, because GitHub did not say so.';
const NOT_THERE = 'It did not arrive: Puffin looked, and GitHub does not show it.';

export type What = Exclude<Done['what'], 'command' | 'send' | 'run' | 'read'>;
/** For the record. No words of others: see `sourceOf`. */
export type About = Omit<DidOne, 'id' | 'what' | 'by'>;

/** The same one has the same id, also after a restart. Of a thing, doing it twice changes nothing, and it can be done again later. */
type Named = { id: string; thing?: undefined } | { id?: undefined; thing: string };

export type Errand<T> = Named & {
  what: What;
  /** The pull request, when there is one. */
  url: string | null;
  /** After a yes to exactly this, or by the user themselves, it also goes while pull requests are paused. */
  by: Done['by'];
  about: About;
  /** What is only known when it is there. */
  shown?: (result: T) => Partial<About>;
  /** What the user wrote in it. A later try with other words never counts as sent because of the first. */
  words?: string;
  /** Looks whether it is there. Null when it is not. Throws `Otherwise` when it is there with other words. */
  find: () => Promise<T | null>;
  /** Sends it, once. */
  go: (ticket: Ticket) => Promise<T>;
  /** Asked at the last moment. When it says no, nothing goes. */
  may?: () => boolean;
  /** An earlier version began it, and nobody knows whether it came. */
  mayBeThere?: boolean;
};

interface Note {
  one: DidOne;
  /** When it was sent last. */
  at: number;
  /** It is in the record already, with `NOT_KNOWN`. */
  isTold?: true;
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
  /** The first try is in the record, and a later one with other words did not go. */
  isNoted?: true;
  result?: unknown;
}

/** Agents do nothing in pull requests until the user says Go on, or not in this one any more. */
export class IsPaused extends Error {}
/** Enough chats of this agent go on after a limit. */
export class NoRoom extends Error {}
/** It went out twice, and GitHub neither said that it took it nor shows it. */
export class Unsure extends Error {}

/** The words of the first try are there, as `there`. Those of now did not go, and are not lost. */
export class Otherwise extends ProblemError {
  readonly there: unknown;
  constructor(what: What, there: unknown) {
    const [thing, fix] = what === 'open' ? ['It was open already', 'Change it on GitHub.'] : [`Your ${what === 'approve' ? 'review' : what} is on GitHub already`, what === 'reply' ? 'Send it as a new reply, or change the first one on GitHub.' : 'Change it on GitHub.'];
    super('sent-otherwise', `${thing}, with the words of your first try. What you changed after it was not sent.`, fix);
    this.there = there;
  }
}

export class Outward {
  private readonly host: Host;
  private readonly pause: number;
  private readonly timer: NodeJS.Timeout;
  /** By id, or by thing. */
  private readonly going = new Map<string, Promise<unknown>>();

  constructor(host: Host, pause: number, tellAfter = TELL_AFTER) {
    this.host = host;
    this.pause = pause;
    const old = [KEY, NOTE].flatMap((start) => host.store.list(start)).filter(({ value }) => Date.now() - (value as Entry | Note).at > KEEP);
    if (old.length) host.store.write(Object.fromEntries(old.map(({ key }) => [key, undefined])));
    this.timer = setInterval(() => {
      try {
        this.tell(tellAfter);
      } catch (error) {
        host.fault('writing down what went out', error); // Such as a full disk. The next time does it.
      }
    }, tellAfter / 10).unref();
  }

  stop = () => clearInterval(this.timer);

  isPaused = () => this.host.store.get(PAUSED) === true;
  /** Counts from this moment: only what is on its way is finished. */
  setPaused = (isPaused: boolean) => this.host.store.write({ [PAUSED]: isPaused });

  /** What was sent of this, or began to be. It is there from before it goes, so a crash or a lost answer never makes it less. */
  sent(what: What, of: (url: string) => boolean): { id: string; url: string; at: number; isByHand: boolean; isDone: boolean }[] {
    return this.host.store.list(KEY).flatMap(({ key, value }) => {
      const { what: is, url, at, isByHand, state } = value as Entry;
      return is === what && url !== null && of(url) ? [{ id: key.slice(KEY.length), url, at, isByHand, isDone: state === 'done' }] : [];
    });
  }

  /** GitHub shows that this one came, such as after the engine ended in the middle of it. */
  arrived(id: string, result: unknown, more: Partial<About> = {}) {
    const known = this.get(id);
    this.settle(id, this.noteOf(id), more, known?.state === 'sending' ? { [KEY + id]: { ...known, state: 'done', result } satisfies Entry } : {});
  }

  /** GitHub shows that this one did not come and will not, such as after somebody else merged it. `why` is for the record, where it is already as not known. */
  missed(id: string, why: string) {
    if (this.going.has(id)) return; // That one finds it itself.
    const note = this.noteOf(id);
    const none = { [KEY + id]: undefined, [NOTE + id]: undefined };
    if (note?.isTold) this.host.did({ ...note.one, facts: [...(note.one.facts ?? []), why], corrects: true }, none);
    else this.host.store.write(none);
  }

  /** It was tried before, with other words. */
  hadOthers(id: string, words: string | undefined): boolean {
    const known = this.get(id)?.words;
    return known !== undefined && words !== undefined && known !== hashOf(words);
  }

  /** Puffin began to send this one before, so what is there can be its own. */
  hasTried = (id: string) => this.get(id) !== undefined;

  /** The user wants it to be tried again. */
  again(id: string) {
    const known = this.get(id);
    if (known?.state === 'sending') this.put(id, { ...known, tries: 0 });
  }

  /** The same one at the same time goes one after the other, so that the second finds what the first did. */
  async send<T>(errand: Errand<T>): Promise<T> {
    const id = errand.id ?? errand.thing;
    const before = this.going.get(id);
    const now = before ? before.catch(() => {}).then(() => this.sendNow({ ...errand, mayBeThere: true })) : this.sendNow(errand);
    this.going.set(id, now);
    try {
      return await now;
    } finally {
      if (this.going.get(id) === now) this.going.delete(id);
    }
  }

  /** Somebody who was about to send this again sees that it is there. When Puffin sent it before a break, that goes in the record now. */
  isThere = (thing: string, more: Partial<About> = {}) => this.settle(thing, this.noteOf(thing), more);

  /** In one step: `changes`, the record, and that there is nothing left to write down. */
  private settle(thing: string, note: Note | undefined, more: Partial<About>, changes: Record<string, unknown> = {}) {
    const all = { ...changes, [NOTE + thing]: undefined };
    // One that was told is in the record as not known, and now it is.
    if (note) this.host.did({ ...note.one, ...more, ...(note.isTold && { corrects: true }) }, all);
    else if (Object.keys(changes).length) this.host.store.write(all);
  }

  /** What nobody asked about again, such as after the user turned agents off. Others may see it, so it is in the record. */
  private tell(after: number) {
    for (const { key, value } of this.host.store.list(NOTE)) {
      const note = value as Note;
      if (note.isTold || Date.now() - note.at < after || this.going.has(key.slice(NOTE.length))) continue;
      this.host.did({ ...note.one, facts: [...(note.one.facts ?? []), NOT_KNOWN] }, { [key]: { ...note, isTold: true } satisfies Note });
    }
  }

  private async sendNow<T>(errand: Errand<T>): Promise<T> {
    const { id = randomUUID(), what, url, by, about, shown, find, go, may = () => true, mayBeThere = false } = errand;
    const thing = errand.id ?? errand.thing;
    const isByHand = by !== 'itself';
    const newNote = (recordId: string = randomUUID()): Note => ({ one: { ...about, id: recordId, what, by }, at: Date.now() });
    const known = this.get(id);
    if (known?.state === 'done') {
      if (this.hadOthers(id, errand.words)) throw new Otherwise(what, known.result);
      return known.result as T;
    }
    const entry = (state: Entry['state'], tries: number, result?: T): Entry => ({ what, url, isByHand, state, tries, at: Date.now(), ...(errand.words !== undefined && { words: hashOf(errand.words) }), ...(result !== undefined && { result }) });
    const done = (result: T, tries: number, note: Note | undefined) => {
      this.settle(thing, note, shown?.(result) ?? {}, { [KEY + id]: errand.id === undefined ? undefined : entry('done', tries, result) });
      return result;
    };
    const before = this.noteOf(thing);
    const tries = known?.tries ?? 0;
    /** What is there is in the record, once, and not what did not go. */
    const isOtherwise = (wrong: unknown, note: Note | undefined): never => {
      if (!(wrong instanceof Otherwise)) throw wrong;
      const now = this.get(id);
      const made = note ?? (now?.isNoted ? undefined : { ...newNote(), one: { ...newNote().one, what: what === 'approve' ? ('review' as const) : what, facts: [] } });
      this.settle(thing, made, shown?.(wrong.there as T) ?? {}, { [KEY + id]: { ...(now ?? entry('sending', tries)), isNoted: true } satisfies Entry });
      throw wrong;
    };
    const hasLooked = known !== undefined || mayBeThere;
    if (hasLooked) {
      const there = await this.findTwice(find).catch((wrong: unknown) => isOtherwise(wrong, before));
      // An earlier version made no note. Of a thing without one, somebody else did it, or it is in the record.
      if (there !== null) return done(there, tries, before ?? (errand.id === undefined || known?.isNoted ? undefined : newNote()));
      if (!isByHand && tries >= MOST_SENDS) throw new Unsure();
    }
    // Nothing waits between this look and the note, so a pause that came first always holds.
    if ((!isByHand && this.isPaused()) || !may()) throw new IsPaused();
    // One that nobody knew of was looked for and is not there, so this is a new one.
    const note = newNote(before?.isTold ? undefined : before?.one.id);
    const begins = { [KEY + id]: entry('sending', tries + 1), [NOTE + thing]: note };
    if (hasLooked && before?.isTold) this.host.did({ ...before.one, facts: [...(before.one.facts ?? []), NOT_THERE], corrects: true }, begins);
    else this.host.store.write(begins);
    let result: T;
    try {
      result = await go(Ticket.forOutward());
    } catch (error) {
      if (error instanceof NotDone && error.isCertain) {
        // Not this time. An earlier one is not there when it was looked for. Otherwise nobody knows still.
        this.host.store.write({ [KEY + id]: undefined, [NOTE + thing]: hasLooked ? undefined : before });
        throw error;
      }
      let isKnown = true;
      // The branch itself tells at once whether a push is there. GitHub can show the rest later.
      const there = await (what === 'push' ? find() : this.findTwice(find)).catch((wrong: unknown) => {
        if (wrong instanceof Otherwise) isOtherwise(wrong, before ?? note);
        isKnown = false;
        return null;
      });
      if (there === null) {
        const isRefused = what === 'push' && isKnown && !(error instanceof ProblemError && error.problem.code === 'github-unavailable');
        this.host.store.write({ ...(errand.id === undefined && { [KEY + id]: undefined }), ...(isRefused && { [NOTE + thing]: undefined }) });
        throw error;
      }
      result = there;
    }
    return done(result, tries + 1, note);
  }

  /** GitHub can need a moment to show what it took. */
  private async findTwice<T>(find: () => Promise<T | null>): Promise<T | null> {
    const first = await find();
    if (first !== null) return first;
    await sleep(this.pause);
    return find();
  }

  private get = (id: string) => this.host.store.get(KEY + id) as Entry | undefined;
  private noteOf = (thing: string) => this.host.store.get(NOTE + thing) as Note | undefined;
  private put = (id: string, entry: Entry | undefined) => this.host.store.write({ [KEY + id]: entry });
}

/** The pull request, for the record. Its title is what somebody wrote, and the record has no words of others. */
export const sourceOf = ({ url, repository, number }: Pick<Source, 'url' | 'repository' | 'number'>): Source => ({ kind: 'pull-request', url, repository, number, title: `Pull request ${number}` });
/** Where a pushed commit is on the website. */
export const commitUrl = (at: Address, commit: string) => `https://${at.host}/${named(at)}/commit/${commit}`;

/** For the user, when GitHub did not say whether it took what they sent. */
export const notSure = (what: string) => new ProblemError('github-unavailable', `GitHub did not say whether it took ${what}.`, 'Try again. Puffin first looks whether it is there, so it does not come twice.');

/** Whether GitHub shows what was sent. It can write the ends of lines otherwise. */
export const isAsSent = (there: string, sent: string) => there.replace(/\s+/g, ' ').trim() === sent.replace(/\s+/g, ' ').trim();
const hashOf = (words: string) => createHash('sha256').update(words).digest('hex').slice(0, 24);
