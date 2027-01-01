import { existsSync, readFileSync } from 'node:fs';
import type { CallParams, Host } from '../../plugin-api/index.ts';
import { ProblemError, type Problem, type ReviewItem, type WatchItem } from '../../protocol/index.ts';
import { Followers } from '../followers.ts';
import { asKept, type AutoMerge, type EndedPull, Merge, MOST_ROUNDS, settingsIn, type PullSettings, type Side, type Standing, type WaitsFor, type Way, WentBack, PullsForAll, type AnyPull, type Chosen, type git as contract, type Own, type PullPlace, type Watch } from './contract.ts';
import { fakeTrial } from './fake-trial.ts';
import { Otherwise } from './outward.ts';
import { asReviewed, backOf, waitOf, type PullStatus } from './pull-status.ts';
import { askAboutKeys } from './sensitive.ts';
import { lookAgain, projectOf } from './shared.ts';

/** While a file with this name is in the data folder, there is no connection, or GitHub takes no more questions. */
const OFFLINE = 'github-offline';
const LIMIT = 'github-limit';
/** While a file with this name is in the data folder, the first thread of each has one reply more. */
export const REPLIED = 'github-replied';
/** The same for a repository whose rules do not allow a merge, for somebody who asks for changes in what Puffin approved, and for a newer commit in it. */
const PROTECTED = 'github-protected';
/** While a file with this name is in the data folder, a comment is open in one that GitHub would merge all the same. */
const OPEN = 'github-open-comment';
const DISAGREES = 'github-disagrees';
/** It can have what happened in it, such as "dismissed". */
function disagreement(): Pick<WentBack, 'is' | 'who'> {
  const is = WentBack.shape.is.catch('changes-asked').parse(readFileSync(DISAGREES, 'utf8').trim());
  return { is, who: is === 'changes-asked' || is === 'dismissed' ? 'ravi' : null };
}
const NEWER = 'github-newer';
/** What one of others has now. */
export const headOf = (number: number) => `${number}${existsSync(NEWER) ? 'ca5cade' : 'c0ffee'}`;
/** What of the merge is something else now, as JSON. */
const MOVED = 'github-moved';
/** While a file with this name is in the data folder, somebody approved number 52 with words that can ask for something. With agents on, an answer waits for a yes there, and the merge is offered beside it. */
export const WORDS = 'github-approved-words';
/** While a file with this name is in the data folder, somebody turned on auto merge for number 37 on the website. */
const AUTO = 'github-auto-merge';
/** While a file with this name is in the data folder, the repository removes the branch on GitHub by itself after a merge. */
const DELETES = 'github-deletes-branch';
/** While a file with this name is in the data folder, GitHub allows no merge of number 36, for the reason in it: a `not` of `Standing`, such as "behind" or "draft". */
const NOT = 'github-merge-not';
const WHY_NOT: Record<NonNullable<Standing['not']>, string> = {
  draft: 'It is still a draft.', clash: 'It clashes with the branch that it goes into.', behind: 'Its branch has to have the newest commits first.', rules: 'The rules of the repository do not allow it yet.',
  'needs-queue': 'This branch has a merge queue. Add it to that on GitHub.', 'in-queue': 'GitHub merges it by itself.', 'no-right': 'The repository does not allow you to merge it.', 'no-way': 'The repository does not allow you to merge it.', unknown: 'GitHub does not say yet that it can be merged.',
};
const WAYS: Way[] = ['squash', 'merge', 'rebase'];
const BOTH: WaitsFor = { approval: true, checks: true };
const CLOSED: Side = { is: 'stays', why: 'It was closed without being merged, so Puffin left its branches as they are.', canRemove: false };
const GONE: Side = { is: 'removed', why: null, canRemove: false };
const stays = (why: string | null, canRemove: boolean): Side => ({ is: 'stays', why, canRemove });
/** In a chat with "ended pulls" in its title: each way in which a side of one that ended can be. */
const ENDED: [number: number, state: 'merged' | 'closed', there: Side, here: Side][] = [
  [61, 'merged', GONE, stays('It is open in your folder. Switch to another branch first.', true)],
  [62, 'merged', { is: 'going', why: 'Waits while pull requests are paused.', canRemove: true }, { is: 'going', why: null, canRemove: false }],
  [63, 'merged', { is: 'unknown', why: 'GitHub did not answer.', canRemove: true }, { is: 'none', why: null, canRemove: false }],
  [64, 'merged', stays('work-64 has other commits on origin than those that were merged, so it stays there.', false), stays(null, true)],
  [65, 'closed', CLOSED, CLOSED],
];
const HOUR = 60 * 60 * 1000;

type Given = Pick<AnyPull, 'source' | 'author' | 'isMine' | 'isDraft'> & { status: PullStatus; checks?: AnyPull['checks']; review?: AnyPull['review']; before?: AnyPull['before']; asOf?: number };

/** Plays the list of all pull requests: every status once, and what the calls change. */
export function fakePulls({ host, me, list, problem, watchOf, reviewOf, cardOf, saidIn, begin, dropCard }: {
  host: Host; me: string; list: () => Given[]; problem: () => Problem | null; watchOf: (url: string) => (Watch & { workId?: string; isMerged?: boolean; isLeft?: boolean }) | undefined; cardOf: (url: string) => WatchItem | undefined;
  /** The review that the user began, while it is written or waits. */
  reviewOf: (number: number) => { chatId: string; commit: string; item: ReviewItem | null } | null;
  /** Who wrote what is open there. */
  saidIn: (number: number) => string[];
  /** An agent works on what is there now. */
  begin: (url: string, repositoryId: string, asksFirst: boolean) => void;
  /** It is merged, so nobody has to answer. */
  dropCard: (url: string) => void;
}) {
  const settingsOf = (repositoryId: string) => settingsIn(host.store.get(`pulls:${repositoryId}`));
  const trial = fakeTrial(host, me);
  const backIn = (repositoryId: string) => WentBack.nullable().parse(host.store.get(`back:${repositoryId}`) ?? null);
  const isPaused = () => host.store.get('pulls-paused') === true;
  const own = new Map<string, { does?: Own; agent?: Chosen | null }>();
  const taken = new Map<string, boolean>();
  const reviewed = new Map<string, PullStatus>();
  const merged = new Map<string, PullStatus>();
  /** Null: turned off. */
  const auto = new Map<string, (Pick<AutoMerge, 'by' | 'who'> & { way?: Way; waitsFor?: WaitsFor }) | null>();
  /** Where the user chose that the branch goes after the merge. */
  const removes = new Set<string>();
  /** Where it is gone, by address and side. */
  const removed = new Set<string>();
  const removeBoth = (url: string) => void removed.add(`${url} there`).add(`${url} here`);
  /** Where the user made it ready for review, or updated its branch. */
  const mended = new Set<string>();
  const leftReady = new Set<string>();
  const approved = new Set<string>();
  const solved = new Map<string, boolean>();
  const began = Date.now();
  const sent = new Map<string, { threadId: string; text: string; at: number }>();

  const wrong = (): PullPlace['wrong'] => {
    const signedOut = problem();
    if (signedOut) return { is: 'signed-out', until: null, problem: signedOut };
    if (existsSync(OFFLINE)) return { is: 'offline', until: null, problem: { code: 'github-unavailable', message: 'GitHub did not answer.', fix: 'Look whether you are online, then try again.' } };
    if (existsSync(LIMIT)) return { is: 'limit', until: Date.now() + 40 * 60_000, problem: { code: 'github-unavailable', message: 'GitHub wants fewer questions from your account for now.', fix: 'Wait a few minutes, then try again.' } };
    return null;
  };
  const BLOCKED = 'The rules of the repository do not allow it yet.';
  const notOf = ({ number, url }: { number: number; url?: string }): Standing['not'] => {
    const word = number === 36 && !(url && mended.has(url)) && existsSync(NOT) ? readFileSync(NOT, 'utf8').trim() : '';
    return Object.hasOwn(WHY_NOT, word) ? (word as Standing['not']) : number === 48 ? 'no-right' : existsSync(PROTECTED) ? 'rules' : null;
  };
  const stopsOf = (one: { number: number; url?: string }): Merge['stops'] => {
    const not = one.number === 48 ? null : notOf(one);
    return not ? [{ rule: 'allowed', why: not === 'rules' ? BLOCKED : WHY_NOT[not], about: null }] : existsSync(OPEN) ? [{ rule: 'comments', why: 'A comment is still open.', about: null, isForUser: true }] : [];
  };
  const mergeOf = (one: { number: number; url?: string }) => ({ commit: `${one.number}c0ffee`, base: 'main', way: 'squash' as Way, ways: WAYS, approvedBy: ['noor'], ...(one.number === 36 && existsSync(MOVED) && (JSON.parse(readFileSync(MOVED, 'utf8')) as Partial<Merge>)), stops: stopsOf(one) });
  const afterOf = (url: string, number: number) => {
    const not = number === 48 ? 'Its branch is in another repository, so Puffin does not remove it.' : null;
    return { removes: not === null && removes.has(url), byGitHub: existsSync(DELETES), not };
  };
  /** It is merged now, so the branch goes when the user chose that. */
  const landed = (url: string) => {
    if (removes.has(url) && !isPaused()) removeBoth(url);
  };
  /** What an agent does by itself needs it to be on. */
  const statusOf = ({ source: { url, number }, isMine, status, review: said }: Given, { isOn, approve }: PullSettings): PullStatus => {
    const watch = watchOf(url);
    const card = cardOf(url);
    if (merged.has(url)) return merged.get(url)!;
    if (notOf({ number, url }) === 'draft') return { is: 'draft' };
    if (watch?.state === 'working') return { is: 'works', comments: saidIn(number).length, who: [...new Set(saidIn(number))], checks: 0, round: watch.rounds, of: MOST_ROUNDS };
    if (watch?.state === 'sending') return { is: 'sends' };
    if (watch?.state === 'needs-you' && card) return card.why === 'ready' ? { is: 'ready' } : card.why === 'left' ? { is: 'left', who: card.comments.map(({ author }) => author) } : { is: 'stopped', why: card.why };
    if (watch?.isMerged) return { is: 'merged' };
    if (watch?.workId && watch.state === 'watching') return watch.isLeft ? { is: 'comments', comments: saidIn(number).length } : said === 'approved' ? { is: leftReady.has(url) ? 'left-ready' : 'to-merge' } : { is: 'waits-review', who: ['noor'] };
    if (taken.get(url)) return { is: isPaused() ? 'paused' : 'turn' };
    const played = reviewed.get(url) ?? status;
    const review = reviewOf(number);
    if (review) return review.item ? asReviewed(review.item) : { is: 'reviews' };
    if (played.is === 'to-merge' && leftReady.has(url)) return { is: 'left-ready' };
    // Of number 39, where nothing was found.
    if (played.is === 'reviewed' && !played.comments && isOn && approve === 'by-itself' && (!isPaused() || approved.has(url))) return existsSync(NEWER) ? { is: 'changed-after' } : { is: 'approved', at: began };
    const isAtWork = ['works', 'reviews', 'turn', 'agent-limit'].includes(played.is);
    // Who is at work finishes first.
    if (played.is === 'turn' && isPaused()) return { is: 'paused' };
    if (isOn || reviewed.has(url)) return played;
    if (isMine) return isAtWork || number === 43 || played.is === 'left' || played.is === 'ready' ? { is: 'comments', comments: 2 } : played;
    return isAtWork || played.is === 'reviewed' || played.is === 'changed-often' ? { is: 'asks-review' } : played;
  };
  /** Beside a card of the agent, GitHub would merge one that is approved all the same. */
  const mergeNow = (one: Given, settings: PullSettings): Merge | undefined => {
    const { is } = statusOf(one, settings);
    const merge = Merge.parse(mergeOf(one.source));
    if (is === 'to-merge' || is === 'left-ready') return merge;
    return one.isMine && one.review === 'approved' && is === 'ready' ? { ...merge, stops: [{ rule: 'agent', why: 'The answer of the agent waits for your yes.', about: null, isForUser: true }, ...merge.stops] } : undefined;
  };
  /** Number 37 waits for its checks, so GitHub can do it. In number 48 the user may not merge, and in number 36 nothing is in the way any more. The others are for Puffin. */
  const autoOf = (one: Given, settings: PullSettings): AutoMerge => {
    const { number, url } = one.source;
    const { commit, base, way, ways } = mergeOf(one.source);
    const can: AutoMerge['can'] = number === 37 ? ['github', 'puffin'] : ['puffin'];
    const about = { commit, base, ways, can, removes: afterOf(url, number).removes, who: null, not: null };
    const on = auto.get(url) ?? (number === 37 && existsSync(AUTO) && !auto.has(url) ? { by: 'github' as const, who: 'kim' } : null);
    // With agents on and merging by itself, Puffin does it anyway, until the user turns it off for this one.
    const isByProject = settings.isOn && settings.merge === 'by-itself' && !auto.has(url) && !leftReady.has(url);
    if (on) return { ...about, way: on.way ?? way, ...(on.by === 'github' && { ways: [on.way ?? way], can: ['github'] }), isOn: true, by: on.by, who: on.who, waitsFor: on.waitsFor ?? BOTH };
    if (isByProject) return { ...about, way, isOn: true, by: 'puffin', waitsFor: BOTH };
    const not = number === 48 ? 'The repository does not allow you to merge it.' : mergeNow(one, settings)?.stops.length === 0 ? 'Nothing is in the way, so you can merge it now.' : null;
    return { ...about, way, isOn: false, by: can[0]!, waitsFor: BOTH, not };
  };
  const standingOf = (one: Given): Standing => {
    const { commit, base } = mergeOf(one.source);
    return { commit, base, not: notOf(one.source), approvedBy: one.review === 'approved' ? ['noor'] : [], earlierBy: one.review === 'approved' ? [] : ['ravi'], needsReview: true, onlyBot: false };
  };
  const countsOf = (checks: AnyPull['checks']) => ({ passed: checks === 'running' ? 8 : checks === 'failed' ? 11 : checks === 'none' ? 0 : 12, running: checks === 'running' ? 4 : 0, failed: checks === 'failed' ? 1 : 0 });
  /** What ended of this chat: of the list what was merged, and in a chat for that each way in which a side can be. */
  const endedIn = (chatId: string): { pulls: EndedPull[] } => {
    const chat = host.chats.get(chatId);
    const repositoryId = host.repositories()[0]?.id;
    if (!chat || !repositoryId) return { pulls: [] };
    const urls = new Set(chat.repositories.flatMap(({ branches }) => (branches ?? []).flatMap(({ pull }) => (pull ? [pull.url] : []))));
    const ofList = list().flatMap(({ source }): EndedPull[] => {
      const { url, number } = source;
      const state = merged.get(url);
      if (state?.is !== 'merged' || (!urls.has(url) && watchOf(url)?.chatId !== chatId)) return [];
      const side = (where: 'here' | 'there'): Side => (removed.has(`${url} ${where}`) ? GONE : removes.has(url) ? { is: 'going', why: 'Waits while pull requests are paused.', canRemove: true } : stays(null, true));
      return [{ source, repositoryId, state: 'merged', at: state.at ?? began, by: me, byPuffin: true, commit: `${number}ba5e`, base: 'main', branch: `work-${number}`, there: existsSync(DELETES) ? GONE : side('there'), here: side('here') }];
    });
    const played = !chat.title.toLowerCase().includes('ended pulls') ? [] : ENDED.map(([number, state, there, here]): EndedPull => {
      const url = `https://github.com/garden/greenhouse/pull/${number}`;
      const gone = (where: 'here' | 'there', side: Side) => (removed.has(`${url} ${where}`) && side.canRemove ? GONE : side);
      return { source: { kind: 'pull-request', url, repository: 'garden/greenhouse', number, title: `Plant bed ${number}` }, repositoryId, state, at: began - (number - 60) * HOUR, by: state === 'merged' ? 'noor' : null, byPuffin: number === 61, commit: state === 'merged' ? `${number}ba5e` : null, base: 'main', branch: `work-${number}`, there: gone('there', there), here: gone('here', here) };
    });
    return { pulls: [...ofList, ...played] };
  };
  const value = () => {
    const repositories = host.repositories().slice(0, 1);
    const bad = wrong();
    return {
      isPaused: isPaused(),
      forAll: PullsForAll.parse(host.store.get('pulls-for-all') ?? {}),
      places: repositories.map(({ id }): PullPlace => ({ repositoryId: id, repository: 'garden/greenhouse', login: bad?.is === 'signed-out' ? null : me, settings: settingsOf(id), alsoFrom: [], wentBack: backIn(id), lookedAt: Date.now() - (bad ? HOUR : 0), wrong: bad })),
      pulls: repositories.flatMap(({ id }) => list().map((one): AnyPull => {
        const { url, number } = one.source;
        const settings = settingsOf(id);
        const watch = watchOf(url);
        const card = cardOf(url);
        const begun = watch ? null : reviewOf(number);
        const stops = !one.isMine && statusOf(one, settings).is === 'reviewed' && settings.isOn && settings.approve !== 'never' ? trial.value({ repositoryId: id }).pulls.find((it) => it.source.number === number)?.stops : undefined;
        const { source, author, isMine, isDraft, checks = 'passed', review = isMine ? 'none' : 'asked', asOf, before } = one;
        return {
          source, author, isMine, isDraft: isDraft || notOf(source) === 'draft', checks, checkCounts: countsOf(checks), review, repositoryId: id, status: statusOf(one, settings), state: statusOf(one, settings).is === 'merged' ? 'merged' : 'open', branch: `work-${number}`, base: 'main', updatedAt: began - number * 60_000 + (existsSync(REPLIED) ? 1 : 0), head: isMine ? mergeOf(source).commit : headOf(number),
          openComments: ['to-merge', 'left-ready', 'merged'].includes(statusOf(one, settings).is) ? 0 : 1, lines: { added: number, removed: number % 7 }, files: 1 + (number % 4), asksYou: !isMine && one.status.is !== 'posted', since: began - number * 60_000, problem: watch?.problem ?? null,
          chat: watch ? { chatId: watch.chatId, turnId: card?.turnId ?? null, itemId: card?.id ?? null } : begun && { chatId: begun.chatId, turnId: begun.item?.turnId ?? null, itemId: begun.item?.id ?? null }, ...(begun && begun.commit !== headOf(number) && { isOfEarlier: true }), workId: watch?.workId ?? null, own: isMine ? { does: own.get(url)?.does ?? settings.own, isChosen: own.get(url)?.does !== undefined, agent: own.get(url)?.agent ?? null } : null, ...(stops && { stops }), ...(asOf && { asOf }),
          ...(before && settings.isOn && !watch && !taken.has(url) && { before }), ...(isMine && mergeNow(one, settings) && { merge: mergeNow(one, settings) }), ...(isMine && statusOf(one, settings).is !== 'merged' && { autoMerge: autoOf(one, settings), after: afterOf(url, number), standing: standingOf(one) }), ...(statusOf(one, settings).is === 'to-merge' && settings.isOn && existsSync(PROTECTED) && { blocked: BLOCKED }),
        };
      })),
    };
  };
  const all = new Followers(value);
  const ended = new Followers(({ chatId }: { chatId: string }) => endedIn(chatId));
  const changed = () => {
    all.changed();
    ended.changed();
    host.changed(); // For the Inbox.
  };
  /** Those of the list that wait for the user, where agents are on. */
  const backs = () => host.repositories().slice(0, 1).flatMap(({ id }) => {
    const back = backIn(id);
    return (back && settingsOf(id).isOn && backOf(id, back, projectOf(host.projects(), id)?.id ?? null)) || [];
  });
  const forUser = () => backs().concat(waiting());
  const waiting = () => value().pulls.flatMap((one) => (settingsOf(one.repositoryId).isOn && one.own?.does !== 'nothing' ? (waitOf(one, projectOf(host.projects(), one.repositoryId)?.id ?? null) ?? []) : []));
  const tried = new Followers(trial.value);
  /** What goes out as soon as it may, with why it was allowed in the record. */
  const goByItself = () => {
    if (isPaused()) return;
    for (const { id } of host.repositories().slice(0, 1)) {
      const { isOn, approve, merge } = settingsOf(id);
      if (!isOn) continue;
      for (const { source, status } of list()) {
        const { url, number } = source;
        if (approve === 'by-itself' && status.is === 'reviewed' && !status.comments && !approved.has(url)) {
          approved.add(url);
          record('approve', id, source, 'itself', [`${number} lines, only texts and translations.`, 'All checks passed on this commit, and the agent found nothing.', `It went out as ${me}.`]);
        }
        if (merge === 'by-itself' && status.is === 'to-merge' && !merged.has(url) && !leftReady.has(url) && !existsSync(PROTECTED)) {
          merged.set(url, { is: 'merged', at: Date.now() });
          landed(url);
          record('merge', id, source, 'itself', MERGED);
        }
      }
    }
  };
  const MERGED = ['noor approved exactly this commit.', 'All checks passed on it, and no comment was open.', 'It went into main, as one commit.', `It went out as ${me}.`];
  const record = (what: 'approve' | 'merge' | 'auto-merge' | 'no-auto-merge', repositoryId: string, { url, number, repository }: Given['source'], by: 'itself' | 'yes', facts: string[]) =>
    host.did({ id: `${what}:${url}${what.endsWith('auto-merge') ? `:${Date.now()}` : ''}`, what, by, projectId: projectOf(host.projects(), repositoryId)?.id ?? null, chatId: null, source: { kind: 'pull-request', url, repository, number, title: `Pull request ${number}` }, url, commit: mergeOf({ number }).commit, facts });
  /** What waits for its turn. */
  const goOnWith = () => {
    if (isPaused()) return;
    for (const { source } of existsSync(WORDS) ? list() : []) if (source.number === 52 && !merged.has(source.url)) taken.set(source.url, true);
    for (const { id } of host.repositories().slice(0, 1)) for (const [url, isYes] of taken) {
      const { isOn, own: usual } = settingsOf(id);
      const does = own.get(url)?.does ?? usual;
      if (isYes && isOn && does !== 'nothing' && !watchOf(url)) begin(url, id, does === 'prepare');
    }
  };
  /** Somebody does not agree with the first that Puffin approved. */
  const goBack = () => {
    if (!existsSync(DISAGREES)) return;
    for (const { id } of host.repositories().slice(0, 1)) {
      const source = list().find(({ source: { url } }) => approved.has(url))?.source;
      const settings = settingsOf(id);
      if (source && settings.approve === 'by-itself') host.store.write({ [`pulls:${id}`]: asKept(host.store.get(`pulls:${id}`), { approve: 'try' }), [`back:${id}`]: { ...disagreement(), source, at: Date.now() } satisfies WentBack });
    }
  };
  // A file in the data folder says what is wrong, and nobody tells when it comes.
  const timer = setInterval(() => {
    goBack();
    changed();
  }, 1000);

  const known = (url: string) => {
    if (!list().some(({ source }) => source.url === url)) throw new ProblemError('not-found', 'GitHub does not show this pull request any more.');
  };
  const done = () => {
    changed();
    return {};
  };
  type Calls = 'mergePull' | 'setAutoMerge' | 'setRemoves' | 'removeMerged' | 'readyPull' | 'updatePull' | 'refreshPull' | 'leaveMerge' | 'setRules' | 'setPulls' | 'setPullsForAll' | 'setPull' | 'pausePulls' | 'takeBefore' | 'reviewPull' | 'reply' | 'solve';
  const calls: { [K in Calls]: (params: CallParams<typeof contract, K>) => K extends 'reply' ? Promise<{ url: string }> : Record<string, never> } = {
    setPulls: ({ repositoryId, ...change }) => {
      host.store.write({ [`pulls:${repositoryId}`]: asKept(host.store.get(`pulls:${repositoryId}`), change), ...(change.approve && { [`back:${repositoryId}`]: undefined }) });
      goByItself();
      goOnWith();
      return done();
    },
    setRules: ({ repositoryId, ...change }) => {
      trial.set(repositoryId, change);
      const settings = settingsOf(repositoryId);
      if (settings.approve === 'by-itself') host.store.write({ [`pulls:${repositoryId}`]: asKept(host.store.get(`pulls:${repositoryId}`), { approve: 'try' }), [`back:${repositoryId}`]: { is: 'rules', who: null, source: null, at: Date.now() } satisfies WentBack });
      tried.changed();
      return done();
    },
    setPullsForAll: (change) => {
      host.store.write({ 'pulls-for-all': { ...PullsForAll.parse(host.store.get('pulls-for-all') ?? {}), ...change } });
      return done();
    },
    setPull: ({ url, own: does, agent }) => {
      known(url);
      const before = own.get(url);
      const now = { does: does === undefined ? before?.does : (does ?? undefined), agent: agent === undefined ? before?.agent : agent };
      if (now.does || now.agent) own.set(url, now);
      else own.delete(url);
      goOnWith();
      return done();
    },
    pausePulls: ({ isPaused: next }) => {
      host.store.write({ 'pulls-paused': next });
      // What waited for it goes now.
      if (!next) for (const url of removes) if (merged.has(url)) removeBoth(url);
      goByItself();
      goOnWith();
      return done();
    },
    setRemoves: ({ url, removes: chosen }) => {
      const source = list().find((one) => one.source.url === url)?.source;
      if (!source) throw new ProblemError('invalid', 'This is not an open pull request of yours.');
      const { not } = afterOf(url, source.number);
      if (chosen && not) throw new ProblemError('invalid', not);
      if (chosen) removes.add(url);
      else removes.delete(url);
      return done();
    },
    removeMerged: ({ url, sides }) => {
      const number = Number(url.slice(url.lastIndexOf('/') + 1));
      if (!merged.has(url) && !ENDED.some(([one, state]) => one === number && state === 'merged')) throw new ProblemError('invalid', 'It is not merged yet.');
      if (wrong()) throw new ProblemError('github-unavailable', 'GitHub did not answer.', 'Look whether you are online, then try again.');
      for (const where of sides) removed.add(`${url} ${where}`);
      return done();
    },
    readyPull: ({ url, commit }) => {
      known(url);
      if (value().pulls.find(({ source }) => source.url === url)?.head !== commit) throw lookAgain();
      mended.add(url);
      return done();
    },
    updatePull: ({ url, commit }) => {
      known(url);
      if (value().pulls.find(({ source }) => source.url === url)?.head !== commit) throw lookAgain();
      mended.add(url);
      return done();
    },
    refreshPull: () => done(),
    mergePull: ({ url, commit, base, way, over = [], removes: chosen }) => {
      known(url);
      const pull = value().pulls.find(({ source }) => source.url === url);
      const there = pull?.merge;
      if (!there || !there.stops.every((stop) => stop.isForUser && over.some(({ why }) => why === stop.why)) || there.commit !== commit || there.base !== base || !there.ways.includes(way)) throw lookAgain();
      if (chosen !== undefined) calls.setRemoves({ url, removes: chosen });
      merged.set(url, { is: 'merged' });
      landed(url);
      dropCard(url);
      record('merge', pull.repositoryId, pull.source, 'yes', MERGED);
      return done();
    },
    setAutoMerge: ({ url, commit, base, way, by, isOn, waitsFor = BOTH, removes: chosen }) => {
      known(url);
      const pull = value().pulls.find(({ source }) => source.url === url);
      const there = pull?.autoMerge;
      if (!there) throw lookAgain();
      if (isOn) {
        if (there.not) throw new ProblemError('invalid', there.not);
        if (there.commit !== commit || there.base !== base || !there.ways.includes(way) || !there.can.includes(by)) throw lookAgain();
        if (chosen !== undefined) calls.setRemoves({ url, removes: chosen });
      }
      // On by Puffin, it can be asked again with another way, or to wait for something else.
      if (there.isOn === isOn && !(isOn && by === 'puffin')) return done();
      if (there.by === 'github' && wrong()) throw new ProblemError('github-unavailable', 'GitHub did not answer.', 'Look whether you are online, then try again.');
      auto.set(url, isOn ? { by, who: by === 'github' ? me : null, way, waitsFor: by === 'puffin' ? waitsFor : BOTH } : null);
      if (there.by === 'github') record(isOn ? 'auto-merge' : 'no-auto-merge', pull.repositoryId, pull.source, 'yes', [isOn ? 'GitHub merges it into main, as one commit, once the rules of the repository allow it.' : 'GitHub does not merge it by itself any more.', `It went out as ${me}.`]);
      return done();
    },
    leaveMerge: ({ url }) => {
      known(url);
      auto.delete(url);
      leftReady.add(url);
      return done();
    },
    takeBefore: ({ url, isYes }) => {
      known(url);
      taken.set(url, isYes);
      goOnWith();
      return done();
    },
    reviewPull: ({ url }) => {
      known(url);
      reviewed.set(url, { is: 'reviews' });
      setTimeout(() => {
        reviewed.set(url, { is: 'reviewed', comments: 2 });
        changed();
      }, 500);
      return done();
    },
    reply: async ({ url, threadId, sendId, text, isMeant }) => {
      known(url);
      await askAboutKeys(host, [text], isMeant);
      if (wrong()) throw new ProblemError('github-unavailable', 'GitHub did not answer.', 'Look whether you are online, then try again.');
      // "first try" plays that an answer with other words came through before.
      if (text.includes('first try') && ![...sent.values()].some((one) => one.threadId === threadId)) {
        sent.set('first', { threadId, text: 'What I wrote first.', at: Date.now() });
        throw new Otherwise('reply', null);
      }
      const isNew = !sent.has(sendId);
      if (isNew) sent.set(sendId, { threadId, text, at: Date.now() });
      // "lost answer" plays that it arrived, and that GitHub's answer did not.
      if (isNew && text.includes('lost answer')) throw new ProblemError('github-unavailable', 'GitHub did not say whether it took the reply.', 'Try again. Puffin first looks whether it is there, so it does not come twice.');
      return { url: `${url}#${sendId}` };
    },
    solve: ({ url, threadId, isSolved }) => {
      known(url);
      solved.set(threadId, isSolved);
      return done();
    },
  };
  const onlyOf = (projectId: string) => (host.project(projectId)?.repositories ?? []).map(({ repositoryId }) => repositoryId).filter((id) => settingsOf(id).isOn);
  const isOnIn = (projectId: string) => onlyOf(projectId).length > 0;
  const turnOff = (projectId: string) => {
    for (const repositoryId of onlyOf(projectId)) calls.setPulls({ repositoryId, isOn: false });
  };
  const posted = (url: string) => {
    reviewed.set(url, { is: 'posted' });
    changed();
  };
  return { isOnIn, turnOff, posted, isPaused, topic: all.topic, ended: ended.topic, trial: tried.topic, changed, forUser, calls, solved, repliesTo: (threadId: string) => [...sent].filter(([, one]) => one.threadId === threadId).map(([id, one]) => ({ id, text: one.text, at: one.at })), stop: () => clearInterval(timer) };
}
