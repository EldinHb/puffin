import { ProblemError, toProblem } from '../../protocol/index.ts';
import type { Place, Worker } from './all-pulls.ts';
import type { PullSettings, WentBack } from './contract.ts';
import { named, type Address } from './github.ts';
import type { Others } from './others.ts';
import { IsPaused, Unsure } from './outward.ts';
import { askNow, byItselfMark, type Facts } from './pull-facts.ts';
import { askAccounts } from './read-facts.ts';
import type { Reviews } from './review.ts';
import { judge, kindsOf, linesOf, NAMES } from './rules.ts';
import { listed, OneByOne, type Tools } from './shared.ts';
import { approvedToday, type Trial } from './trial.ts';

// Approving by itself, for a project where the user turned that on: exactly one commit, that an agent read, and
// for which all rules hold when everything is asked again right before. In doubt nothing goes out, and the pull
// request stays with the user. When somebody does not agree with an approval, it goes back to the trial.

const KEY = 'approved-one:';
const KEEP = 90 * 24 * 60 * 60_000;
/** While nothing about it is different, it is not judged anew before this. */
const NOT_BEFORE = 10 * 60_000;

export const APPROVAL_QUESTIONS = {
  dismissed: `query Dismissed($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { timelineItems(last: 50, itemTypes: [REVIEW_DISMISSED_EVENT]) { nodes { ... on ReviewDismissedEvent { actor { login } pullRequestCommit { commit { oid } } review { body } } } } } } }`,
  lately: `query Lately($owner: String!, $name: String!, $since: GitTimestamp!, $after: String) { repository(owner: $owner, name: $name) { defaultBranchRef { target { ... on Commit { history(first: 100, since: $since, after: $after) { pageInfo { hasNextPage endCursor } nodes { message } } } } } } }`,
};

interface Dismissed {
  repository: { pullRequest: { timelineItems: { nodes: ({ actor: { login: string } | null; /** The one that made it out of date, where GitHub took it back by itself. */ pullRequestCommit: { commit: { oid: string } } | null; review: { body: string } | null } | null)[] } } | null } | null;
}
interface History {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: ({ message: string } | null)[];
}
interface Lately {
  repository: { defaultBranchRef: { target: { history?: History } | null } | null } | null;
}
/** Of a hundred commits each, after a long time without a look. */
const MOST_PAGES = 20;

/** One that Puffin approved by itself, for as long as somebody can disagree with that. */
interface Approved {
  url: string;
  repositoryId: string;
  number: number;
  title: string;
  repository: string;
  commit: string;
  at: number;
  /** "told": somebody did not agree, and that was taken into account. */
  state: 'open' | 'gone' | 'merged' | 'told';
  /** What it became in the default branch. */
  merged: string | null;
  /** Up to when that branch was looked at. */
  lookedAt: number;
}

interface Lists {
  settingsOf(repositoryId: string): PullSettings;
  find(url: string): { place: Place; facts: Facts } | undefined;
  goBack(repositoryId: string, why: WentBack): void;
  lookNow(): void;
}

export class Approvals implements Worker {
  private readonly queue: OneByOne;
  /** What was judged last, so that the same is not asked each minute. */
  private readonly judged = new Map<string, { of: string; at: number }>();
  private readonly looking = new Set<string>();
  /** Those that are open and not in the list, and when GitHub said so. */
  private readonly farAt = new Map<string, number>();
  /** Of which it was asked who took the approval back. */
  private readonly asked = new Set<string>();
  private readonly tools: Tools;
  private readonly reviews: Reviews;
  private readonly others: () => Others;
  private readonly trial: Trial;
  private readonly list: () => Lists;
  private hasStopped = false;

  constructor(tools: Tools, reviews: Reviews, others: () => Others, trial: Trial, list: () => Lists) {
    this.tools = tools;
    this.reviews = reviews;
    this.others = others;
    this.trial = trial;
    this.list = list;
    this.queue = new OneByOne(tools);
    for (const one of this.all()) if (one.at < Date.now() - KEEP) this.forget(one.url);
  }

  stop() {
    this.hasStopped = true;
  }

  doing = () => null;

  private all = () => this.tools.host.store.list(KEY).map(({ value }) => value as Approved);
  private put = (one: Approved) => this.tools.host.store.write({ [KEY + one.url]: one });
  /** What somebody did not agree with stays that way, also when that was heard in the meantime. */
  private change(one: Approved, more: Partial<Approved>): boolean {
    const now = this.tools.host.store.get(KEY + one.url) as Approved | undefined;
    if (now?.commit !== one.commit || now.state === 'told') return false;
    this.put({ ...now, ...more });
    return true;
  }
  private forget = (url: string) => this.tools.host.store.write({ [KEY + url]: undefined });
  private isOn = (repositoryId: string) => {
    const { isOn, reviews, approve } = this.list().settingsOf(repositoryId);
    return !this.hasStopped && isOn && reviews !== 'nothing' && approve === 'by-itself';
  };

  // ---- Approving ----

  seen(place: Place, pulls: Facts[]) {
    for (const facts of pulls) if (!facts.isMine && !facts.asOf) this.known(place, facts);
    for (const { url, isMine } of pulls) if (!isMine) this.look(url);
    this.after(place);
  }

  /** The agent is done with it, or something at GitHub is different. */
  look(url: string) {
    const found = this.list().find(url);
    if (!found) return;
    const { place: { repositoryId }, facts } = found;
    if (!this.isOn(repositoryId) || this.tools.out.isPaused() || facts.asOf || facts.yours?.commit === facts.head) return;
    if (!this.others().cardOf(facts) || this.trial.stopsOf(facts, repositoryId)?.length !== 0) return;
    const of = JSON.stringify([facts, this.trial.rulesOf(repositoryId), new Date().toDateString()]);
    const last = this.judged.get(url);
    if (last?.of === of && last.at > Date.now() - NOT_BEFORE) return;
    this.judged.set(url, { of, at: Date.now() });
    this.queue.add(url, () => this.approve(url).catch((error: unknown) => {
      if (error instanceof IsPaused) this.judged.delete(url);
      else if (!(error instanceof ProblemError || error instanceof Unsure)) throw error;
      // Not known, so it does not hold. Its card has the reason, and the user can approve it there.
      else this.tellOf(facts, error instanceof Unsure ? new ProblemError('github-unavailable', 'It is not sure whether GitHub took the approval of Puffin.', 'Look at the pull request on GitHub.') : error);
    }));
  }

  private tellOf(facts: Facts, error: ProblemError) {
    const card = this.others().cardOf(facts);
    if (card) this.tools.host.chats.changeItem(card.id, { problem: toProblem(error) });
  }

  private async approve(url: string) {
    const found = this.list().find(url);
    if (!found) return;
    const { place: { repositoryId, at }, facts: { head, number, base } } = found;
    const card = this.others().cardOf(found.facts);
    const look = this.trial.lookAt(url, head, base);
    const { login } = found.place;
    if (!card || !look?.said || look.into !== base || !login || !this.isOn(repositoryId)) return;
    const { github, out } = this.tools;
    const rules = this.trial.rulesOf(repositoryId);
    const brings = await this.reviews.filesNow({ repositoryId, number, into: base, commit: head });
    // The same commit brings something else when it left its branch at another place. Nobody read that.
    if (!brings || brings.base !== look.base) {
      this.others().readAgain(url);
      this.judged.delete(url); // GitHub shows nothing else after it.
      return this.list().lookNow();
    }
    const { files } = brings;
    const accounts = await askAccounts(github, at, number);
    const known = await this.trial.peopleNow({ repositoryId, at }, login);
    this.trial.renewed(url, head, { files, accounts });
    // The last question of all, so that nothing is older than this when it goes.
    const now = await askNow(github, at, number);
    const { facts } = now;
    if (now.state !== 'OPEN' || now.login !== login || known.login !== login || facts.head !== head || facts.base !== base || facts.yours?.commit === head) return this.list().lookNow();
    if (judge({ ...look, files, accounts, facts, at: Date.now() }, rules, known).length || !files) return this.list().lookNow();
    const same = JSON.stringify(rules);
    const lines = linesOf(files);
    await this.reviews.approveByItself({
      chatId: card.chatId, turnId: card.turnId, itemId: card.id, url, number, commit: head, at,
      facts: [`${lines} ${lines === 1 ? 'line' : 'lines'}, only ${listed(kindsOf(files).map((kind) => NAMES[kind]))}.`, 'The agent read all of it and found nothing.', 'All checks passed on this commit.', 'Everybody who worked on it is somebody whose pull requests may be approved.', `It went out as ${login}.`],
      may: () => this.isOn(repositoryId) && this.others().cardOf({ url, head, base }) !== null && JSON.stringify(this.trial.rulesOf(repositoryId)) === same && approvedToday(out, url) < rules.perDay,
    });
    this.wasApproved(repositoryId, facts, head);
    this.list().lookNow();
  }

  private wasApproved(repositoryId: string, { url, number, title, repository }: Facts, commit: string, at = Date.now()) {
    this.put({ url, repositoryId, number, title, repository, commit, at, state: 'open', merged: null, lookedAt: at });
  }

  /** GitHub shows an approval of Puffin of which nothing is written down, because the engine ended just then. */
  private known({ repositoryId }: Place, facts: Facts) {
    const { url, yours, head } = facts;
    if (!yours?.isByItself || !yours.commit) return;
    const before = this.tools.host.store.get(KEY + url) as Approved | undefined;
    if (before?.commit !== yours.commit && yours.at > Date.now() - KEEP) this.wasApproved(repositoryId, facts, yours.commit, yours.at);
    if (yours.commit !== head) return;
    this.tools.out.arrived(`approve:${url}:${head}`, yours.url, { url: yours.url });
    const card = this.others().cardOf(facts);
    if (card) this.tools.host.chats.changeItem(card.id, { posted: { url: yours.url, comments: [] }, problem: null, state: 'done' });
  }

  // ---- Somebody does not agree ----

  /** The user chose other rules, and said yes to those of before. */
  rulesChanged(repositoryId: string) {
    if (this.list().settingsOf(repositoryId).approve === 'by-itself') this.list().goBack(repositoryId, { is: 'rules', who: null, source: null, at: Date.now() });
  }

  gone({ repositoryId }: Place, { url }: Facts) {
    const one = this.tools.host.store.get(KEY + url) as Approved | undefined;
    // Somebody can have said no right before.
    if (one?.repositoryId === repositoryId && one.state !== 'told') this.put({ ...one, state: 'gone' });
  }

  private after(place: Place) {
    const { repositoryId } = place;
    const mine = () => this.all().filter((one) => one.repositoryId === repositoryId);
    for (const one of mine()) {
      if (one.state !== 'open') continue;
      const facts = this.list().find(one.url)?.facts;
      if (facts && !facts.asOf) this.heard(one, facts, place);
      // It was merged or closed while Puffin was off, or it is further down than Puffin reads.
      else if ((this.farAt.get(one.url) ?? 0) <= Date.now() - NOT_BEFORE) this.change(one, { state: 'gone' });
    }
    if (!mine().some(({ state }) => state === 'gone' || state === 'merged') || this.looking.has(repositoryId)) return;
    this.looking.add(repositoryId);
    this.tools.goOn(this.lookAfter(place).catch((error: unknown) => {
      if (!(error instanceof ProblemError)) throw error; // The next look asks again.
    }).finally(() => void this.looking.delete(repositoryId)));
  }

  /** Whether somebody said no. It was after the approval, because with a no there is none. */
  private heard(one: Approved, { verdicts, hasMoreVerdicts, yours, title }: Facts, { at, login }: Pick<Place, 'at' | 'login'>): boolean {
    const no = verdicts.find(({ isYes }) => !isYes);
    if (no) this.back({ ...one, title }, 'changes-asked', no.login);
    // After a later comment of the user, the approval itself is only there with what everybody said last.
    const isBack = yours?.isByItself ? yours.is === 'dismissed' : yours !== null && yours.at > one.at && !hasMoreVerdicts && !verdicts.some((it) => it.login === login);
    if (!no && isBack) this.tools.goOn(this.askBack({ ...one, title }, at, yours!.isByItself));
    return no !== undefined;
  }

  /** Who took the approval back. A repository can let GitHub do that at each new commit, and then nobody disagreed. */
  private async askBack(one: Approved, at: Address, isSure: boolean) {
    const key = `${one.url} ${one.commit} ${isSure}`;
    if (this.asked.has(key)) return;
    this.asked.add(key);
    try {
      const { repository } = await this.tools.github.ask<Dismissed>(at, APPROVAL_QUESTIONS.dismissed, { owner: at.owner, name: at.name, number: one.number });
      const event = repository?.pullRequest?.timelineItems.nodes.find((it) => it?.review?.body.includes(byItselfMark(one.commit)));
      if (event?.pullRequestCommit) this.change(one, { state: 'told' });
      else if (event || isSure) this.back(one, 'dismissed', event?.actor?.login ?? null);
    } catch (error) {
      if (!(error instanceof ProblemError)) throw error;
      // Not known, so it counts as a no.
      if (isSure) this.back(one, 'dismissed', null);
      else this.asked.delete(key);
    }
  }

  private async lookAfter({ repositoryId, at, login }: Place) {
    const { github } = this.tools;
    for (const one of this.all().filter((it) => it.repositoryId === repositoryId && it.state === 'gone')) {
      const { state, facts, merged } = await askNow(github, at, one.number);
      if (this.heard(one, facts, { at, login })) continue;
      if (state === 'OPEN') this.farAt.set(one.url, Date.now());
      if (state === 'CLOSED') this.forget(one.url);
      else this.change(one, { state: state === 'MERGED' ? 'merged' : 'open', merged, lookedAt: one.at });
    }
    const some = this.all().filter((it) => it.repositoryId === repositoryId && it.state === 'merged');
    if (!some.length) return;
    // A commit has the time of the computer on which it was made.
    const since = new Date(Math.min(...some.map(({ lookedAt }) => lookedAt)) - 60 * 60_000).toISOString();
    const begun = Date.now();
    const messages: string[] = [];
    let isWhole = false;
    for (let after: string | null = null, page = 0; page < MOST_PAGES; page++) {
      const lately: Lately = await github.ask<Lately>(at, APPROVAL_QUESTIONS.lately, { owner: at.owner, name: at.name, since, after });
      const history: History | undefined = lately.repository?.defaultBranchRef?.target?.history;
      if (!history) throw new ProblemError('github-unavailable', 'GitHub does not say what came into the default branch.');
      messages.push(...history.nodes.flatMap((it) => it?.message ?? []));
      if (!history.pageInfo.hasNextPage) {
        isWhole = true;
        break;
      }
      after = history.pageInfo.endCursor;
    }
    for (const one of some) {
      if (messages.some((message) => takesBack(message, one, at))) this.back(one, 'reverted', null);
      else if (!isWhole) this.back(one, 'not-read', null);
      else this.change(one, { lookedAt: begun });
    }
  }

  /** Once for each approval. Without approving by itself there is nothing to stop. */
  private back(one: Approved, is: 'changes-asked' | 'dismissed' | 'reverted' | 'not-read', who: string | null) {
    const { url, repository, number, title, repositoryId } = one;
    if (!this.change(one, { state: 'told' })) return;
    if (this.list().settingsOf(repositoryId).approve === 'by-itself') this.list().goBack(repositoryId, { is, who, source: { kind: 'pull-request', url, repository, number, title }, at: Date.now() });
  }
}

/** As GitHub's own button and `git revert` write it. Words of others can only stop Puffin here, and never let it go on. */
export function takesBack(message: string, { number, title, merged, commit }: Pick<Approved, 'number' | 'title' | 'merged' | 'commit'>, at: Address): boolean {
  const text = message.toLowerCase();
  if (!/\brevert/.test(text)) return false;
  return [merged, commit].some((one) => one !== null && text.includes(one.toLowerCase())) || new RegExp(`\\breverts?\\s+(${named(at).toLowerCase().replace(/[.+]/g, '\\$&')})?#${number}\\b`).test(text) || ['"', ` (#${number})"`].some((end) => text.startsWith(`revert "${title.toLowerCase()}${end}`));
}
