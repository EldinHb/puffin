import type { CallParams } from '../../../plugin-api/index.ts';
import type { git, PullRequest } from '../../../plugins/git/contract.ts';
import { ProblemError, toProblem, type Problem, type PullRequestItem, type ResultItem, type ReviewItem } from '../../../protocol/index.ts';
import { openChat } from '../../chat/actions.ts';
import { lookAtBranches } from '../../chat/branches.ts';
import { lastChoice, resolve } from '../../chat/drafts.ts';
import { engineState, onBack } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { focusCard, inbox, openNext } from '../../inbox/inbox.ts';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { isOver } from '../../lib/problems.ts';
import { sharedStore } from '../../lib/saved.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { activeTab, close, findTab, openTab, workspace } from '../../panes/workspace.ts';
import { say, showSnack } from '../../shell/state.ts';
import { projectWith } from './linking.ts';
import { link } from './repository.ts';

// What an agent wrote for GitHub: pull requests to open and reviews to post. The user changes it as they
// like, and nothing is sent before they press the button.

export const DRAFT = 'git.draft';
export const REVIEW = 'git.review';

interface Call {
  isBusy: boolean;
  problem: Problem | null;
  /** When it went wrong. */
  at?: number;
}
const IDLE: Call = { isBusy: false, problem: null };
const calls = createStore<Record<string, Call>>({});
onBack(() => calls.set((all) => Object.fromEntries(Object.entries(all).filter(([, { problem }]) => !isOver(problem)))));

/** For more than one at once. */
export const useCalls = () => useStore(calls, (all) => all);
/** What goes on about an item or an address, or went wrong with it. */
export const useCall = (key: string) => useStore(calls, (all) => all[key] ?? IDLE);

/** Also between a click and the next time that this is drawn. */
export const isGoing = (key: string) => calls.get()[key]?.isBusy ?? false;

/** What went wrong is known to be over. */
export const forgetCall = (key: string) => calls.set((all) => ({ ...all, [key]: IDLE }));

/** One at a time for each. False when it did not work, or goes on already. */
export async function act(key: string, work: () => Promise<unknown>): Promise<boolean> {
  if (calls.get()[key]?.isBusy) return false;
  const set = (call: Call) => calls.set((all) => ({ ...all, [key]: call }));
  set({ isBusy: true, problem: null });
  try {
    await work();
    set(IDLE);
    return true;
  } catch (error) {
    set({ isBusy: false, problem: toProblem(error), at: Date.now() });
    return false;
  }
}

export const naming = ({ chatId, turnId, id }: Pick<ResultItem, 'chatId' | 'turnId' | 'id'>) => ({ chatId, turnId, itemId: id });

// ---- What the user changed and did not send yet. Kept over a restart. ----

export interface PullEdit {
  title?: string;
  text?: string;
  isDraft?: boolean;
}

export type Says = CallParams<typeof git, 'postReview'>['says'];

export interface ReviewEdit {
  says?: Says;
  text?: string;
  /** The comments that are not posted. */
  left?: string[];
  /** By comment. */
  texts?: Record<string, string>;
}

const readAll = <T>(saved: unknown) => (isRecord(saved) && Object.values(saved).every(isRecord) ? (saved as Record<string, T>) : null);
export const pullEdits = sharedStore<Record<string, PullEdit>>('pull-edits', {}, readAll);
export const reviewEdits = sharedStore<Record<string, ReviewEdit>>('review-edits', {}, readAll);

/** Of one repository in an item. */
export const pullKey = (itemId: string, repositoryId: string) => `${itemId}/${repositoryId}`;
export const editPull = (key: string, change: PullEdit) => pullEdits.set((all) => ({ ...all, [key]: { ...all[key], ...change } }));
export const editReview = (itemId: string, change: ReviewEdit) => reviewEdits.set((all) => ({ ...all, [itemId]: { ...all[itemId], ...change } }));

export function forget(itemId: string) {
  const without = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== itemId && !key.startsWith(`${itemId}/`)));
  pullEdits.set(without);
  reviewEdits.set(without);
}

// ---- Pull requests ----

const aboutOf = ({ chatId, id }: Pick<ResultItem, 'chatId' | 'id'>) => `${chatId}/${id}`;
export const openProposal = (kind: typeof DRAFT | typeof REVIEW, { chatId, id }: Pick<ResultItem, 'chatId' | 'id'>) => openTab(kind, aboutOf({ chatId, id }), { isBeside: true });

/** The agent writes them. The card comes in the chat. `only`: these branches, because the others have a pull request already. */
export const draftPulls = (result: ResultItem, only?: { repositoryId: string; branch: string }[]) =>
  act(result.id, () => (only ? link.call('draftBranchPulls', { chatId: result.chatId, places: only }) : link.call('draftPulls', naming(result))));

export const waitingDrafts = ({ drafts }: PullRequestItem) => drafts.filter(({ opened }) => !opened);

/** `only` for when the others have a pull request already. */
export async function openPulls(item: PullRequestItem, isMeant = false, only?: string[]) {
  const drafts = waitingDrafts(item).filter(({ repositoryId }) => !only || only.includes(repositoryId)).map(({ repositoryId, title, text }) => {
    const own = pullEdits.get()[pullKey(item.id, repositoryId)];
    return { repositoryId, title: (own?.title ?? title).trim(), text: own?.text ?? text, isDraft: own?.isDraft ?? false };
  });
  const works = await act(item.id, async () => {
    if (drafts.some(({ title }) => !title)) throw new ProblemError('invalid', 'A pull request needs a title.');
    await link.call('openPulls', { ...naming(item), drafts, isMeant });
  });
  void lookAtBranches(item.chatId); // Else nobody knows yet that it is open.
  // Halfway through, what was not opened keeps what the user wrote.
  const now = engineState().chats.get(item.chatId)?.items.find(({ id }) => id === item.id);
  if (!works || (now?.kind === 'pull-request' && now.state === 'open')) return;
  // Open with the words of a first try: what the user changed since stays for them in the tab.
  if (now?.kind !== 'pull-request' || now.problem?.code !== 'sent-otherwise') forget(item.id);
  say(drafts.length === 1 ? 'The pull request is open' : 'The pull requests are open');
}

/** GitHub has something else now than what the agent read, so a yes to this item would only be refused again. */
export const isOutdated = (problem: Problem | null) => problem?.code === 'outdated';

/** From the card with the whole change: only the yes, for exactly the commit that is shown. What the agent wrote does not go with it. */
export async function approve(item: ReviewItem, commit: string): Promise<boolean> {
  const works = await act(item.id, () => link.call('postReview', { ...naming(item), says: 'approve', commit, text: '', comments: item.comments.map(({ id }) => ({ id, text: null })) }));
  if (works) forget(item.id);
  drawNow();
  if (!works && document.activeElement === document.body) focusCard(); // The button is gone when this is outdated.
  return works;
}

/** False when it did not work. Its card or its tab says why. */
export async function putAway(item: PullRequestItem | ReviewItem): Promise<boolean> {
  const works = await act(item.id, () => link.call('drop', naming(item)));
  if (works) forget(item.id);
  return works;
}

export async function drop(item: PullRequestItem | ReviewItem) {
  const wasThere = activeTab().about;
  const works = putAway(item);
  if (item.kind === 'review' && (await thenNext(item, works, 'Put away'))) return;
  if (!(await works)) return;
  // The card and its tab go away with the button that had the focus.
  if (wasThere === item.chatId || wasThere === aboutOf(item)) focusInside(openChat(item.chatId).id);
}

// ---- Reviews ----

/**
 * For when the user is in the tab of a review and deals with it there: once `works`, that tab closes and the next review
 * is there in the Inbox. Who went to something else meanwhile stays there. False when they were somewhere else already.
 */
async function thenNext(item: ReviewItem, works: Promise<boolean>, said: string): Promise<boolean> {
  const tabNow = () => findTab(REVIEW, aboutOf(item));
  if (tabNow()?.id !== activeTab().id) return false;
  const before = inbox.get().now;
  let isThere = true;
  // What was put away closes by itself, before the answer is here.
  const stop = workspace.subscribe(() => {
    const tab = tabNow();
    if (tab) isThere = activeTab().id === tab.id;
  });
  const isDone = await works;
  stop();
  if (!isDone) return true;
  const tab = tabNow();
  if (tab) close(tab.id);
  if (isThere) openNext(before, item.id, said);
  return true;
}

/** The agent that a review or a watch starts with: the one of the last chat. */
export const agentNow = () => {
  const { agent, model, effortId } = resolve(engineState(), lastChoice.get());
  return agent && model && !agent.problem ? { agent, model, effortId } : null;
};

export async function startReview({ repositoryId, source: { number, url } }: PullRequest) {
  await act(url, async () => {
    const now = agentNow();
    const project = projectWith(repositoryId);
    if (!now || !project) throw new ProblemError('agent-unavailable', 'No agent is ready.', 'Start a new chat to see what is wrong with it.');
    const { chatId } = await link.call('startReview', { repositoryId, number, projectId: project.id, agentId: now.agent.id, modelId: now.model.id, effortId: now.effortId });
    focusInside(openChat(chatId).id);
  });
}

export const reviewOf = ({ text, comments }: ReviewItem, edit: ReviewEdit = {}) => ({
  says: edit.says ?? ('comment' as const),
  text: edit.text ?? text,
  comments: comments.map((one) => ({ ...one, text: edit.texts?.[one.id] ?? one.text, isTicked: !edit.left?.includes(one.id) })),
});

export async function postReview(item: ReviewItem, isMeant = false) {
  const { says, text, comments } = reviewOf(item, reviewEdits.get()[item.id]);
  const works = act(item.id, async () => {
    const all = comments.map(({ id, text, isTicked }) => ({ id, text: (isTicked && text.trim()) || null }));
    if (all.every((one) => one.text === null) && !text.trim() && says !== 'approve') throw new ProblemError('invalid', 'There is nothing to post yet.', 'Tick a comment, or write something about the whole.');
    await link.call('postReview', { ...naming(item), says, commit: item.commit ?? null, text: text.trim(), comments: all, isMeant });
  });
  void thenNext(item, works, 'Posted');
  if (!(await works)) return;
  forget(item.id);
  showSnack('The review is posted.');
}
