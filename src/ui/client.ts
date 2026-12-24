import { useSyncExternalStore } from 'react';
import { createStore } from './lib/store.ts';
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

const SLOW_AFTER = 4000;
/** True when the engine owes us an answer and has not said anything for a while. */
export const isSlow = createStore(false);
let unanswered = 0;
let slowTimer: ReturnType<typeof setTimeout> | undefined;

/** Call it at every sign of life, and when we start to wait. */
function heard() {
  clearTimeout(slowTimer);
  isSlow.set(false);
  if (unanswered > 0) slowTimer = setTimeout(() => isSlow.set(true), SLOW_AFTER);
}

window.puffin.listen((event) => {
  heard();
  const before = state;
  state = nextState(before, event);
  if (event.type === 'welcome' && event.snapshot) keepOpenChats(before);
  for (const listener of [...listeners]) listener();
});

/** The snapshot does not hold whole chats. The ones that were open stay as they are until they are fetched again. */
function keepOpenChats(before: ClientState) {
  const chats = new Map(state.chats);
  for (const [id, old] of before.chats) {
    const now = chats.get(id);
    if (!old.loaded || !now) continue;
    chats.set(id, { chat: now.chat, loaded: true, turns: merge(old.turns, now.turns), items: merge(old.items, now.items) });
    request('loadChat', { chatId: id }).catch(() => {}); // Without a connection, the next welcome does this again.
  }
  state = { ...state, chats };
}

function merge<T extends { id: string; number: number }>(old: T[], now: T[]): T[] {
  const byId = new Map([...old, ...now].map((record) => [record.id, record]));
  return [...byId.values()].sort((a, b) => a.number - b.number);
}

export const engineState = () => state;

export function subscribe(listener: () => void) {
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
  if (++unanswered === 1) heard();
  const reply = await window.puffin.request(method, params);
  unanswered--;
  heard();
  if (reply.ok) return reply.value;
  throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
}

/** Fetches all turns and items of a chat, unless they are here. They arrive in the state. */
export async function loadChat(chatId: string) {
  if (!state.chats.get(chatId)?.loaded) await request('loadChat', { chatId });
}
