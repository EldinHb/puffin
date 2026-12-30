import { ProblemError, toProblem, type Problem } from '../../protocol/index.ts';
import { mayMerge, type ByRules, type Place, type Worker } from './all-pulls.ts';
import { AutoMerging, WAYS, type Looked } from './auto-merge.ts';
import type { AnyPull, git as contract, Merge, MergeStop, PullSettings } from './contract.ts';
import type { CallParams } from '../../plugin-api/index.ts';
import { named, NotDone, type Address } from './github.ts';
import { IsPaused, notSure, sourceOf, Unsure } from './outward.ts';
import { askNow, type Facts, type Now } from './pull-facts.ts';
import { listed, lookAgain, OneByOne, projectOf, type Tools } from './shared.ts';

// Merging, only what is the user's own: when somebody else who can write there approved exactly the last
// commit, and GitHub needs no way around a rule. It is asked again right before, after a click of the user too,
// and GitHub gets the commit along, so that another one is never merged.

/** What GitHub said last is good for the list this long, while nothing about it is different. */
const GOOD_FOR = 5 * 60_000;

interface Known {
  of: string;
  at: number;
  /** What GitHub said, with that merge. */
  now: Now;
  merge: Merge;
  problem: Problem | null;
}

interface Lists {
  settingsOf(repositoryId: string): PullSettings;
  ownOf(url: string, settings: PullSettings): NonNullable<AnyPull['own']>;
  find(url: string): { place: Place; facts: Facts } | undefined;
  /** What the list says of it now. */
  statusOf(url: string): AnyPull['status'] | null;
  homeOf(url: string): string | null;
  changed(): void;
  lookNow(): void;
}

/** What is known of the work of agents. */
interface Agents {
  /** What of it a merge would leave behind now, a sentence for the user. */
  leftBy(url: string): string | null;
  /** The user themselves decided about this text. */
  isDecided(url: string, id: string, hash: string): boolean;
}

export class Merges implements Worker {
  private readonly known = new Map<string, Known>();
  private readonly asking = new Set<string>();
  /** GitHub did not say it yet, so nobody waits for that any more. */
  private readonly silent = new Set<string>();
  private readonly settling = new Set<string>();
  /** Of auto merge: those that are not in the list, and when GitHub was asked why. */
  private readonly missing = new Map<string, number>();
  private readonly queue: OneByOne;
  readonly auto: AutoMerging;
  private readonly tools: Tools;
  private readonly list: () => Lists;
  private readonly agents: Agents;
  private hasStopped = false;

  constructor(tools: Tools, list: () => Lists, agents: Agents) {
    this.tools = tools;
    this.list = list;
    this.agents = agents;
    this.auto = new AutoMerging(tools, list, (url) => this.look(url), (url) => this.isByProject(url));
    this.queue = new OneByOne(tools);
  }

  stop() {
    this.hasStopped = true;
  }

  doing = () => null;

  /** What Puffin does or asks by itself for this one. The click of the user needs none of it. With "Nothing" for exactly this pull request it stays with them. */
  private wayOf(url: string, repositoryId: string): PullSettings['merge'] {
    const settings = this.list().settingsOf(repositoryId);
    const { does, isChosen } = this.list().ownOf(url, settings);
    if (this.auto.isOn(url)) return this.hasStopped ? 'never' : 'by-itself'; // The user said yes to this one apart.
    if (this.hasStopped || !settings.isOn || (isChosen && does === 'nothing')) return 'never';
    return settings.merge === 'by-itself' && this.auto.isOff(url) ? 'ask' : settings.merge;
  }

  /** The project's choice merges it, and the user did not take this one out of that. */
  private isByProject(url: string): boolean {
    const found = this.list().find(url);
    return !!found && !this.auto.isOn(url) && !this.isLeft(found.facts) && this.wayOf(url, found.place.repositoryId) === 'by-itself';
  }

  // ---- For the list ----

  mergeOf: ByRules['mergeOf'] = (facts) => {
    const { url } = facts;
    const repositoryId = this.list().find(url)?.place.repositoryId;
    if (repositoryId === undefined) return null;
    const way = this.wayOf(url, repositoryId);
    const known = this.known.get(url);
    const isNow = known?.of === versionOf(facts);
    const merge = isNow ? this.withOpen(url, known.now, known.merge) : null;
    const isLeft = this.isLeft(facts);
    const problem = isNow ? known.problem : null;
    return { ...(merge && { merge }), asks: way !== 'never', isLeft, isGoing: facts.mergesItself || (way === 'by-itself' && !isLeft && !problem && !merge?.stops.length && !this.tools.out.isPaused()), problem };
  };

  /**
   * The rules of a merge go by what GitHub says. What an agent still has for the user is only known here, and at this moment. So is
   * whether the user decided about what came with an approval: that an agent answered it does not count.
   */
  private withOpen(url: string, now: Now, merge: Merge): Merge {
    const why = this.agents.leftBy(url);
    const asks = now.words.find(({ id, hash }) => !this.agents.isDecided(url, id, hash));
    const stops: MergeStop[] = why !== null ? [{ rule: 'agent', why, about: null, isForUser: true }] : asks ? [{ rule: 'comments', why: 'An approval came with words that can ask for something.', about: asks.who, isForUser: true }] : [];
    return { ...merge, stops: [...stops, ...merge.stops] };
  }

  autoOf: ByRules['autoOf'] = (facts) => {
    const known = this.known.get(facts.url);
    return this.auto.valueOf(facts, known?.of === versionOf(facts) ? { now: known.now, merge: this.withOpen(facts.url, known.now, known.merge) } : null);
  };

  /** Only what stops the user too. What only Puffin waits for is in `merge`. */
  blockedOf: ByRules['blockedOf'] = ({ url }) => {
    const known = this.known.get(url);
    if (!known) return this.asking.has(url) && !this.silent.has(url) ? undefined : null;
    return known.merge.stops.find(({ isForUser }) => !isForUser)?.why ?? (known.problem && known.problem.code !== 'github-unavailable' ? known.problem.message : null);
  };

  mergedAt: ByRules['mergedAt'] = (url) => this.tools.out.sent('merge', (one) => one === url).find(({ isDone, isByHand }) => isDone && !isByHand)?.at ?? null;

  private isLeft = (facts: Facts) => this.tools.host.store.get(`left-merge:${facts.url}`) === versionOf(facts);

  /** "Not this one", until something changes in it. */
  leave(url: string, commit: string) {
    const facts = this.list().find(url)?.facts;
    if (!facts?.isMine || facts.head !== commit) throw lookAgain();
    this.tools.host.store.write({ [`left-merge:${url}`]: versionOf(facts) });
    this.auto.forget(url);
    this.list().changed();
  }

  gone(_: Place, { url }: Facts, state: 'merged' | 'closed') {
    this.known.delete(url);
    this.silent.delete(url);
    this.auto.gone(url, state);
    this.tools.host.store.write({ [`left-merge:${url}`]: undefined });
  }

  // ---- By itself ----

  seen(place: Place, pulls: Facts[]) {
    const { repositoryId, at } = place;
    if (this.hasStopped) return;
    this.tools.goOn(this.after(at, pulls));
    for (const facts of pulls) {
      const { url, isMine, asOf } = facts;
      const status = this.list().statusOf(url);
      if (!isMine || asOf || !status) continue;
      this.auto.seen(place, facts);
      const last = this.known.get(url);
      const known = last?.of === versionOf(facts) ? last : undefined;
      const mayGo = status.is === 'to-merge' && this.wayOf(url, repositoryId) === 'by-itself' && !this.tools.out.isPaused();
      // What GitHub refused waits until something is different.
      if (known?.problem ? known.problem.code !== 'github-unavailable' || !isOld(known) : known && !isOld(known) && !(mayGo && !known.merge.stops.length)) continue;
      if (mayGo) this.queue.add(url, () => this.byItself(url));
      else this.ask(facts);
    }
  }

  /** The engine ended in the middle of a merge, so nobody heard whether it was done. */
  private async after(at: Address, pulls: Facts[]) {
    const { github, out } = this.tools;
    const start = `https://${at.host}/${named(at)}/pull/`.toLowerCase();
    // Merged or closed while Puffin was off. When it is opened again, nothing may merge it by a yes from before that.
    for (const url of this.auto.of(start)) {
      // One that is only further down than the list goes is asked about again later: it can be closed by then.
      if ((this.missing.get(url) ?? 0) > Date.now() - GOOD_FOR || pulls.some((one) => one.url === url)) continue;
      this.missing.set(url, Date.now());
      const now = await askNow(github, at, numberIn(url)).catch(() => null);
      if (!now) this.missing.delete(url); // The next look asks again.
      else if (now.state !== 'OPEN') this.auto.gone(url, now.state === 'MERGED' ? 'merged' : 'closed');
    }
    for (const { id, url } of out.sent('merge', (one) => one.toLowerCase().startsWith(start)).filter(({ isDone }) => !isDone)) {
      const commit = id.slice(id.lastIndexOf(':') + 1);
      const shown = pulls.find((one) => one.url === url);
      // It is open with another commit, so this one can never be merged any more.
      if (shown && !shown.asOf && shown.head !== commit) out.missed(id, 'It was not merged: another commit came.');
      if (this.settling.has(url) || shown) continue;
      this.settling.add(url);
      const now = await askNow(github, at, numberIn(url)).catch(() => null);
      if (now && isMerged(now, commit)) out.arrived(id, true);
      else if (now && now.state !== 'OPEN') out.missed(id, now.state === 'MERGED' ? 'Puffin did not merge it: somebody else did.' : 'It was not merged: it was closed.');
      else if (!now) this.settling.delete(url); // The next look asks again.
    }
  }

  /** Only to show it. */
  private ask({ url }: Facts) {
    if (this.asking.has(url)) return;
    this.asking.add(url);
    this.tools.goOn(this.look(url).then(() => undefined, (error: unknown) => {
      this.silent.add(url);
      if (!(error instanceof ProblemError)) throw error; // The next look asks again.
    }).finally(() => void this.asking.delete(url)));
  }

  /** How it is at GitHub now, and what is in the way. */
  private async look(url: string): Promise<Looked | null> {
    const found = this.list().find(url);
    if (!found) return null;
    const { place: { at }, facts } = found;
    const now = await askNow(this.tools.github, at, facts.number);
    const merge = judgeMerge(now);
    this.auto.check(url, { base: merge.base, way: merge.way, reopened: now.reopened });
    // GitHub can say something else than the list, which is a little older. Then the next look has it.
    this.known.set(url, { of: versionOf(now.facts), at: now.mergeState === 'UNKNOWN' ? 0 : Date.now(), now, merge, problem: null }); // GitHub still works that out when it is not known.
    if (versionOf(now.facts) !== versionOf(facts) || now.state !== 'OPEN') this.list().lookNow();
    else this.list().changed();
    return { now, merge: this.withOpen(url, now, merge) };
  }

  private async byItself(url: string) {
    const mayStill = () => {
      const found = this.list().find(url);
      return !!found && this.wayOf(url, found.place.repositoryId) === 'by-itself' && this.list().statusOf(url)?.is === 'to-merge';
    };
    if (!mayStill()) return;
    try {
      const it = await this.look(url);
      if (!mayStill()) return this.list().changed(); // The look can have turned auto merge off for it.
      if (it?.now.state === 'OPEN' && !it.merge.stops.length) await this.send(url, it.now, it.merge, 'itself', () => mayStill() && !this.isLeft(it.now.facts));
    } catch (error) {
      if (error instanceof IsPaused) return void this.known.delete(url);
      if (!(error instanceof ProblemError || error instanceof Unsure)) throw error;
      // It comes to the user with the reason, and goes on when something is different.
      const known = this.known.get(url);
      if (known) known.problem = error instanceof Unsure ? notSure('the merge').problem : toProblem(error);
      this.list().changed();
    }
  }

  /** The click of the user on exactly what they saw. */
  async merge({ url, commit, base, way, over = [] }: CallParams<typeof contract, 'mergePull'>) {
    const shown = this.list().find(url)?.facts;
    const status = this.list().statusOf(url);
    if (!shown?.isMine || !status || !mayMerge(status)) throw lookAgain();
    const it = await this.look(url);
    if (!it) throw lookAgain();
    const { now, merge } = it;
    if (now.state === 'MERGED' && now.facts.head === commit) return; // Somebody was first.
    // What Puffin would wait for, the user saw and goes over. Something else in the way is something that they did not see.
    const isSeen = (stop: MergeStop) => stop.isForUser && over.some(({ rule, why, about }) => rule === stop.rule && why === stop.why && about === stop.about);
    if (now.state !== 'OPEN' || !merge.stops.every(isSeen) || merge.commit !== commit || merge.base !== base || merge.way !== way) throw lookAgain();
    await this.send(url, now, merge, 'yes', () => true).catch((error: unknown) => {
      throw error instanceof NotDone && !error.isCertain ? notSure('the merge') : error;
    });
  }

  private async send(url: string, { login, facts }: Now, { commit, base, way, approvedBy, stops }: Merge, by: 'itself' | 'yes', may: () => boolean) {
    const { host, github, out, during } = this.tools;
    const found = this.list().find(url);
    const project = found && projectOf(host.projects(), found.place.repositoryId);
    if (!project) { // It was removed while GitHub was asked.
      if (by === 'yes') throw lookAgain();
      return;
    }
    const { at } = found.place;
    const { number, repository } = facts;
    const chatId = this.list().homeOf(url);
    const isAuto = by === 'itself' && this.auto.isOn(url);
    await during('merging a pull request', () => out.send({
      id: `merge:${url}:${commit}`, what: 'merge', url, by, may,
      about: {
        projectId: project.id, chatId, source: sourceOf({ url, repository, number }), url, commit,
        facts: [...(isAuto ? ['You turned on auto merge for it.'] : []), ...(approvedBy.length ? [`${listed(approvedBy)} approved exactly this commit.`] : []), ...(stops.length ? stops.map(({ why }) => `You merged it although: ${why}`) : ['All checks passed on it, and no comment was open.']), `It went into ${base}, ${WAYS[way]}.`, `It went out as ${login}.`],
      },
      find: async () => {
        const now = await askNow(github, at, number);
        return isMerged(now, commit) || null;
      },
      go: (ticket) => github.send(ticket, at, 'PUT', `repos/${named(at)}/pulls/${number}/merge`, { sha: commit, merge_method: way }).then(() => true as const),
    }));
    this.list().lookNow();
  }
}

const numberIn = (url: string) => Number(url.slice(url.lastIndexOf('/') + 1));

const isOld = ({ at }: Known) => at <= Date.now() - GOOD_FOR;

/** By the user, or by Puffin in their name, with exactly this commit. */
const isMerged = ({ state, facts, mergedBy, login }: Now, commit: string) => state === 'MERGED' && facts.head === commit && mergedBy?.toLowerCase() === login.toLowerCase();

/** What has to be different before it is asked again, and before "Not this one" is over. */
const versionOf = ({ head, base, review, checks, hasRun, failedChecks, openThreads, hasMoreThreads, verdicts, isDraft, mergesItself }: Facts) => JSON.stringify([head, base, review, checks, hasRun, failedChecks, openThreads, hasMoreThreads, verdicts, isDraft, mergesItself]);

/** The rules of a merge, the most telling first. For Puffin itself none can be switched off. The user can go over what GitHub allows. */
export function judgeMerge({ login, facts, canWrite, way, mergeState, hasQueue, baseChangedAt }: Now): Merge {
  const { head, base, author, verdicts, hasMoreVerdicts, review, openThreads, hasMoreThreads, checks, hasRun, isMine, isDraft, mergesItself } = facts;
  const isUser = (name: string) => [login, author.login].some((one) => one.toLowerCase() === name.toLowerCase());
  const counting = verdicts.filter((one) => one.isYes && one.canWrite && !one.isBot && !isUser(one.login) && one.commit === head);
  const inTime = counting.filter(({ at }) => baseChangedAt === null || at > baseChangedAt);
  const no = verdicts.find(({ isYes }) => !isYes);
  const stop = (rule: MergeStop['rule'], why: string, about: string | null = null): MergeStop => ({ rule, why, about });
  const wish = (...given: Parameters<typeof stop>): MergeStop => ({ ...stop(...given), isForUser: true });
  return {
    commit: head, base, way: way ?? 'merge', approvedBy: inTime.map((one) => one.login),
    stops: [
      ...(no || review === 'changes-asked' ? [wish('approval', 'Somebody asked for changes.', no?.login)] : hasMoreVerdicts ? [wish('approval', 'It has more reviews than Puffin looks through.')] : counting.length ? [] : [wish('approval', 'Nobody else who can write there approved exactly the last commit. Your own approval and that of a bot do not count.')]),
      ...(openThreads || hasMoreThreads ? [wish('comments', 'A comment is still open.')] : []),
      ...(checks === 'passed' && hasRun ? [] : [wish('checks', checks === 'failed' ? 'A check failed.' : checks === 'running' ? 'Its checks are not done.' : 'No check ran, so nothing says that it works.')]),
      ...(counting.length && !inTime.length ? [wish('target', 'It got another branch to go into after it was approved.')] : []),
      ...(!isMine ? [stop('allowed', 'It is not your own.')]
        : isDraft ? [stop('allowed', 'It is still a draft.')]
          : mergesItself ? [stop('allowed', 'GitHub merges it by itself.')]
            : hasQueue ? [stop('allowed', 'This branch has a merge queue. Add it to that on GitHub.')]
              : !canWrite || !way ? [stop('allowed', NOT_YOURS)]
                : isFree(mergeState) ? [] : mergeState === 'UNSTABLE' ? [wish('allowed', 'Not all checks passed.')] : [stop('allowed', STATES[mergeState] ?? 'GitHub does not say yet that it can be merged.')]),
    ],
  };
}

const NOT_YOURS = 'The repository does not allow you to merge it.';
const isFree = (mergeState: string) => mergeState === 'CLEAN' || mergeState === 'HAS_HOOKS';

const STATES: Record<string, string> = {
  BEHIND: 'Its branch has to have the newest commits first.',
  BLOCKED: 'The rules of the repository do not allow it yet.',
  DIRTY: 'It clashes with the branch that it goes into.',
};
