import type { CallParams } from '../../../plugin-api/index.ts';
import type { git, PullRequest } from '../../../plugins/git/contract.ts';
import { ProblemError, toProblem, type Problem, type PullRequestItem, type ResultItem, type ReviewItem } from '../../../protocol/index.ts';
import { openChat } from '../../chat/actions.ts';
import { lastChoice, resolve } from '../../chat/drafts.ts';
import { engineState, onBack } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { focusInside } from '../../lib/focus.ts';
import { isOver } from '../../lib/problems.ts';
import { savedStore } from '../../lib/saved.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { activeTab, openTab } from '../../panes/workspace.ts';
import { say, showSnack } from '../../shell/state.ts';
import { projectWith } from './github.ts';
import { link } from './repository.ts';

// What an agent wrote for GitHub: pull requests to open and reviews to post. The user changes it as they
// like, and nothing is sent before they press the button.

export const DRAFT = 'git.draft';
export const REVIEW = 'git.review';

interface Call {
  isBusy: boolean;
  problem: Problem | null;
}
const IDLE: Call = { isBusy: false, problem: null };
const calls = createStore<Record<string, Call>>({});
onBack(() => calls.set((all) => Object.fromEntries(Object.entries(all).filter(([, { problem }]) => !isOver(problem)))));

/** What goes on about an item or an address, or went wrong with it. */
export const useCall = (key: string) => useStore(calls, (all) => all[key] ?? IDLE);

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
    set({ isBusy: false, problem: toProblem(error) });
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
export const pullEdits = savedStore<Record<string, PullEdit>>('pull-edits', {}, readAll);
export const reviewEdits = savedStore<Record<string, ReviewEdit>>('review-edits', {}, readAll);

/** Of one repository in an item. */
export const pullKey = (itemId: string, repositoryId: string) => `${itemId}/${repositoryId}`;
export const editPull = (key: string, change: PullEdit) => pullEdits.set((all) => ({ ...all, [key]: { ...all[key], ...change } }));
export const editReview = (itemId: string, change: ReviewEdit) => reviewEdits.set((all) => ({ ...all, [itemId]: { ...all[itemId], ...change } }));

function forget(itemId: string) {
  const without = <T>(all: Record<string, T>) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== itemId && !key.startsWith(`${itemId}/`)));
  pullEdits.set(without);
  reviewEdits.set(without);
}

// ---- Pull requests ----

export const openProposal = (kind: typeof DRAFT | typeof REVIEW, { chatId, id }: Pick<ResultItem, 'chatId' | 'id'>) => openTab(kind, `${chatId}/${id}`, { isBeside: true });

/** The agent writes them. The card comes in the chat. */
export const draftPulls = (result: ResultItem) => act(result.id, () => link.call('draftPulls', naming(result)));

export const waitingDrafts = ({ drafts }: PullRequestItem) => drafts.filter(({ opened }) => !opened);

export async function openPulls(item: PullRequestItem, isMeant = false) {
  const drafts = waitingDrafts(item).map(({ repositoryId, title, text }) => {
    const own = pullEdits.get()[pullKey(item.id, repositoryId)];
    return { repositoryId, title: (own?.title ?? title).trim(), text: own?.text ?? text, isDraft: own?.isDraft ?? false };
  });
  const works = await act(item.id, async () => {
    if (drafts.some(({ title }) => !title)) throw new ProblemError('invalid', 'A pull request needs a title.');
    await link.call('openPulls', { ...naming(item), drafts, isMeant });
  });
  // Halfway through, what was not opened keeps what the user wrote.
  const now = engineState().chats.get(item.chatId)?.items.find(({ id }) => id === item.id);
  if (!works || (now?.kind === 'pull-request' && now.state === 'open')) return;
  forget(item.id);
  say(drafts.length === 1 ? 'The pull request is open' : 'The pull requests are open');
}

export async function drop(item: PullRequestItem | ReviewItem) {
  const wasThere = activeTab().about;
  if (!(await act(item.id, () => link.call('drop', naming(item))))) return;
  forget(item.id);
  // The card and its tab go away with the button that had the focus.
  if (wasThere === item.chatId || wasThere === `${item.chatId}/${item.id}`) focusInside(openChat(item.chatId).id);
}

// ---- Reviews ----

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
  const works = await act(item.id, async () => {
    const own = comments.filter(({ isTicked, text }) => isTicked && text.trim()).map(({ id, text }) => ({ id, text: text.trim() }));
    if (!own.length && !text.trim() && says !== 'approve') throw new ProblemError('invalid', 'There is nothing to post yet.', 'Tick a comment, or write something about the whole.');
    await link.call('postReview', { ...naming(item), says, text: text.trim(), comments: own, isMeant });
  });
  if (!works) return;
  forget(item.id);
  showSnack('The review is posted.');
}
