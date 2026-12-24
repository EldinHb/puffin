import { useSyncExternalStore } from 'react';
import {
  emptyState,
  nextState,
  ProblemError,
  type Bridge,
  type ClientState,
  type Method,
  type Params,
  type Result,
} from '../protocol/index.ts';

declare global {
  interface Window {
    puffin: Bridge;
  }
}

let state: ClientState = emptyState;
const listeners = new Set<() => void>();

window.puffin.listen((event) => {
  const before = state;
  state = nextState(before, event);
  if (event.type === 'welcome' && event.snapshot) {
    // The snapshot does not hold whole chats. Ask again for the ones that were open.
    for (const { chat, loaded } of before.chats.values()) if (loaded) void loadChat(chat.id);
  }
  for (const listener of listeners) listener();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Follows a part of the engine's state. `select` has to return something that is already in the
 * state, or a plain value; a new object each time would draw forever.
 */
export function useEngine<T>(select: (state: ClientState) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

/** Asks the engine for something. Throws a ProblemError, whose problem can be shown as it is. */
export async function request<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
  const reply = await window.puffin.request(method, params);
  if (reply.ok) return reply.value;
  throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
}

/** Fetches all turns and items of a chat, unless they are here. They arrive in the state. */
export async function loadChat(chatId: string) {
  if (!state.chats.get(chatId)?.loaded) await request('loadChat', { chatId });
}
