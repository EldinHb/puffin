import type { TopicValue } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import type { Place, Worker } from './all-pulls.ts';
import { SafeRules, type git as contract, type PullSettings, type Stop } from './contract.ts';
import { named } from './github.ts';
import type { Outward } from './outward.ts';
import { isByItself, type Facts } from './pull-facts.ts';
import { askAccounts, type Accounts, type ReadFile } from './read-facts.ts';
import { dayIsFull, isKnown, isSettled, judge, kindsOf, linesOf, repairOf, tryOut, type Known, type Look, type Tried, type Verdict } from './rules.ts';
import type { Tools } from './shared.ts';

// The trial: which pull requests of others Puffin would have approved, next to what the user did with them on
// GitHub. It keeps what the rules need to know of each and not what came out, so that another rule counts for
// the past at once. Nothing is approved in here: that is approvals.ts. What Puffin approved by itself is no word
// of the user, so it proves nothing here and makes nobody known.

const KEY = 'trial:';
const KEEP = 90 * 24 * 60 * 60_000;
const MOST = 200;
/** Of one pull request. */
const MOST_LOOKS = 6;
/** How long an answer about whom the user approves is good enough. */
const SAME_PEOPLE = 24 * 60 * 60_000;
const ONCE_MORE = 60 * 60_000;
/** So many the user has to have looked at too, without one that they did not agree with. */
const PROVEN = 10;

export const TRIAL_QUESTIONS = {
  approved: `query Approved($text: String!, $me: String!) { search(first: 100, type: ISSUE, query: $text) { nodes { ... on PullRequest { url author { login } reviews(last: 5, author: $me, states: [APPROVED]) { nodes { submittedAt body } } } } } }`,
  yours: `query Yours($owner: String!, $name: String!, $number: Int!, $me: String!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviews(last: 50, author: $me) { nodes { state body commit { oid } } } } } }`,
};

interface Approved {
  /** When GitHub was asked. */
  at: number;
  /** For whom. Another account has other ones. */
  login: string;
  all: Known['approved'];
}
type Value = TopicValue<typeof contract, 'trial'>;

export class Trial implements Worker {
  private readonly all = new Map<string, Tried>();
  private readonly tools: Tools;
  private readonly settingsOf: (repositoryId: string) => PullSettings;
  /** Something else is to be shown. */
  private readonly changed: () => void;
  /** By the id of the repository, until something changes. */
  private readonly known = new Map<string, Map<string, Verdict>>();
  private readonly followers = new Set<{ repositoryId: string; told: string; send: (value: Value) => void }>();
  private readonly asking = new Set<string>();
  private readonly askAt = new Map<string, number>();

  constructor(tools: Tools, settingsOf: (repositoryId: string) => PullSettings, changed: () => void) {
    this.tools = tools;
    this.settingsOf = settingsOf;
    this.changed = changed;
    for (const { value } of tools.host.store.list(KEY)) {
      const one = value as Tried;
      if (lastOf(one) > Date.now() - KEEP) this.all.set(one.url, one);
      else tools.host.store.write({ [KEY + one.url]: undefined });
    }
  }

  // ---- The rules ----

  rulesOf = (repositoryId: string) => SafeRules.parse(this.tools.host.store.get(`rules:${repositoryId}`) ?? {});

  /** Whether these are other rules than those of now. */
  isOther = (repositoryId: string, change: Partial<SafeRules>) => JSON.stringify({ ...this.rulesOf(repositoryId), ...change }) !== JSON.stringify(this.rulesOf(repositoryId));

  setRules(repositoryId: string, change: Partial<SafeRules>) {
    if (!this.tools.host.repositories().some(({ id }) => id === repositoryId)) throw new ProblemError('not-trusted', 'You do not trust this folder.', 'Look at what it brings, and trust it first.');
    this.tools.host.store.write({ [`rules:${repositoryId}`]: { ...this.rulesOf(repositoryId), ...change } });
    this.tell(repositoryId);
  }

  // ---- What came in ----

  /** An agent begins with this commit. */
  began({ url, repositoryId, commit, into, base, files, facts }: { url: string; repositoryId: string; commit: string; into: string; base: string | null; files: ReadFile[] | null; facts: Facts }) {
    const known = this.all.get(url);
    const look: Look = { commit, into, base, at: Date.now(), said: null, files, accounts: null, facts, settledAt: null, hasActed: false, you: null };
    // Read again, it counts by what the agent says now.
    const before = (known?.looks ?? []).filter((one) => one.commit !== commit);
    this.put({ url, repositoryId, number: facts.number, title: facts.title, author: facts.author, state: 'open', looks: [...before, look].slice(-MOST_LOOKS), isAsked: false });
  }

  accounts = (url: string, commit: string, accounts: Accounts | null) => this.change(url, commit, (look) => ({ ...look, accounts }));

  said = (url: string, commit: string, said: NonNullable<Look['said']>) => this.change(url, commit, (look) => settled({ ...look, said }));

  private change(url: string, commit: string, change: (look: Look) => Look) {
    const one = this.all.get(url);
    if (one) this.put({ ...one, looks: one.looks.map((look) => (look.commit === commit ? change(look) : look)) });
  }

  private put(one: Tried) {
    if (JSON.stringify(this.all.get(one.url)) === JSON.stringify(one)) return;
    this.all.set(one.url, one);
    const { store } = this.tools.host;
    const old = this.of(one.repositoryId).sort((a, b) => lastOf(b) - lastOf(a)).filter((other, index) => other !== one && (index >= MOST || lastOf(other) < Date.now() - KEEP));
    for (const { url } of old) this.all.delete(url);
    store.write({ [KEY + one.url]: one, ...Object.fromEntries(old.map(({ url }) => [KEY + url, undefined])) });
    this.tell(one.repositoryId);
  }

  private of = (repositoryId: string) => [...this.all.values()].filter((one) => one.repositoryId === repositoryId);

  // ---- What GitHub says ----

  doing = () => null;

  seen(place: Place, pulls: Facts[]) {
    const { repositoryId, login } = place;
    for (const facts of pulls) {
      const one = this.all.get(facts.url);
      if (one?.repositoryId !== repositoryId || facts.asOf) continue;
      const { yours } = facts;
      const you = yours && (yours.is === 'approved' || yours.is === 'changes-asked') && !yours.isByItself ? yours.is : null;
      if (you === 'approved') this.approves(repositoryId, { login: facts.author.login, at: yours!.at, url: facts.url });
      this.put({ ...one, state: 'open', isAsked: false, title: facts.title, looks: one.looks.map((look) => {
        const isOfThis = yours?.commit === look.commit;
        const next = { ...look, hasActed: look.hasActed || isOfThis, you: (isOfThis && later(look.you, you)) || look.you };
        if (look.settledAt || facts.head !== look.commit || facts.base !== (look.into ?? facts.base)) return next;
        // What the user wrote themselves would be in the way of their own rules. The checks go on.
        return settled({ ...next, facts: next.hasActed ? { ...look.facts, checks: facts.checks, hasRun: facts.hasRun } : facts });
      }) });
    }
    if (!login || !this.settingsOf(repositoryId).isOn) return;
    for (const one of this.of(repositoryId)) {
      if (one.isAsked) this.askYours(place, login, one);
      const look = one.looks.at(-1)!;
      if (one.state === 'open' && look.said && !look.accounts) this.askAgain(place, one, look.commit);
    }
    this.askApproved(place, login);
  }

  gone({ repositoryId, login, ...place }: Place, { url }: Facts, state: 'merged' | 'closed') {
    const one = this.all.get(url);
    if (one?.repositoryId !== repositoryId) return;
    this.put({ ...one, state, isAsked: true });
    if (login) this.askYours({ repositoryId, login, ...place }, login, this.all.get(url)!);
  }

  /** The user can have said yes and merged it between two looks at the list. */
  private askYours({ at }: Place, login: string, { url, number }: Tried) {
    this.once(url, async () => {
      const answer = await this.tools.github.ask<{ repository: { pullRequest: { reviews: { nodes: ({ state: string; body: string; commit: { oid: string } | null } | null)[] } } | null } | null }>(at, TRIAL_QUESTIONS.yours, { owner: at.owner, name: at.name, number, me: login });
      const reviews = answer.repository?.pullRequest?.reviews.nodes ?? [];
      const now = this.all.get(url);
      if (!now?.isAsked) return;
      this.put({ ...now, isAsked: false, looks: now.looks.map((look) => {
        const of = reviews.filter((one) => one?.commit?.oid === look.commit && !isByItself(one.body)).map((one) => one!.state);
        return { ...look, you: of.includes('CHANGES_REQUESTED') ? 'changes-asked' : of.includes('APPROVED') ? later(look.you, 'approved') : look.you };
      }) });
    });
  }

  /** GitHub did not say it when the agent began. */
  private askAgain({ at }: Place, { url, number }: Tried, commit: string) {
    this.once(`accounts:${url}`, async () => {
      const accounts = await askAccounts(this.tools.github, at, number);
      if (!accounts) throw new ProblemError('github-unavailable', 'GitHub does not say who worked on this pull request.');
      this.accounts(url, commit, accounts);
    });
  }

  private askApproved({ repositoryId, at }: Place, login: string) {
    const { store } = this.tools.host;
    const key = `approved:${repositoryId}`;
    const before = store.get(key) as Approved | undefined;
    if (before?.login === login && before.at > Date.now() - SAME_PEOPLE) return;
    this.once(key, () => this.peopleNow({ repositoryId, at }, login).then(() => undefined));
  }

  /** Asks GitHub whose pull requests the user approved. */
  async peopleNow({ repositoryId, at }: Pick<Place, 'repositoryId' | 'at'>, login: string): Promise<Known> {
    const { store } = this.tools.host;
    const key = `approved:${repositoryId}`;
    const since = new Date(Date.now() - 2 * KEEP).toISOString().slice(0, 10); // One that the user approved long ago can have been judged a while ago.
    const { search } = await this.tools.github.ask<{ search: { nodes: ({ url?: string; author?: { login: string } | null; reviews?: { nodes: ({ submittedAt: string | null; body: string } | null)[] } } | null)[] } }>(at, TRIAL_QUESTIONS.approved, { text: `repo:${named(at)} is:pr -author:@me reviewed-by:@me updated:>=${since} sort:updated-desc`, me: login });
    const found = search.nodes.flatMap((one) => (one?.url && one.author ? (one.reviews?.nodes ?? []).flatMap((it) => (it?.submittedAt && !isByItself(it.body) ? [{ login: one.author!.login, at: Date.parse(it.submittedAt), url: one.url! }] : [])) : []));
    const now = store.get(key) as Approved | undefined;
    store.write({ [key]: { at: Date.now(), login, all: found.concat(now?.login === login ? now.all.filter(({ url, at: when }) => when > Date.now() - 2 * KEEP && !found.some((one) => one.url === url)) : []) } satisfies Approved });
    this.tell(repositoryId);
    return this.knownOf(repositoryId);
  }

  private approves(repositoryId: string, one: Known['approved'][number]) {
    const { store } = this.tools.host;
    const key = `approved:${repositoryId}`;
    const now = store.get(key) as Approved | undefined;
    if (!now || now.all.some(({ url, at }) => url === one.url && at === one.at)) return;
    store.write({ [key]: { ...now, all: [...now.all, one] } });
    this.tell(repositoryId);
  }

  /** One question at a time about the same, and after a fault not again for a while. */
  private once(key: string, ask: () => Promise<void>) {
    if (this.asking.has(key) || (this.askAt.get(key) ?? 0) > Date.now()) return;
    this.asking.add(key);
    this.tools.goOn(ask().then(() => void this.askAt.delete(key), (error: unknown) => {
      this.askAt.set(key, Date.now() + ONCE_MORE);
      if (!(error instanceof ProblemError)) throw error;
    }).finally(() => void this.asking.delete(key)));
  }

  // ---- For the window ----

  private knownOf(repositoryId: string): Known {
    const now = this.tools.host.store.get(`approved:${repositoryId}`) as Approved | undefined;
    return { login: now?.login ?? '', approved: now?.all ?? [] };
  }

  private verdicts(repositoryId: string) {
    const known = this.known.get(repositoryId) ?? tryOut(this.of(repositoryId), this.rulesOf(repositoryId), this.knownOf(repositoryId));
    this.known.set(repositoryId, known);
    return known;
  }

  /** What is in the way of approving the commit that is there now. Null when no agent is done with it, or the user does not want to hear it. */
  stopsOf = (facts: Facts, repositoryId: string): Stop[] | null => {
    const { url, head, base, yours } = facts;
    const settings = this.settingsOf(repositoryId);
    if (!settings.isOn || settings.approve === 'never') return null;
    const look = this.lookAt(url, head, base);
    if (!look?.said) return null;
    if (settings.approve === 'try') return this.verdicts(repositoryId).get(url)?.each.get(head) ?? null;
    // Here it is no trial any more: what counts is how it is now, and how many Puffin really approved.
    const rules = this.rulesOf(repositoryId);
    const stops = judge({ ...look, facts, at: Date.now() }, rules, this.knownOf(repositoryId));
    return stops.length || (yours?.isByItself && yours.commit === head) || approvedToday(this.tools.out, url) < rules.perDay ? stops : [dayIsFull(rules)];
  };

  /** What an agent said of this commit as it goes into this branch, and what the rules need to know of it. */
  lookAt = (url: string, commit: string, into: string) => this.all.get(url)?.looks.find((look) => look.commit === commit && (look.into ?? into) === into);

  /** Asked again right before an approval, so that the list says the same as what stopped it. */
  renewed = (url: string, commit: string, { files, accounts }: Pick<Look, 'files' | 'accounts'>) => this.change(url, commit, (look) => ({ ...look, files, accounts }));

  follow(repositoryId: string, send: (value: Value) => void) {
    const one = { repositoryId, told: '', send };
    this.followers.add(one);
    this.tellOne(one);
    return () => void this.followers.delete(one);
  }

  private tell(repositoryId: string) {
    this.known.delete(repositoryId);
    for (const one of this.followers) if (one.repositoryId === repositoryId) this.tellOne(one);
    this.changed();
  }

  private tellOne(one: { repositoryId: string; told: string; send: (value: Value) => void }) {
    const rules = this.rulesOf(one.repositoryId);
    const all = this.of(one.repositoryId);
    const value = { ...summed(all, rules, this.knownOf(one.repositoryId), this.verdicts(one.repositoryId)), today: all[0] ? approvedToday(this.tools.out, all[0].url) : 0 };
    const text = JSON.stringify(value);
    if (text === one.told) return;
    one.told = text;
    one.send(value);
  }
}

/** How many Puffin approved by itself in this repository on the user's own day, and in the last 24 hours, so that another clock or time zone gives no room. Those that are on their way count. */
export function approvedToday(out: Outward, url: string): number {
  const repository = url.slice(0, url.lastIndexOf('/') + 1).toLowerCase();
  const [today, since] = [new Date().toDateString(), Date.now() - 24 * 60 * 60_000];
  return out.sent('approve', (one) => one.toLowerCase().startsWith(repository)).filter(({ at, isByHand }) => !isByHand && (at > since || new Date(at).toDateString() === today)).length;
}

const lastOf = ({ looks }: Tried) => looks.at(-1)!.at;
const settled = (look: Look): Look => (look.settledAt === null && isSettled(look) ? { ...look, settledAt: Date.now() } : look);
/** Asking for changes stays what it was, also when the user says yes to it after a talk. */
const later = (before: Look['you'], now: Look['you']) => (before === 'changes-asked' ? before : now);

export function summed(all: Tried[], rules: SafeRules, known: Known, verdicts = tryOut(all, rules, known)): Value {
  // One where the agent is not done yet is no part of it.
  const pulls = all.filter(({ looks }) => looks.some(({ said }) => said)).map(({ url, number, title, author, state }) => {
    const { look, stops, is } = verdicts.get(url)!;
    const { files, facts: { repository }, said, you, at, commit } = look;
    return {
      source: { kind: 'pull-request' as const, url, repository, number, title }, author, state, commit, at, lines: linesOf(files ?? []), files: files?.length ?? null, kinds: kindsOf(files ?? []), comments: said?.comments ?? 0,
      is, stops, you, neverPath: is === 'missed' ? repairOf(files) : null,
    };
  }).sort((a, b) => b.at - a.at);
  const count = (...some: Verdict['is'][]) => pulls.filter(({ is }) => some.includes(is)).length;
  const counts = { all: pulls.length, would: count('missed', 'agreed', 'alone'), agreed: count('agreed'), missed: count('missed') };
  const same = (login: string) => login.toLowerCase();
  const authors = new Map([...known.approved, ...all.map(({ author }) => author)].map(({ login }) => [same(login), login]));
  const people = rules.people ?? [...authors.values()].filter((login) => isKnown(known, login, Date.now(), ''));
  const counted = new Set(people.map(same));
  return {
    rules, people, others: [...authors].filter(([key]) => !counted.has(key)).map(([, login]) => login), since: pulls.at(-1)?.at ?? null,
    counts, isProven: counts.agreed >= PROVEN && counts.missed === 0,
    hasNoChecks: all.length > 0 && all.every(({ looks }) => looks.every(({ facts }) => facts.checks === 'none')), pulls,
  };
}
