import type { CallParams } from '../../../plugin-api/index.ts';
import type { AnyPull, git, PullPlace } from '../../../plugins/git/contract.ts';
import { ballOf, BALLS, type Ball, type PullStatus } from '../../../plugins/git/pull-status.ts';
import { ProblemError } from '../../../protocol/index.ts';
import { engineState } from '../../client.ts';
import { isRecord } from '../../lib/check.ts';
import { savedStore } from '../../lib/saved.ts';
import { openTab } from '../../panes/workspace.ts';
import { sharedTopic } from '../link.ts';
import { act } from './proposals.ts';
import { link } from './repository.ts';

// The pull requests of all projects, and what agents do in them.

export const PULLS = 'git.pulls';
/** What goes on or went wrong with all of them. */
export const FOR_ALL = 'pulls';

export const allPulls = sharedTopic(link, 'allPulls');
export const openAllPulls = () => openTab(PULLS, 'all');

export const nameOfPlace = (repositoryId: string) => engineState().repositories.find(({ id }) => id === repositoryId)?.name ?? '';

export const GROUPS: Record<Ball, string> = { you: 'Waits for you', agent: 'An agent is at it', others: 'Waits for others', done: 'Done today' };

export const isOnIn = (places: PullPlace[], repositoryId: string) => places.some((one) => one.repositoryId === repositoryId && one.settings.isOn);

export type Whose = 'all' | 'mine' | 'others';

export const grouped = (pulls: AnyPull[], whose: Whose) =>
  BALLS.map((ball) => ({ ball, pulls: pulls.filter(({ status, isMine }) => ballOf(status) === ball && (whose === 'all' || (whose === 'mine') === isMine)) }));

export const isAtWork = ({ is }: PullStatus) => is === 'works' || is === 'sends' || is === 'reviews';

const clock = (time: number) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** What a place cannot do now, and that nothing is lost. */
export function trouble({ wrong, lookedAt }: PullPlace): string | null {
  switch (wrong?.is) {
    case undefined:
      return null;
    case 'signed-out':
      return `Nobody is signed in to GitHub. ${wrong.problem.fix ?? 'Run `gh auth login` in a terminal.'}`;
    case 'offline':
      return `No connection.${lookedAt ? ` This is how it was at ${clock(lookedAt)}.` : ''} Puffin looks again by itself.`;
    case 'limit':
      return `GitHub takes no more questions${wrong.until ? ` until ${clock(wrong.until)}` : ' for now'}. Nothing is lost: what waits goes on then.`;
    case 'other':
      return [wrong.problem.message, wrong.problem.fix].filter(Boolean).join(' ');
  }
}

/** Each once, with the names of the places when it is not so everywhere. */
export function troubles(places: PullPlace[]): { text: string; is: NonNullable<PullPlace['wrong']>['is'] }[] {
  const found = new Map<string, { is: NonNullable<PullPlace['wrong']>['is']; names: string[] }>();
  for (const place of places) {
    const text = trouble(place);
    if (!text || !place.wrong) continue;
    const one = found.get(text) ?? { is: place.wrong.is, names: [] };
    one.names.push(nameOfPlace(place.repositoryId));
    found.set(text, one);
  }
  return [...found].map(([text, { is, names }]) => ({ is, text: names.length === places.length ? text : `${names.join(', ')}: ${text}` }));
}

/** Who all goes out as. With several accounts, or before GitHub said it, "you". */
export function loginOf(places: PullPlace[]): string {
  const all = [...new Set(places.flatMap(({ login }) => login ?? []))];
  return all.length === 1 ? all[0]! : 'you';
}

// ---- What the user chooses ----

export const pause = (isPaused: boolean) => act(FOR_ALL, () => link.call('pausePulls', { isPaused }));
export const setPlace = (repositoryId: string, change: Omit<CallParams<typeof git, 'setPulls'>, 'repositoryId'>) => act(repositoryId, () => link.call('setPulls', { repositoryId, ...change }));
export const setForAll = (change: CallParams<typeof git, 'setPullsForAll'>) => act(FOR_ALL, () => link.call('setPullsForAll', change));
export const setOwn = (url: string, change: Omit<CallParams<typeof git, 'setPull'>, 'url'>) => act(url, () => link.call('setPull', { url, ...change }));
export const takeBefore = (url: string, isYes: boolean) => act(url, () => link.call('takeBefore', { url, isYes }));
export const reviewPull = (url: string) => act(url, () => link.call('reviewPull', { url }));

// ---- Answers in a thread ----

interface Reply {
  text: string;
  /** The same for as long as the text is not sent, so that it never goes twice. */
  sendId: string;
}

const isReply = (one: unknown): one is Reply => isRecord(one) && typeof one.text === 'string' && typeof one.sendId === 'string' && one.sendId !== '';
/** What the user wrote and did not send yet, by thread. */
export const replies = savedStore<Record<string, Reply>>('pull-replies', {}, (saved) => (isRecord(saved) ? Object.fromEntries(Object.entries(saved).filter((one): one is [string, Reply] => isReply(one[1]))) : null));

export const threadKey = (url: string, threadId: string) => `${url} ${threadId}`;

export const writeReply = (key: string, text: string) =>
  replies.set((all) => {
    const { [key]: now, ...rest } = all;
    return text ? { ...rest, [key]: { text, sendId: now?.sendId ?? crypto.randomUUID() } } : rest;
  });

export async function sendReply(url: string, threadId: string): Promise<boolean> {
  const key = threadKey(url, threadId);
  const now = replies.get()[key];
  if (!now?.text.trim()) return false;
  const works = await act(key, () => link.call('reply', { url, threadId, sendId: now.sendId, text: now.text.trim() }));
  if (works) writeReply(key, '');
  return works;
}

export const solve = (url: string, threadId: string, isSolved: boolean) => act(threadKey(url, threadId), () => link.call('solve', { url, threadId, isSolved }));

// ---- The answers of an agent, as the user left them ----

export const answerEdits = savedStore<Record<string, string>>('answer-edits', {}, (saved) => (isRecord(saved) && Object.values(saved).every((one) => typeof one === 'string') ? (saved as Record<string, string>) : null));
export const answerKey = (itemId: string, commentId: string) => `${itemId}/${commentId}`;

export function answersOf(itemId: string, answers: { commentId: string; text: string }[]) {
  const all = answers.map(({ commentId, text }) => ({ commentId, text: (answerEdits.get()[answerKey(itemId, commentId)] ?? text).trim() }));
  if (all.some(({ text }) => !text)) throw new ProblemError('invalid', 'An answer is empty.', 'Write something in it, or say below what should be different.');
  return all;
}

export const forgetAnswers = (itemId: string) => answerEdits.set((all) => Object.fromEntries(Object.entries(all).filter(([key]) => !key.startsWith(`${itemId}/`))));
