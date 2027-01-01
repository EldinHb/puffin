import type { TopicValue } from '../../plugin-api/index.ts';
import { ProblemError, toProblem, type PluginWait } from '../../protocol/index.ts';
import { isOfGitHub, placesOf } from './address.ts';
import { asKept, NOT_WITH, settingsIn, PullsForAll, type After, type PullSettings, type AnyPull, type Chosen, type git as contract, type Merge, type Own, type PullPlace, type Standing, type Stop, type WentBack } from './contract.ts';
import { named, NotDone, SignInNeeded, type Address } from './github.ts';
import { askOpen, type Facts } from './pull-facts.ts';
import { backOf, waitOf, WORKED_ON, type PullStatus } from './pull-status.ts';
import { projectOf, type Tools } from './shared.ts';
import { askShort } from './watch-questions.ts';

// All pull requests of all repositories, and who has the ball. GitHub is asked for all of them at once: each
// minute where agents work on them, and otherwise only while the list is on the screen.

export interface ListPaces {
  /** Between two looks where agents are on, in milliseconds. */
  on: number;
  /** The same for the others, while somebody looks. */
  seen: number;
  /** While something is wrong. */
  again: number;
}
export const LIST_PACES: ListPaces = { on: 60_000, seen: 2 * 60_000, again: 30_000 };

const FOR_ALL = 'pulls-for-all';
const DONE = 'pulls-done';
/** When GitHub does not say when it takes questions again. */
const LIMITED = 5 * 60_000;
/** The address of a remote changes seldom, and asking it starts git a few times. */
const SAME_ADDRESS = 5 * 60_000;

/** What an agent does or did with one, by who takes care of that. */
export interface Doing {
  status: PullStatus;
  problem: AnyPull['problem'];
  chat: AnyPull['chat'];
  workId: string | null;
  isOfEarlier?: boolean;
}
export interface Worker {
  /** Null when nothing of it is going on there, so that GitHub says how it is. */
  doing(facts: Facts, settings: PullSettings): Doing | null;
  /** What was there before agents were on, for a question beside the status. */
  beforeOf?(url: string): AnyPull['before'];
  /** After each look at a repository, whether agents are on there or not. */
  seen?(place: Place, pulls: Facts[]): void;
  /** It was open a moment ago. */
  gone?(place: Place, facts: Facts, state: 'merged' | 'closed'): void;
  /** The user chose something else, or let everything go on. */
  judge?(): void;
  /** The user paused everything. */
  paused?(): void;
}

export interface Place {
  repositoryId: string;
  at: Address;
  repository: string | null;
  login: string | null;
  lookedAt: number | null;
  wrong: PullPlace['wrong'];
  /** Since when what is wrong is that nobody is signed in to GitHub. */
  signedOutAt?: number;
  nextAt: number;
}
/** What the user chose for one of their own. */
interface OfOne {
  own?: Own | null;
  agent?: Chosen | null;
}
interface Done {
  pull: AnyPull;
  at: number;
}

/** What the rules say, for the list. */
export interface ByRules {
  /** Of others: what is in the way of approving it. Null when nobody knows. */
  stopsOf(facts: Facts, repositoryId: string): Stop[] | null;
  /** Of one of the user's own. `asks` is whether they want to hear of it when it is ready. */
  mergeOf(facts: Facts): { merge?: Merge; asks: boolean; /** "Not this one". */ isLeft: boolean; /** Puffin does it now, so it does not wait for the user. */ isGoing: boolean; problem: AnyPull['problem'] } | null;
  /** Of one of the user's own. Null when GitHub was not asked about it as it is now. */
  standingOf(facts: Facts): Standing | null;
  /** Why one that is ready cannot be merged now. Null when nothing is known, and undefined while GitHub is asked for the first time. */
  blockedOf(facts: Facts): string | null | undefined;
  /** Of one of the user's own. Null when nothing is known. */
  autoOf(facts: Facts): AnyPull['autoMerge'] | null;
  /** Puffin merges one there by itself because the user turned that on for it, so it has to look also when agents are off. */
  hasAuto(repositoryId: string): boolean;
  /** When Puffin merged it by itself. */
  mergedAt(url: string): number | null;
  /** Of one of the user's own: what becomes of its branch after a merge. */
  afterOf(facts: Facts, repositoryId: string): After;
  /** A removal of a branch there waits for a merge, or did not happen yet. */
  isAwaited(repositoryId: string): boolean;
}

export class AllPulls {
  private readonly tools: Tools;
  private readonly paces: ListPaces;
  private readonly workers: Worker[];
  /** The chat in which this pull request was made, when Puffin made it. */
  readonly homeOf: (url: string) => string | null;
  private readonly byRules: ByRules;
  /** By the id of the repository. Only what is on GitHub. */
  private readonly places = new Map<string, Place>();
  private readonly addresses = new Map<string, { at: Address | null; until: number }>();
  /** By the id of the repository. */
  private readonly facts = new Map<string, Facts[]>();
  /** By address: since when the status is what it is. */
  private readonly changedAt = new Map<string, { is: PullStatus['is']; at: number }>();
  private readonly followers = new Set<{ told: string; send: (value: TopicValue<typeof contract, 'allPulls'>) => void }>();
  private timer: NodeJS.Timeout | undefined;
  private isLooking = false;
  private looksAgain = false;
  private hasStopped = false;

  constructor(tools: Tools, paces: ListPaces, workers: Worker[], homeOf: (url: string) => string | null, byRules: ByRules) {
    this.tools = tools;
    this.paces = paces;
    this.workers = workers;
    this.homeOf = homeOf;
    this.byRules = byRules;
    this.later(0);
  }

  stop() {
    this.hasStopped = true;
    clearTimeout(this.timer);
  }

  // ---- What the user chose ----

  settingsOf = (repositoryId: string) => settingsIn(this.tools.host.store.get(`pulls:${repositoryId}`));
  forAll = () => PullsForAll.parse(this.tools.host.store.get(FOR_ALL) ?? {});
  /** For one of the user's own. */
  ownOf = (url: string, { own }: PullSettings): NonNullable<AnyPull['own']> => {
    const chosen = this.tools.host.store.get(`pull:${url}`) as OfOne | undefined;
    return { does: chosen?.own ?? own, isChosen: chosen?.own !== undefined, agent: chosen?.agent ?? null };
  };

  set(repositoryId: string, change: Partial<PullSettings>) {
    if (!this.tools.host.repositories().some(({ id }) => id === repositoryId)) throw new ProblemError('not-trusted', 'You do not trust this folder.', 'Look at what it brings, and trust it first.');
    const before = this.settingsOf(repositoryId);
    const now = { ...before, ...change };
    const kept = asKept(this.tools.host.store.get(`pulls:${repositoryId}`), change);
    const doesOwn = ({ isOn, own }: PullSettings) => isOn && own !== 'nothing';
    const readsAll = ({ isOn, reviews }: PullSettings) => isOn && reviews === 'all';
    this.tools.host.store.write({ [`pulls:${repositoryId}`]: kept, ...(change.approve && { [`back:${repositoryId}`]: undefined }), ...(doesOwn(now) && !doesOwn(before) && { [`pulls-on:${repositoryId}`]: Date.now() }), ...(readsAll(now) && !readsAll(before) && { [`reviews-on:${repositoryId}`]: Date.now() }) });
    this.judge();
  }

  wentBack = (repositoryId: string) => (this.tools.host.store.get(`back:${repositoryId}`) as WentBack | undefined) ?? null;

  /** Approving by itself stops there, until the user turns it on again. */
  goBack(repositoryId: string, why: WentBack) {
    this.tools.host.store.write({ [`pulls:${repositoryId}`]: asKept(this.tools.host.store.get(`pulls:${repositoryId}`), { approve: 'try' }), [`back:${repositoryId}`]: why });
    this.changed();
  }

  setForAll(change: Partial<PullsForAll>) {
    this.tools.host.store.write({ [FOR_ALL]: { ...this.forAll(), ...change } });
    this.judge();
  }

  setOne(url: string, { own, agent }: { own?: Own | null; agent?: Chosen | null }) {
    const known = this.find(url);
    if (!known?.facts.isMine) throw new ProblemError('invalid', 'This is not an open pull request of yours.');
    const settings = this.settingsOf(known.place.repositoryId);
    const { host } = this.tools;
    if (agent) {
      const not = NOT_WITH.find(({ agentId }) => agentId === agent.agentId);
      if (not) throw new ProblemError('invalid', not.reason, 'Choose another agent.');
      if (!host.agents.get(agent.agentId)?.models.some(({ id }) => id === agent.modelId)) throw new ProblemError('not-found', 'This agent does not have this model any more.', 'Choose another one.');
    }
    const before = this.ownOf(url, settings).does;
    const { own: ownNow, agent: agentNow } = { ...(host.store.get(`pull:${url}`) as OfOne | undefined), ...(own !== undefined && { own }), ...(agent !== undefined && { agent }) };
    host.store.write({ [`pull:${url}`]: ownNow || agentNow ? { ...(ownNow && { own: ownNow }), ...(agentNow && { agent: agentNow }) } : undefined });
    if (before === 'nothing' && this.ownOf(url, settings).does !== 'nothing') this.tools.host.store.write({ [`pull-on:${url}`]: Date.now() });
    this.judge();
  }

  /** When agents were turned on for this one of the user. */
  since = (repositoryId: string, url: string) => Math.max(...[`pulls-on:${repositoryId}`, `pull-on:${url}`].map((key) => (this.tools.host.store.get(key) as number | undefined) ?? 0));
  sinceReviews = (repositoryId: string) => (this.tools.host.store.get(`reviews-on:${repositoryId}`) as number | undefined) ?? 0;
  letCount = (repositoryId: string, names: string[]) => this.tools.host.store.write({ [`pulls-from:${repositoryId}`]: [...new Set([...this.alsoFrom(repositoryId), ...names.map((name) => name.toLowerCase())])] });

  private judge() {
    for (const worker of this.workers) worker.judge?.();
    this.lookNow();
  }

  /** Puffin has something to do there without the user. */
  private isLookedAfter = (repositoryId: string) => this.settingsOf(repositoryId).isOn || this.byRules.hasAuto(repositoryId);

  /** The engine stays for this, also when all windows are closed. */
  running = (): string[] => (this.tools.host.repositories().some(({ id }) => this.isLookedAfter(id)) ? ['looking after pull requests'] : []);

  /** Of the repositories in this project that no other one has. */
  private onlyIn(projectId: string): string[] {
    const { host } = this.tools;
    const others = new Set(host.projects().filter(({ id }) => id !== projectId).flatMap(({ repositories }) => repositories.map((one) => one.repositoryId)));
    return (host.project(projectId)?.repositories ?? []).map(({ repositoryId }) => repositoryId).filter((id) => !others.has(id) && this.settingsOf(id).isOn);
  }

  inProject = (projectId: string): string[] => (this.onlyIn(projectId).length ? [WORKED_ON] : []);

  /** Those that wait for the user, of what agents look after. */
  forUser(): PluginWait[] {
    const projects = this.tools.host.projects();
    const backs = [...this.places.values()].flatMap(({ repositoryId }) => {
      const back = this.wentBack(repositoryId);
      return (back && this.settingsOf(repositoryId).isOn && backOf(repositoryId, back, projectOf(projects, repositoryId)?.id ?? null)) || [];
    });
    return backs.concat(this.value().pulls.flatMap((one) => {
      const { isOn, reviews } = this.settingsOf(one.repositoryId);
      // Merging is a choice of its own: with "Nothing" for all of their own they can still be asked about it.
      const facts = one.isMine && one.status.is === 'to-merge' ? this.find(one.source.url)?.facts : undefined;
      const ready = facts && this.byRules.mergeOf(facts);
      // Where agents are off, only a merge that the user turned on for this one can need them.
      if (!isOn ? !(facts && one.autoMerge?.isOn && one.autoMerge.by === 'puffin') : ((one.isMine ? one.own?.does : reviews) === 'nothing' && !(ready?.asks && ready.merge))) return [];
      if (facts && (ready?.isGoing || this.byRules.blockedOf(facts) === undefined)) return []; // Not ready before GitHub says so.
      return waitOf(one, projectOf(projects, one.repositoryId)?.id ?? null) ?? [];
    }));
  }

  /** One for all repositories in which agents are on, because one sign-in is enough. */
  waiting(): PluginWait[] {
    const [first] = [...this.places.values()].filter(({ repositoryId, signedOutAt }) => signedOutAt !== undefined && this.isLookedAfter(repositoryId)).sort((a, b) => a.signedOutAt! - b.signedOutAt!);
    const { problem } = first?.wrong ?? {};
    if (!first || !problem) return [];
    return [{ id: 'sign-in', version: problem.message, since: first.signedOutAt!, projectId: null, title: 'Sign in to GitHub again', about: 'Pull requests wait until then', problem, note: 'The agents that work on pull requests wait until then. Nothing that came in is lost.', opens: null }];
  }

  /** It stays off when the project comes back: nothing begins to speak in the user's name by that. */
  onProject(projectId: string, change: 'removed' | 'restored') {
    if (change === 'removed') for (const id of this.onlyIn(projectId)) this.set(id, { isOn: false });
  }

  pause(isPaused: boolean) {
    this.tools.out.setPaused(isPaused);
    if (!isPaused) this.judge(); // What was true before the pause may not be so any more.
    else {
      for (const worker of this.workers) worker.paused?.();
      this.changed();
    }
  }

  // ---- Looking ----

  /** Everything is asked again. */
  lookNow() {
    for (const one of this.places.values()) if (one.wrong?.is !== 'limit') one.nextAt = 0;
    this.changed();
    this.later(0);
  }

  private later(time: number) {
    if (this.hasStopped) return;
    if (this.isLooking) {
      if (time === 0) this.looksAgain = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.isLooking = true;
      this.tools.goOn(this.look().finally(() => {
        this.isLooking = false;
        const isAsked = this.looksAgain;
        this.looksAgain = false;
        this.later(isAsked ? 0 : this.pauseNow());
      }));
    }, time);
  }

  private pauseNow() {
    const next = [...this.places.values()].filter((one) => this.isWanted(one)).map(({ nextAt }) => nextAt - Date.now());
    return Math.max(10, Math.min(this.paces.on, ...next));
  }

  private isWanted = ({ repositoryId }: Pick<Place, 'repositoryId'>) => this.followers.size > 0 || this.isLookedAfter(repositoryId) || this.byRules.isAwaited(repositoryId);

  /** Those that are open there, as far as Puffin knows. */
  openOf = (repositoryId: string): Facts[] => this.facts.get(repositoryId) ?? [];

  /** Looks at what is due, without asking everything again. */
  wake = () => this.later(0);

  private async addressOf(repositoryId: string): Promise<Address | null> {
    const known = this.addresses.get(repositoryId);
    if (known && known.until > Date.now()) return known.at;
    const at = await this.tools.topOf(repositoryId).then((top) => placesOf(this.tools.host, top)).then(({ base }) => base.address, () => null);
    this.addresses.set(repositoryId, { at, until: Date.now() + SAME_ADDRESS });
    return at;
  }

  private async look() {
    const wanted = this.tools.host.repositories().map(({ id }) => id).filter((repositoryId) => this.isWanted({ repositoryId }));
    const known = new Set(this.tools.host.repositories().map(({ id }) => id));
    for (const id of this.places.keys()) if (!known.has(id)) this.forget(id);
    for (const repositoryId of wanted) {
      const at = await this.addressOf(repositoryId);
      const place = this.places.get(repositoryId);
      if (!at || !(isOfGitHub(at) || place)) this.forget(repositoryId);
      else if (!place || named(place.at) !== named(at) || place.at.host !== at.host) {
        this.forget(repositoryId);
        this.places.set(repositoryId, { repositoryId, at, repository: null, login: null, lookedAt: null, wrong: null, nextAt: 0 });
      }
    }
    const due = [...this.places.values()].filter((one) => this.isWanted(one) && one.nextAt <= Date.now());
    await Promise.all([...Map.groupBy(due, ({ at }) => at.host).values()].map((some) => this.lookAt(some)));
    if (!this.hasStopped) this.changed();
  }

  private forget(repositoryId: string) {
    this.places.delete(repositoryId);
    this.facts.delete(repositoryId);
  }

  /** All on one computer. */
  private async lookAt(places: Place[]) {
    const { github } = this.tools;
    // Who asks for a look meanwhile puts 0 there, and gets one more: this answer can be from before.
    for (const one of places) one.nextAt = Date.now() + this.paces.again;
    const next = (one: Place, time: number) => (one.nextAt === 0 ? 0 : time);
    // Two folders can be of the same repository.
    const byName = [...Map.groupBy(places, ({ at }) => named(at).toLowerCase()).values()];
    const found = await askOpen(github, byName.map(([one]) => one!.at)).catch((error: unknown) => error as Error);
    if (this.hasStopped) return;
    const now = Date.now();
    if (found instanceof Error) {
      if (!(found instanceof ProblemError)) this.tools.host.fault('looking at pull requests', found);
      const wrong = await this.wrongOf(found, places[0]!.at);
      for (const one of places) Object.assign(one, { signedOutAt: wrong.is !== 'signed-out' ? undefined : one.wrong?.is === 'signed-out' ? one.signedOutAt : now, wrong, nextAt: wrong.is === 'limit' ? (wrong.until ?? now + LIMITED) : next(one, now + this.paces.again) });
      return;
    }
    for (const [index, same] of byName.entries()) {
      const answer = found.repositories[index];
      for (const one of same) {
        const before = one.lookedAt;
        Object.assign(one, { login: found.login, lookedAt: now, signedOutAt: undefined, nextAt: next(one, now + (this.isLookedAfter(one.repositoryId) ? this.paces.on : this.paces.seen)) });
        if (!answer) {
          one.wrong = { is: 'other', until: null, problem: { code: 'not-found', message: `GitHub has no repository ${named(one.at)}, or does not show it to your account.`, fix: 'Look at the address with `git remote -v`, and with `gh auth status` which account is signed in.' } };
          continue;
        }
        Object.assign(one, { wrong: null, repository: answer.repository });
        const pulls = [...answer.pulls, ...(await this.goneFrom(one, answer.pulls, before))];
        this.facts.set(one.repositoryId, pulls);
        for (const worker of this.workers) worker.seen?.(one, pulls);
      }
    }
  }

  /** Those that were open a moment ago: merged, closed, or only further down than Puffin reads. */
  private async goneFrom(place: Place, pulls: Facts[], before: number | null): Promise<Facts[]> {
    const gone = (this.facts.get(place.repositoryId) ?? []).filter(({ url }) => !pulls.some((one) => one.url === url));
    if (!gone.length) return [];
    const now = await askShort(this.tools.github, gone.map(({ number }) => ({ at: place.at, number }))).catch(() => null);
    const asOf = (one: Facts): Facts => ({ ...one, asOf: one.asOf ?? before ?? Date.now() });
    if (!now) return gone.map(asOf); // The next look tells.
    for (const [index, one] of gone.entries()) {
      const state = now[index]?.state;
      if (state !== 'MERGED' && state !== 'CLOSED') continue;
      const is = state === 'MERGED' ? 'merged' : 'closed';
      const at = is === 'merged' ? this.byRules.mergedAt(one.url) : null;
      this.finish({ ...this.shown(place, one), status: at === null ? { is } : { is: 'merged', at }, state: is, merge: undefined, autoMerge: undefined, after: undefined, standing: undefined, checkCounts: undefined, problem: null, since: Date.now() });
      for (const worker of this.workers) worker.gone?.(place, one, is);
    }
    return gone.filter((_, index) => now[index]?.state === 'OPEN').map(asOf);
  }

  private finish(pull: AnyPull) {
    const { store } = this.tools.host;
    const isNow = ({ at, pull: { source } }: Done) => new Date(at).toDateString() === new Date().toDateString() && source.url !== pull.source.url;
    store.write({ [DONE]: [...this.done().filter(isNow), { pull, at: Date.now() }], [`pull:${pull.source.url}`]: undefined, [`pull-on:${pull.source.url}`]: undefined });
    this.changedAt.delete(pull.source.url);
  }

  private done = () => ((this.tools.host.store.get(DONE) ?? []) as Done[]).filter(({ at }) => new Date(at).toDateString() === new Date().toDateString());

  private async wrongOf(error: Error, at: Address): Promise<NonNullable<PullPlace['wrong']>> {
    const problem = toProblem(error);
    if (error instanceof NotDone && error.status === 429) return { is: 'limit', until: await this.tools.github.limitedUntil(at), problem };
    if (error instanceof SignInNeeded) return { is: 'signed-out', until: null, problem };
    return { is: problem.code === 'github-unavailable' ? 'offline' : 'other', until: null, problem };
  }

  // ---- For the window, and for who works on them ----

  find(url: string): { place: Place; facts: Facts } | undefined {
    for (const [repositoryId, pulls] of this.facts) {
      const facts = pulls.find((one) => one.url === url);
      if (facts) return { place: this.places.get(repositoryId)!, facts };
    }
    return undefined;
  }

  /** What the list says of one that is open. */
  statusOf(url: string): PullStatus | null {
    const found = this.find(url);
    return found ? this.shown(found.place, found.facts).status : null;
  }

  follow(send: (value: TopicValue<typeof contract, 'allPulls'>) => void) {
    const one = { told: '', send };
    const isFirst = this.followers.size === 0;
    this.followers.add(one);
    this.tell(one);
    if (isFirst) this.later(0);
    return () => void this.followers.delete(one);
  }

  /** A worker has something else to show. */
  changed() {
    this.tools.host.changed(); // For the Inbox.
    for (const one of this.followers) this.tell(one);
  }

  private tell(one: { told: string; send: (value: TopicValue<typeof contract, 'allPulls'>) => void }) {
    const value = this.value();
    const text = JSON.stringify(value);
    if (text === one.told) return;
    one.told = text;
    one.send(value);
  }

  private value(): TopicValue<typeof contract, 'allPulls'> {
    const places = [...this.places.values()].map(({ repositoryId, repository, login, lookedAt, wrong }) => ({ repositoryId, repository, login, settings: this.settingsOf(repositoryId), alsoFrom: this.alsoFrom(repositoryId), wentBack: this.wentBack(repositoryId), lookedAt, wrong }));
    // Of a repository that is there in two folders once: where agents are on, or else in the first.
    const all = new Map<string, AnyPull>();
    const order = [...this.places.values()].sort((a, b) => Number(this.settingsOf(b.repositoryId).isOn) - Number(this.settingsOf(a.repositoryId).isOn));
    for (const place of order) for (const one of this.facts.get(place.repositoryId) ?? []) if (!all.has(one.url)) all.set(one.url, this.shown(place, one));
    const done = this.done().filter(({ pull }) => !all.has(pull.source.url)).map(({ pull }) => pull);
    return { isPaused: this.tools.out.isPaused(), forAll: this.forAll(), places, pulls: [...all.values(), ...done].sort((a, b) => b.since - a.since) };
  }

  alsoFrom = (repositoryId: string) => (this.tools.host.store.get(`pulls-from:${repositoryId}`) ?? []) as string[];

  private shown({ repositoryId }: Place, facts: Facts): AnyPull {
    const { url, repository, number, title, author, isMine, isDraft, updatedAt, branch, base, head, lines, files, review, checks, checkCounts, hasRun, openThreads, asksYou, asOf } = facts;
    const settings = this.settingsOf(repositoryId);
    const work = this.workers.map((worker) => worker.doing(facts, settings)).find((one) => one !== null) ?? { status: byGitHub(facts), problem: null, chat: null, workId: null };
    const isReady = work.status.is === 'to-merge';
    const known = isMine && mayMerge(work.status) ? this.byRules.mergeOf(facts) : null;
    const ready = isReady ? known : null;
    // Before it is ready it is only there when GitHub allows it: then the user can say yes to what Puffin would wait for.
    const merge = isReady || known?.merge?.stops.every(({ isForUser }) => isForUser) ? known?.merge : undefined;
    const before = isMine && this.workers.map((worker) => worker.beforeOf?.(url)).find((one) => one);
    const blocked = isMine && work.status.is === 'to-merge' && !ready?.isLeft ? this.byRules.blockedOf(facts) : null;
    const autoMerge = this.byRules.autoOf(facts);
    const standing = isMine ? this.byRules.standingOf(facts) : null;
    // What a merge by itself ran into is said also while the list calls it something else than ready.
    const doing = { ...work, ...(ready?.isLeft && { status: { is: 'left-ready' as const } }), problem: ready?.problem ?? known?.problem ?? work.problem };
    const home = doing.chat ? null : this.homeOf(url);
    const chat = doing.chat ?? (home ? { chatId: home, turnId: null, itemId: null } : null);
    const last = this.changedAt.get(url);
    const stops = isMine ? null : this.byRules.stopsOf(facts, repositoryId);
    const since = last?.is === doing.status.is ? last.at : last ? Date.now() : updatedAt;
    this.changedAt.set(url, { is: doing.status.is, at: since });
    return {
      source: { kind: 'pull-request', url, repository, number, title }, repositoryId, author, isMine, isDraft, state: 'open', branch, base, updatedAt, head, lines, files, review, checks, checkCounts, hasRun, openComments: openThreads, asksYou,
      ...doing, chat, since, own: isMine ? this.ownOf(url, settings) : null, ...(asOf && { asOf }), ...(stops && { stops }), ...(merge && { merge }), ...(autoMerge && { autoMerge }), ...(isMine && { after: this.byRules.afterOf(facts, repositoryId) }), ...(standing && { standing }), ...(before && { before }), ...(blocked && { blocked }),
    };
  }
}

/** Nobody changes it at this moment, so the user can merge it as it is. */
export const mayMerge = ({ is }: PullStatus) => is !== 'draft' && is !== 'works' && is !== 'sends' && is !== 'turn';

/** Puffin approved an earlier commit by itself, and said nothing of this one. */
export const isChangedAfter = ({ yours, head }: Facts) => yours !== null && yours.isByItself && yours.is === 'approved' && yours.commit !== head;

/** Who has the ball when no agent has anything to do with it. */
export function byGitHub(facts: Facts): PullStatus {
  const { isMine, isDraft, checks, review, openThreads, asked, asksYou, yours, verdicts, author } = facts;
  if (isDraft) return { is: 'draft' };
  if (!isMine) {
    if (isChangedAfter(facts)) return { is: 'changed-after' };
    // One that was taken back is as if Puffin never gave it.
    if (asksYou || (yours?.isByItself && yours.is === 'dismissed')) return { is: 'asks-review' };
    return yours && new Date(yours.at).toDateString() === new Date().toDateString() ? (yours.isByItself ? { is: 'approved', at: yours.at } : { is: 'posted' }) : { is: 'others' };
  }
  if (openThreads) return { is: 'comments', comments: openThreads };
  if (review === 'changes-asked' && !asked.length) return { is: 'changes-asked', who: verdicts.filter(({ isYes, login }) => !isYes && login !== author.login).map(({ login }) => login) };
  if (checks === 'failed') return { is: 'check-failed' };
  if (checks === 'running') return { is: 'checks' };
  return review === 'approved' ? { is: 'to-merge' } : { is: 'waits-review', who: asked };
}
