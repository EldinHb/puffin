import { ProblemError } from '../../protocol/index.ts';
import type { CallParams } from '../../plugin-api/index.ts';
import type { AnyPull, AutoMerge, git as contract, Merge, WaitsFor, Way } from './contract.ts';
import { NotDone, type Address } from './github.ts';
import { notSure, sourceOf, type Errand } from './outward.ts';
import type { Place } from './all-pulls.ts';
import { askNow, type Facts, type Now } from './pull-facts.ts';
import { lookAgain, OnePerItem, projectOf, type Tools } from './shared.ts';

// Auto merge, for one pull request of the user. GitHub does it itself where the repository allows that and something
// of its own rules is still in the way, because that also works while Puffin is closed. Otherwise Puffin does it, with
// all rules of merges.ts. Which of the two it is, is a part of what the user says yes to.

const KEY = 'auto-merge:';
/** The user turned it off for this one, or what they said yes to is no longer so. Then the choice of the project does not merge it either. */
const OFF = 'auto-off:';
type Params = CallParams<typeof contract, 'setAutoMerge'>;

/** What the user said yes to, when Puffin does it. With `ended` it is off, and that is why. */
interface Kept {
  repositoryId: string;
  base: string;
  way: Way;
  /** As it was then: after it was closed and opened again, the yes does not count any more. */
  reopened: string | null;
  /** Not there on one from before the user could choose: it waits for both. */
  waitsFor?: WaitsFor;
  ended?: string;
}
export interface Looked {
  now: Now;
  merge: Merge;
}
interface Lists {
  find(url: string): { place: Place; facts: Facts } | undefined;
  homeOf(url: string): string | null;
  changed(): void;
  lookNow(): void;
}

/** The choice that the branch goes after the merge. */
export interface Removals {
  /** When it was opened again last, as a look at GitHub said. A choice from before that is not one any more. */
  reopened(url: string, at: number | null): void;
  /** As the list shows it. */
  of(url: string): boolean;
  /** Throws when the branch of this one cannot be removed. */
  check(url: string): void;
  /** How often the user chose it apart. Ask it at the click, before anything that takes time. */
  clicks(url: string): number;
  /** Refused when the user chose otherwise after `clicks`. Returns what takes it back after a refusal: only what nobody chose again meanwhile. */
  set(url: string, removes: boolean, clicks: number): () => void;
}

const BOTH: WaitsFor = { approval: true, checks: true };

export const AUTO_CHANGES = {
  on: 'mutation AutoMerge($id: ID!, $way: PullRequestMergeMethod!, $head: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $way, expectedHeadOid: $head }) { pullRequest { url } } }',
  off: 'mutation NoAutoMerge($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { url } } }',
};
export const WAYS = { merge: 'with a merge commit', squash: 'as one commit', rebase: 'commit by commit' };
const things = (url: string) => ({ on: `auto-merge:${url}`, off: `no-auto-merge:${url}` });

export class AutoMerging {
  private readonly inTurn = new OnePerItem();
  /** By address: it is being turned on or off at GitHub now. */
  private readonly busy = new Set<string>();

  constructor(
    private readonly tools: Tools,
    private readonly list: () => Lists,
    /** Asks GitHub how it is now. The stops have what an agent would leave behind too. */
    private readonly look: (url: string) => Promise<Looked | null>,
    /** Puffin merges it by itself because the user chose that for the whole project. */
    private readonly isByProject: (url: string) => boolean,
    private readonly removals: Removals,
  ) {}

  private get = (url: string) => this.tools.host.store.get(KEY + url) as Kept | undefined;
  private all = () => this.tools.host.store.list(KEY).map(({ key, value }) => ({ url: key.slice(KEY.length), ...(value as Kept) }));

  /** Puffin merges this one by itself. */
  isOn(url: string): boolean {
    const kept = this.get(url);
    return kept !== undefined && kept.ended === undefined;
  }
  /** What the user chose that it waits for. */
  waitsFor = (url: string): WaitsFor => (this.isOn(url) ? this.get(url)!.waitsFor : null) ?? BOTH;
  /** How the user chose that Puffin merges it, or null for how the repository does. */
  wayOf = (url: string): Way | null => (this.isOn(url) ? this.get(url)!.way : null);
  /** Puffin has to look at this repository for it, also when agents are off there. */
  isIn = (repositoryId: string) => this.all().some((one) => one.repositoryId === repositoryId && one.ended === undefined);
  /** Those of this repository, by the start of their address. */
  of = (start: string) => this.all().map(({ url }) => url).filter((url) => url.toLowerCase().startsWith(start));

  isOff = (url: string) => this.tools.host.store.get(OFF + url) === true;
  forget = (url: string) => this.get(url) && this.tools.host.store.write({ [KEY + url]: undefined });
  /**
   * It is merged or closed: the yes for it counts no more. A closed one can be opened again, so when the user chose for
   * this one, on or off, the choice of the project does not merge it then either.
   */
  gone(url: string, state: 'merged' | 'closed') {
    if (this.get(url) || this.isOff(url)) this.tools.host.store.write({ [KEY + url]: undefined, [OFF + url]: state === 'closed' ? true : undefined });
  }

  /** Turns it off, with the reason, and keeps the project's choice away from it, when it is no longer what the user said yes to. What the list does not say is left out. */
  check(url: string, { base, ways, reopened }: { base: string; ways?: Way[]; reopened?: string | null }): void {
    const kept = this.get(url);
    if (!kept || kept.ended !== undefined) return;
    const ended = reopened !== undefined && reopened !== (kept.reopened ?? null) ? 'It was closed and opened again, so Puffin turned auto merge off.'
      : base !== kept.base ? 'It goes into another branch now, so Puffin turned auto merge off.'
        : ways !== undefined && !ways.includes(kept.way) ? 'The repository merges in another way now, so Puffin turned auto merge off.' : null;
    if (ended) this.tools.host.store.write({ [KEY + url]: { ...kept, ended } satisfies Kept, [OFF + url]: true });
  }

  /** For the list. Null as long as GitHub did not say enough. */
  valueOf({ url, isMine, head: commit, base, auto }: Facts, known: Looked | null): AnyPull['autoMerge'] | null {
    if (!isMine) return null;
    const about = { commit, base, removes: this.removals.of(url), who: null, not: null };
    if (auto) return { ...about, way: auto.way, ways: [auto.way], isOn: true, by: 'github', can: ['github'], waitsFor: BOTH, who: auto.who };
    const kept = this.get(url);
    const can: AutoMerge['can'] = known ? canOf(known.now) : ['puffin'];
    if (kept && kept.ended === undefined) return { ...about, way: kept.way, ways: known?.merge.ways ?? [kept.way], isOn: true, by: 'puffin', can, waitsFor: kept.waitsFor ?? BOTH };
    if (!known) return null;
    const { way, ways } = known.merge;
    if (this.isByProject(url)) return { ...about, way, ways, isOn: true, by: 'puffin', can, waitsFor: BOTH };
    // One that went off by itself is offered again as it was.
    const before = kept?.ended === undefined ? undefined : kept;
    return { ...about, way: before && ways.includes(before.way) ? before.way : way, ways, isOn: false, by: can[0]!, can, waitsFor: before?.waitsFor ?? BOTH, not: whyNot(known), ...(before && { ended: before.ended }) };
  }

  /** After a click of the user. One after the other, so that the last one counts. */
  set = (given: Params): Promise<void> => {
    const clicks = this.removals.clicks(given.url);
    return this.inTurn.run(given.url, () => (given.isOn ? this.turnOn(given, clicks) : this.turnOff(given)));
  };

  private async turnOn({ url, commit, base, way, by, waitsFor = BOTH, removes }: Params, clicks: number) {
    if (!this.list().find(url)?.facts.isMine) throw lookAgain();
    const it = await this.look(url);
    const found = this.list().find(url); // It can be removed while GitHub was asked.
    if (!it || !found) throw lookAgain();
    const { now, merge } = it;
    const { auto } = now.facts;
    if (now.state !== 'OPEN' || !now.facts.isMine || merge.commit !== commit || merge.base !== base) throw lookAgain(); // Another account can be signed in by now.
    if (removes) this.removals.check(url);
    if (auto) {
      if (by !== 'github' || auto.way !== way) throw lookAgain();
      if (removes !== undefined) this.removals.set(url, removes, clicks);
      this.tools.host.store.write({ [KEY + url]: undefined, [OFF + url]: undefined });
      return this.settled(url, 'on');
    }
    const not = whyNot(it);
    if (not) throw new ProblemError('invalid', not);
    if (!merge.ways.includes(way) || !canOf(now).includes(by)) throw lookAgain();
    // Before anything goes out: GitHub can merge it at once, and the choice has to be there then.
    const undo = removes === undefined ? () => {} : this.removals.set(url, removes, clicks);
    if (by === 'puffin') {
      this.tools.host.store.write({ [KEY + url]: { repositoryId: found.place.repositoryId, base, way, reopened: now.reopened, waitsFor } satisfies Kept, [OFF + url]: undefined, [`left-merge:${url}`]: undefined });
      return this.list().lookNow();
    }
    // The user's "not this one" stays until GitHub took it: else a refusal would let the project's choice merge it.
    await this.send(url, 'on', now, {
      facts: [`GitHub merges it into ${base}, ${WAYS[way]}, once the rules of the repository allow it.`],
      find: async (at) => {
        const { state, facts, mergedBy, login } = await askNow(this.tools.github, at, now.facts.number);
        const isMe = (name: string | null) => name?.toLowerCase() === login.toLowerCase();
        return (facts.auto ? isMe(facts.auto.who) : state === 'MERGED' && facts.head === commit && isMe(mergedBy)) || null;
      },
      variables: { id: now.id, way: way.toUpperCase(), head: commit },
    }).catch((error: unknown) => {
      if (error instanceof ProblemError && error.problem.code !== 'github-unavailable') undo(); // It did not go.
      throw error;
    });
    this.tools.host.store.write({ [KEY + url]: undefined, [OFF + url]: undefined });
  }

  private async turnOff({ url }: Params) {
    const wasOfPuffin = this.isOn(url) || this.isByProject(url);
    // First, so that it is off whatever GitHub says.
    this.tools.host.store.write({ [KEY + url]: undefined, [OFF + url]: true });
    this.list().changed();
    const found = this.list().find(url);
    if (wasOfPuffin && !found?.facts.auto) return found && this.checkNotAtGitHub(found);
    if (!found?.facts.isMine) throw lookAgain();
    const now = await askNow(this.tools.github, found.place.at, found.facts.number);
    if (now.state === 'MERGED') {
      this.list().lookNow();
      throw new ProblemError('too-late', 'It is merged already.');
    }
    if (now.state !== 'OPEN' || !now.facts.auto) return this.settled(url, 'off');
    if (!now.facts.isMine) throw lookAgain(); // Another account can be signed in by now.
    await this.send(url, 'off', now, {
      facts: ['GitHub does not merge it by itself any more.'],
      find: async (at) => (await askNow(this.tools.github, at, now.facts.number)).facts.auto === null || null,
      variables: { id: now.id },
    });
  }

  /**
   * Puffin stopped. Somebody can have turned on GitHub's own since the list was read, and then it still merges: that is
   * not what the user clicked on, so they hear it, and turn it off with another click.
   */
  private async checkNotAtGitHub({ place, facts }: { place: Place; facts: Facts }) {
    const now = await askNow(this.tools.github, place.at, facts.number).catch((error: unknown) => {
      if (!(error instanceof ProblemError)) throw error;
      throw new ProblemError('github-unavailable', `Puffin no longer merges it. Whether auto merge is on at GitHub is not known: ${error.message}`, 'Look at it on GitHub, or try again in a moment.');
    });
    if (now.state === 'OPEN' && !now.facts.auto) return;
    this.list().lookNow();
    if (now.state === 'MERGED') throw new ProblemError('too-late', 'It is merged already.');
    if (now.state === 'OPEN') throw new ProblemError('outdated', `Puffin no longer merges it, but ${now.facts.auto!.who ?? 'somebody'} turned on auto merge at GitHub, so GitHub can still merge it.`, 'Turn that off too.');
  }

  /** It is so already. When Puffin did that before a break, it goes in the record now. */
  private settled(url: string, to: 'on' | 'off') {
    this.tools.out.isThere(things(url)[to]);
    this.list().lookNow();
  }

  private async send(url: string, to: 'on' | 'off', { login, facts }: Now, { facts: said, find, variables }: { facts: string[]; find: (at: Address) => Promise<true | null>; variables: Record<string, string> }) {
    const { host, github, out, during } = this.tools;
    const found = this.list().find(url);
    const project = found && projectOf(host.projects(), found.place.repositoryId);
    if (!project) throw lookAgain();
    const { at } = found.place;
    const errand: Errand<true> = {
      thing: things(url)[to], what: to === 'on' ? 'auto-merge' : 'no-auto-merge', url, by: 'yes',
      about: { projectId: project.id, chatId: this.list().homeOf(url), source: sourceOf({ url, repository: facts.repository, number: facts.number }), url, commit: facts.head, facts: [...said, `It went out as ${login}.`] },
      find: () => find(at),
      go: (ticket) => github.change(ticket, at, AUTO_CHANGES[to], variables).then(() => true as const),
    };
    this.busy.add(url);
    try {
      await during('changing auto merge of a pull request', () => out.send(errand));
    } catch (error) {
      throw error instanceof NotDone && !error.isCertain ? notSure('this') : error;
    } finally {
      this.busy.delete(url);
      this.list().lookNow();
    }
  }

  /** After each look. What went out right before the engine ended, or of which the answer got lost, shows here. */
  seen({ login }: Place, { url, auto, base }: Facts) {
    this.check(url, { base });
    if (this.busy.has(url)) return;
    if (!auto) this.tools.out.isThere(things(url).off);
    else if (auto.who?.toLowerCase() === login?.toLowerCase()) this.tools.out.isThere(things(url).on);
  }

  /** Those that end with this project, because no other one has the repository. */
  private onlyIn(projectId: string) {
    const { host } = this.tools;
    const isElsewhere = (id: string) => host.projects().some((one) => one.id !== projectId && one.repositories.some(({ repositoryId }) => repositoryId === id));
    const here = (host.project(projectId)?.repositories ?? []).map(({ repositoryId }) => repositoryId).filter((id) => !isElsewhere(id));
    return this.all().filter(({ repositoryId, ended }) => here.includes(repositoryId) && ended === undefined);
  }
  inProject(projectId: string): string[] {
    const { length } = this.onlyIn(projectId);
    return length ? [`Auto merge by Puffin is on for ${length === 1 ? 'one of its pull requests' : `${length} of its pull requests`}. That stops.`] : [];
  }
  /** It stays off when the project comes back: nothing merges in the user's name by that. */
  onProject(projectId: string, change: 'removed' | 'restored') {
    if (change === 'removed') for (const { url } of this.onlyIn(projectId)) this.forget(url);
  }
}

/**
 * Who can do it, the best first. GitHub takes it only while its own rules hold the merge up. Else they are met already,
 * and only Puffin still waits for something.
 */
const canOf = ({ allowsAuto, mergeState }: Now): AutoMerge['can'] => (allowsAuto && (mergeState === 'BLOCKED' || mergeState === 'BEHIND') ? ['github', 'puffin'] : ['puffin']);

/** A sentence for the user, or null when it can be turned on. */
function whyNot({ now: { facts, canWrite, way, hasQueue, mergeState }, merge }: Looked): string | null {
  if (facts.isDraft) return 'It is still a draft.';
  if (!canWrite || !way) return 'The repository does not allow you to merge it.';
  if (hasQueue || facts.mergesItself) return 'This branch has a merge queue. Add it to that on GitHub.';
  if (mergeState === 'DIRTY') return 'It clashes with the branch that it goes into.';
  if (mergeState === 'UNKNOWN') return 'GitHub does not say yet whether it can be merged.';
  return merge.stops.length ? null : 'Nothing is in the way, so you can merge it now.';
}
