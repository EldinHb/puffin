import type { ChangedRepository, ResultItem } from '../../protocol/index.ts';
import { isRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';

// The commit messages that the user changed but that Accept did not use yet. Kept over a restart.

interface Written {
  /** What it was made from. When the agent proposes another message, that one counts again. */
  from: string;
  text: string;
  /** The commit was made already, with the message in `from`. The user still sees what they wrote. */
  isUnused?: boolean;
}

const isWritten = (one: unknown) => isRecord(one) && typeof one.from === 'string' && typeof one.text === 'string';
const keyOf = (chatId: string, repositoryId: string) => `${chatId}/${repositoryId}`;

export const written = sharedStore<Record<string, Written>>('commit-messages', {}, (saved) =>
  isRecord(saved) && Object.values(saved).every(isWritten) ? (saved as unknown as Record<string, Written>) : null,
);

type All = Record<string, Written>;

/** The message as it is now: that of the agent, or what the user made of it. */
export function messageOf(all: All, chatId: string, { repositoryId, message }: Pick<ChangedRepository, 'repositoryId' | 'message'>): string {
  const own = all[keyOf(chatId, repositoryId)];
  return own?.from === message && !own.isUnused ? own.text : message;
}

/** What the user wrote that no commit gets, or null. */
export function unusedOf(all: All, chatId: string, { repositoryId, message }: Pick<ChangedRepository, 'repositoryId' | 'message'>): string | null {
  const own = all[keyOf(chatId, repositoryId)];
  return own?.from === message && own.isUnused ? own.text : null;
}

/** The engine keeps a message with the result as soon as it hears it. When it goes back to the one before, the commit has that one. */
export function markUnused(chatId: string, repositoryId: string, from: string, text: string) {
  written.set((now) => ({ ...now, [keyOf(chatId, repositoryId)]: { from, text, isUnused: true } }));
}

const without = (all: All, isGone: (key: string) => boolean): All => Object.fromEntries(Object.entries(all).filter(([key]) => !isGone(key)));

export function writeMessage(chatId: string, repositories: ChangedRepository[], text: string) {
  written.set((now) => {
    const next = without(now, (key) => repositories.some(({ repositoryId }) => key === keyOf(chatId, repositoryId)));
    for (const { repositoryId, message } of repositories) if (text !== message) next[keyOf(chatId, repositoryId)] = { from: message, text };
    return next;
  });
}

export const forgetMessages = (chatId: string) => written.set((now) => without(now, (key) => key.startsWith(`${chatId}/`)));

/** What Accept still has to commit, with those that get the same message together. */
export function messageGroups({ repositories }: Pick<ResultItem, 'repositories'>): ChangedRepository[][] {
  const waiting = repositories.filter(({ accepted }) => !accepted);
  return waiting.every(({ message }) => message === waiting[0]?.message) ? [waiting] : waiting.map((one) => [one]);
}

/** Only what the user changed. */
export const changedMessages = ({ chatId, repositories }: ResultItem) =>
  repositories.flatMap((one) => {
    const message = messageOf(written.get(), chatId, one);
    return one.accepted || message === one.message ? [] : [{ repositoryId: one.repositoryId, message }];
  });
