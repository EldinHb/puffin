import { createContext, useCallback, useContext } from 'react';
import { createStore, useStore } from '../lib/store.ts';
import { answer } from './actions.ts';

/** What happens around an answer. The same cards stand in a chat and in the Inbox. */
export interface Answering {
  /** Letters answer here, so the buttons show them. Only what needs no more than this card is offered. */
  isInbox: boolean;
  /** Carries out an answer, and shows it when that does not work. `said` tells a screen reader what was answered. */
  give: (chatId: string, work: () => Promise<unknown>, said: string) => Promise<void>;
}

export const AnsweringContext = createContext<Answering>({ isInbox: false, give: (chatId, work) => answer(chatId, work) });

export const useAnswering = () => useContext(AnsweringContext);

/** What the user typed in an answer and did not give yet, by what asks. It is the same in the chat and in the Inbox. */
const typed = createStore<Record<string, string>>({});

export function useTyped(id: string): [string, (text: string) => void] {
  const text = useStore(typed, (all) => all[id] ?? '');
  const set = useCallback((next: string) => typed.set((all) => ({ ...all, [id]: next })), [id]);
  return [text, set];
}
