import type { CallParams } from '../../../plugin-api/index.ts';
import type { AutoMerge, git, Merge, WaitsFor } from '../../../plugins/git/contract.ts';
import { ProblemError } from '../../../protocol/index.ts';
import { engineState } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { sharedStore } from '../../lib/saved.ts';
import { openTab } from '../../panes/workspace.ts';
import { sharedTopic } from '../link.ts';
import { act, isGoing } from './proposals.ts';
import { link } from './repository.ts';

// The pull requests of all projects, and what agents do in them.

export const PULLS = 'git.pulls';
/** What goes on or went wrong with all of them. */
export const FOR_ALL = 'pulls';

export const allPulls = sharedTopic(link, 'allPulls');
export const openAllPulls = () => openTab(PULLS, 'all');

export const nameOfPlace = (repositoryId: string) => engineState().repositories.find(({ id }) => id === repositoryId)?.name ?? '';

// ---- What the user chooses ----

export const pause = (isPaused: boolean) => act(FOR_ALL, () => link.call('pausePulls', { isPaused }));
export const setPlace = (repositoryId: string, change: Omit<CallParams<typeof git, 'setPulls'>, 'repositoryId'>) => act(repositoryId, () => link.call('setPulls', { repositoryId, ...change }));
export const setForAll = (change: CallParams<typeof git, 'setPullsForAll'>) => act(FOR_ALL, () => link.call('setPullsForAll', change));
export const setOwn = (url: string, change: Omit<CallParams<typeof git, 'setPull'>, 'url'>) => act(url, () => link.call('setPull', { url, ...change }));
export const takeBefore = (url: string, isYes: boolean) => act(url, () => link.call('takeBefore', { url, isYes }));
/** Apart from what else goes on with it, so that its card says what went wrong. */
export const mergeKey = (url: string) => `${url} merge`;
/** Names exactly what the card showed, also what the user goes over. */
export const mergePull = (url: string, { commit, base, way, stops }: Merge, removes: boolean) => act(mergeKey(url), () => link.call('mergePull', { url, commit, base, way, over: stops, removes }));
export const leaveMerge = (url: string, commit: string) => act(mergeKey(url), () => link.call('leaveMerge', { url, commit }));
export const autoKey = (url: string) => `${url} auto merge`;
/** `what` is what the user read. Turning it off needs no yes; Puffin's is off at once, and a problem says when GitHub's can still merge. */
export const setAutoMerge = (url: string, { commit, base, way, by }: AutoMerge, isOn: boolean, chosen: { by?: AutoMerge['by']; waitsFor?: WaitsFor | undefined; removes?: boolean } = {}) =>
  act(autoKey(url), () => link.call('setAutoMerge', { url, commit, base, way, by: chosen.by ?? by, isOn, ...(chosen.waitsFor && { waitsFor: chosen.waitsFor }), ...(chosen.removes !== undefined && { removes: chosen.removes }) }));
/** Apart from merging, so that what went wrong with one of these is not taken for a merge. */
export const readyKey = (url: string) => `${url} branch`;
export const readyPull = (url: string, commit: string) => act(readyKey(url), () => link.call('readyPull', { url, commit }));
export const updatePull = (url: string, commit: string) => act(readyKey(url), () => link.call('updatePull', { url, commit }));
export const setRemoves = (url: string, removes: boolean) => act(readyKey(url), () => link.call('setRemoves', { url, removes }));
export const removeKey = (url: string) => `${url} delete`;
export const removeMerged = (url: string, sides: ('here' | 'there')[]) => act(removeKey(url), () => link.call('removeMerged', { url, sides }));
export const lookKey = (url: string) => `${url} look`;
export const refreshPull = (url: string) => act(lookKey(url), () => link.call('refreshPull', { url }));
export const endedPulls = sharedTopic(link, 'endedPulls');
export const reviewPull = (url: string) => act(url, () => link.call('reviewPull', { url }));

// ---- Answers in a thread ----

interface Reply {
  text: string;
  /** The same for as long as the text is not sent, so that it never goes twice. */
  sendId: string;
}

const isReply = (one: unknown): one is Reply => isRecord(one) && typeof one.text === 'string' && typeof one.sendId === 'string' && one.sendId !== '';
/** What the user wrote and did not send yet, by thread. */
export const replies = sharedStore<Record<string, Reply>>('pull-replies', {}, (saved) => (isRecord(saved) ? Object.fromEntries(Object.entries(saved).filter((one): one is [string, Reply] => isReply(one[1]))) : null));

export const threadKey = (url: string, threadId: string) => `${url} ${threadId}`;

export const hasReply = (url: string, threadId: string) => Boolean(replies.get()[threadKey(url, threadId)]);

export const writeReply = (key: string, text: string) =>
  replies.set((all) => {
    const { [key]: now, ...rest } = all;
    return text ? { ...rest, [key]: { text, sendId: now?.sendId ?? crypto.randomUUID() } } : rest;
  });

/** For when a first try is there with other words: this is another one then. */
export async function sendAsNew(url: string, threadId: string): Promise<boolean> {
  const key = threadKey(url, threadId);
  if (isGoing(key)) return false; // What is on its way keeps its id, or a retry could send it twice.
  replies.set((all) => (all[key] ? { ...all, [key]: { ...all[key], sendId: crypto.randomUUID() } } : all));
  return sendReply(url, threadId);
}

export async function sendReply(url: string, threadId: string, isMeant = false): Promise<boolean> {
  const key = threadKey(url, threadId);
  const now = replies.get()[key];
  if (!now?.text.trim()) return false;
  const works = await act(key, () => link.call('reply', { url, threadId, sendId: now.sendId, text: now.text.trim(), isMeant }));
  if (works) writeReply(key, '');
  return works;
}

/** Apart from the answer, so that what goes wrong with one is not said of the other. */
export const solveKey = (url: string, threadId: string) => `${threadKey(url, threadId)} solved`;
export const solve = (url: string, threadId: string, isSolved: boolean) => act(solveKey(url, threadId), () => link.call('solve', { url, threadId, isSolved }));

// ---- The answers of an agent, as the user left them ----

export const answerEdits = sharedStore<Record<string, string>>('answer-edits', {}, (saved) => (isRecord(saved) && Object.values(saved).every((one) => typeof one === 'string') ? (saved as Record<string, string>) : null));
/** The answers that do not go, by the same key. */
export const answersLeft = sharedStore<string[]>('answers-left', [], (saved) => (Array.isArray(saved) && saved.every((one) => typeof one === 'string') ? saved : null));
export const answerKey = (itemId: string, commentId: string) => `${itemId}/${commentId}`;

export const leaveAnswer = (key: string, isLeft: boolean) => answersLeft.set((all) => (isLeft ? [...all, key] : all.filter((one) => one !== key)));

export function answersOf(itemId: string, answers: { commentId: string; text: string }[]) {
  const all = answers.map(({ commentId, text }) => {
    const key = answerKey(itemId, commentId);
    return { commentId, text: answersLeft.get().includes(key) ? null : (answerEdits.get()[key] ?? text).trim() };
  });
  if (all.some(({ text }) => text === '')) throw new ProblemError('invalid', 'An answer is empty.', 'Write something in it, or take its tick away.');
  return all;
}

export function forgetAnswers(itemId: string) {
  const isOf = (key: string) => key.startsWith(`${itemId}/`);
  answerEdits.set((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !isOf(key))));
  answersLeft.set((all) => all.filter((key) => !isOf(key)));
}
