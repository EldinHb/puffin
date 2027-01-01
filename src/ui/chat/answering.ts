import { createContext, useCallback, useContext } from 'react';
import { isTextRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';
import { createStore, useStore } from '../lib/store.ts';
import { answer } from './actions.ts';

/** What happens around an answer. The same cards stand in a chat and in the Inbox. */
export interface Answering {
  /** Only what needs no more than this card is offered. */
  isInbox: boolean;
  /** Letters answer here, so the buttons show them. */
  hasKeys: boolean;
  /** Carries out an answer, and shows it when that does not work, unless `work` gives false: then its card does. `said` tells a screen reader what was answered. */
  give: (chatId: string, work: () => Promise<unknown>, said: string) => Promise<void>;
}

export const AnsweringContext = createContext<Answering>({ isInbox: false, hasKeys: false, give: (chatId, work) => answer(chatId, work) });

export const useAnswering = () => useContext(AnsweringContext);

/** What the user typed in an answer and did not give yet, by what asks. It is the same in the chat, above its reply box and in the Inbox, and kept over a restart. */
const typed = sharedStore<Record<string, string>>('answers', {}, (saved) => (isTextRecord(saved) ? saved : null));

/** Only what still asks something can be answered. */
export const forgetAnswered = (open: ReadonlySet<string>) => typed.set((all) => Object.fromEntries(Object.entries(all).filter(([id, text]) => text && open.has(id))));

export function useTyped(id: string): [string, (text: string) => void] {
  const text = useStore(typed, (all) => all[id] ?? '');
  const set = useCallback((next: string) => typed.set((all) => ({ ...all, [id]: next })), [id]);
  return [text, set];
}

/** What the user ticked, where a question takes more than one answer. */
const ticked = createStore<Record<string, string[] | undefined>>({});
const NONE: string[] = [];

export function useTicked(id: string): [string[], (label: string) => void] {
  const labels = useStore(ticked, (all) => all[id] ?? NONE);
  const toggle = (label: string) => ticked.set((all) => ({ ...all, [id]: labels.includes(label) ? labels.filter((one) => one !== label) : [...labels, label] }));
  return [labels, toggle];
}
