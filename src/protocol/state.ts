import type { BridgeEvent } from './bridge.ts';
import type { Change, Snapshot } from './messages.ts';
import type { Problem } from './problem.ts';
import type { Agent, AskItem, Chat, Item, Project, Turn } from './records.ts';
import { statusOf, type Status } from './status.ts';

/** A chat as the window knows it. */
export interface ChatState {
  chat: Chat;
  /** Until this is true, turns and items hold only the last turn and what waits for the user. */
  loaded: boolean;
  /** In order, as are the items. */
  turns: Turn[];
  items: Item[];
}

export interface ClientState {
  /** "connecting" until the first welcome; "offline" while a lost connection is being restored. */
  connection: 'connecting' | 'online' | 'offline';
  /** Why there is no connection, or that the engine hangs. */
  problem: Problem | null;
  projects: Project[];
  agents: Agent[];
  chats: ReadonlyMap<string, ChatState>;
}

export const emptyState: ClientState = {
  connection: 'connecting',
  problem: null,
  projects: [],
  agents: [],
  chats: new Map(),
};

/** The next state after an event. Everything that did not change keeps its identity, so React can skip it. */
export function nextState(state: ClientState, event: BridgeEvent): ClientState {
  switch (event.type) {
    case 'offline':
      return { ...state, connection: state.connection === 'connecting' ? 'connecting' : 'offline', problem: event.problem };
    case 'stuck':
      return { ...state, problem: event.problem };
    case 'refused':
      return { ...state, connection: 'offline', problem: event.problem };
    case 'welcome':
      return { ...(event.snapshot ? fromSnapshot(event.snapshot) : state), connection: 'online', problem: null };
    case 'chat':
      return updateChat(state, event.chatId, (chat) => ({
        ...chat,
        loaded: true,
        turns: event.turns,
        items: event.items,
      }));
    case 'change':
      return applyChange(state, event.change);
  }
}

/** The status of a chat, for every place that shows it. */
export function chatStatus(chat: ChatState): Status {
  return statusOf({ turn: chat.turns.at(-1), ask: chat.items.find(waitsForUser) });
}

/** Everything that waits for the user, oldest first. */
export function needsYou(state: ClientState): { chat: Chat; item: AskItem }[] {
  return [...state.chats.values()]
    .flatMap(({ chat, items }) => items.filter(waitsForUser).map((item) => ({ chat, item })))
    .sort((a, b) => a.item.createdAt - b.item.createdAt);
}

export function waitsForUser(item: Item): item is AskItem {
  return (item.kind === 'question' || item.kind === 'approval' || item.kind === 'plan') && item.state === 'open';
}

function fromSnapshot(snapshot: Snapshot): ClientState {
  const chats = new Map<string, ChatState>();
  for (const chat of snapshot.chats) {
    chats.set(chat.id, {
      chat,
      loaded: false,
      turns: snapshot.turns.filter((turn) => turn.chatId === chat.id),
      items: snapshot.items.filter((item) => item.chatId === chat.id),
    });
  }
  return { ...emptyState, projects: snapshot.projects, agents: snapshot.agents, chats };
}

function applyChange(state: ClientState, change: Change): ClientState {
  switch (change.type) {
    case 'project':
      return { ...state, projects: replace(state.projects, change.project) };
    case 'agent':
      return { ...state, agents: replace(state.agents, change.agent) };
    case 'chat': {
      const { chat } = change;
      // A chat that is new to us is complete from here on: all its changes will follow.
      const known = state.chats.get(chat.id) ?? { chat, loaded: true, turns: [], items: [] };
      return { ...state, chats: new Map(state.chats).set(chat.id, { ...known, chat }) };
    }
    case 'chat-removed': {
      const chats = new Map(state.chats);
      chats.delete(change.chatId);
      return { ...state, chats };
    }
    case 'chat-restored': {
      const { chat, turns } = change;
      return { ...state, chats: new Map(state.chats).set(chat.id, { chat, loaded: false, turns, items: [] }) };
    }
    case 'turn':
      return updateChat(state, change.turn.chatId, (chat) => ({ ...chat, turns: insert(chat.turns, change.turn) }));
    case 'item':
      return updateChat(state, change.item.chatId, (chat) => ({ ...chat, items: insert(chat.items, change.item) }));
    case 'text':
      return updateChat(state, change.chatId, (chat) => {
        // In a chat that is not loaded, the start of the text may be missing. Loading brings all of it.
        const index = chat.items.findLastIndex((item) => item.id === change.itemId);
        const item = chat.items[index];
        if (item?.kind !== 'text') return chat;
        return { ...chat, items: chat.items.with(index, { ...item, text: item.text + change.text }) };
      });
  }
}

function updateChat(state: ClientState, chatId: string, update: (chat: ChatState) => ChatState): ClientState {
  const chat = state.chats.get(chatId);
  if (!chat) return state;
  const next = update(chat);
  return next === chat ? state : { ...state, chats: new Map(state.chats).set(chatId, next) };
}

function replace<T extends { id: string }>(list: T[], record: T): T[] {
  const index = list.findIndex((one) => one.id === record.id);
  return index === -1 ? [...list, record] : list.with(index, record);
}

function insert<T extends { id: string; number: number }>(list: T[], record: T): T[] {
  const index = list.findLastIndex((one) => one.number <= record.number);
  return list[index]?.id === record.id ? list.with(index, record) : list.toSpliced(index + 1, 0, record);
}
