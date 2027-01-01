import { useSyncExternalStore } from 'react';
import {
  chatOf,
  emptyState,
  nextState,
  ProblemError,
  type Bridge,
  type BridgeEvent,
  type Change,
  type Done,
  type ClientState,
  type Item,
  type Method,
  type Params,
  type Problem,
  type Result,
} from '../protocol/index.ts';
import { isSameAnswer } from './lib/same-answer.ts';

declare global {
  interface Window {
    puffin: Bridge;
  }
}

let state: ClientState = emptyState;
const listeners = new Set<() => void>();
const backListeners = new Set<() => void>();

type PluginMessage = Extract<BridgeEvent, { type: 'plugin' | 'plugin-ended' }>;
let tellPlugins: (message: PluginMessage) => void = () => {};
/** For plugins/link.ts. What plugins send is not a part of the state, so nothing else draws again for it. */
export const onPluginMessage = (listener: typeof tellPlugins) => (tellPlugins = listener);

type PluginNotice = Extract<Change, { type: 'plugin-notice' }>;
let tellNotice: (notice: PluginNotice) => void = () => {};
/** For plugins/outside. A notification is told once, so it is not in the state either. */
export const onPluginNotice = (listener: typeof tellNotice) => (tellNotice = listener);

let tellDone: (done: Done) => void = () => {};
/** For the Inbox. What was done can be a long list, so it is not in the state. */
export const onDone = (listener: typeof tellDone) => (tellDone = listener);

let tellBranches: (chatId: string) => void = () => {};
/** For chat/branches.ts. The branches of a chat are asked for by who shows them, so they are not in the state. */
export const onBranches = (listener: typeof tellBranches) => (tellBranches = listener);

window.puffin.listen((event) => {
  if (event.type === 'plugin' || event.type === 'plugin-ended') return tellPlugins(event);
  if (event.type === 'branches') return tellBranches(event.chatId);
  const before = state;
  state = nextState(before, event);
  if (event.type === 'welcome' && event.snapshot) keepOpenChats(before);
  for (const listener of [...listeners]) listener();
  if (event.type === 'change' && event.change.type === 'plugin-notice') tellNotice(event.change);
  if (event.type === 'change' && event.change.type === 'done') tellDone(event.change.done);
  if (before.connection !== 'online' && state.connection === 'online') for (const listener of [...backListeners]) listener();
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

/** Hears each time that the connection is there again. */
export function onBack(listener: () => void) {
  backListeners.add(listener);
  return () => void backListeners.delete(listener);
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
  const wasOnline = state.connection === 'online';
  let reply = await window.puffin.request(method, params);
  // From another device the connection can go while an answer is on its way. It is sent again, for the same question.
  if (!reply.ok && reply.problem.code === 'offline' && wasOnline && window.puffin.afar && isAnswer(method)) {
    reply = await sendAgain(method, params);
  }
  if (reply.ok) return reply.value;
  throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
}

const ANSWERS: Method[] = ['answerApproval', 'answerRepository', 'answerLimit', 'answerPlan', 'answerQuestion', 'leaveQuestion'];
const isAnswer = (method: Method) => ANSWERS.includes(method);

const ELSEWHERE: Problem = { code: 'already-answered', message: 'Your answer did not arrive in time. This was answered or ended somewhere else.', fix: 'The chat shows how.' };

async function sendAgain<M extends Method>(method: M, params: Params<M>) {
  await new Promise<void>((resolve) => {
    const stop = onBack(() => (stop(), resolve()));
  });
  const reply = await window.puffin.request(method, params);
  if (reply.ok) return reply;
  // The engine takes no second answer. When the question is not open any more, the first one arrived, or somebody answered on another device.
  const { chatId, itemId } = params as { chatId: string; itemId: string };
  await window.puffin.request('loadChat', { chatId });
  const item = chatOf(state, chatId)?.items.find(({ id }) => id === itemId);
  if (!item || !('state' in item) || item.state === 'open') return reply;
  if (!isSameAnswer(method, params, item)) return { ok: false as const, problem: ELSEWHERE };
  return { ok: true, value: {} } as Awaited<ReturnType<typeof window.puffin.request<M>>>;
}

/** Shows an item in another way than the engine has it, until the engine says something new about it. */
export function showItem(item: Item) {
  state = nextState(state, { type: 'change', seq: 0, change: { type: 'item', item } });
  for (const listener of [...listeners]) listener();
}

/** Fetches all turns and items of a chat, or of a worker in a team, unless they are here. They arrive in the state. */
export async function loadChat(chatId: string) {
  if (!chatOf(state, chatId)?.loaded) await request('loadChat', { chatId });
}
