import type { BridgeEvent } from './bridge.ts';
import type { Change, Snapshot } from './messages.ts';
import type { Problem } from './problem.ts';
import type { Plugin } from './plugins.ts';
import type { Agent, AskItem, Chat, Item, LimitItem, LowRoom, Project, Prompt, PullRequestItem, Repository, ResultItem, ReviewItem, Turn, Usage, WatchItem } from './records.ts';
import { statusOf, testsOf, type Status } from './status.ts';

/** A chat as the window knows it. */
export interface ChatState {
  chat: Chat;
  /** Until this is true, turns and items hold only the last turn, what waits for the user, and the last result. */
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
  /** Of all projects and chats. Find one with repositoryOf. */
  repositories: Repository[];
  agents: Agent[];
  plugins: Plugin[];
  prompts: Prompt[];
  chats: ReadonlyMap<string, ChatState>;
  /** The disk is nearly full, and what Puffin keeps takes a part of it. Say it, and offer the list of `listKept`. */
  lowRoom: LowRoom | null;
}

export const emptyState: ClientState = {
  connection: 'connecting',
  problem: null,
  projects: [],
  repositories: [],
  agents: [],
  plugins: [],
  prompts: [],
  chats: new Map(),
  lowRoom: null,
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
    case 'plugin':
    case 'plugin-ended':
      return state; // For who follows it, and not for all.
  }
}

/** The status of a chat, for every place that shows it. */
export function chatStatus(chat: ChatState): Status {
  return statusOf({ turn: chat.turns.at(-1), need: needsOf(chat)[0], result: chat.items.findLast((item) => item.kind === 'result') });
}

/** The repositories of a project or a chat, in order. The first is where the agent starts. */
export function repositoriesOf(state: Pick<ClientState, 'repositories'>, { repositories }: Pick<Project | Chat, 'repositories'>): Repository[] {
  return repositories.flatMap(({ repositoryId }) => state.repositories.find(({ id }) => id === repositoryId) ?? []);
}

/** What a chat used up to now, with the turn that is going on. Null when nothing was reported. */
export function usedBy({ chat, turns }: Pick<ChatState, 'chat' | 'turns'>): Usage | null {
  const now = turns.at(-1)?.state === 'working' ? turns.at(-1)!.usage : null;
  return chat.used && now ? addUsage(chat.used, now) : (chat.used ?? now);
}

/** Dollars count where they are known. Nothing beside something unknown is not an amount. */
export function addUsage(one: Usage, other: Usage): Usage {
  const isUnknown = (one.dollars === null || other.dollars === null) && !one.dollars && !other.dollars;
  return {
    inputTokens: one.inputTokens + other.inputTokens,
    cachedTokens: one.cachedTokens + other.cachedTokens,
    outputTokens: one.outputTokens + other.outputTokens,
    dollars: isUnknown ? null : (one.dollars ?? 0) + (other.dollars ?? 0),
  };
}

export type NeedsYouItem = AskItem | LimitItem | ResultItem | PullRequestItem | ReviewItem | WatchItem;

/** Everything that waits for the user, oldest first. */
export function needsYou(state: Pick<ClientState, 'chats'>): { chat: Chat; item: NeedsYouItem }[] {
  return [...state.chats.values()]
    .flatMap((chat) => needsOf(chat).map((item) => ({ chat: chat.chat, item })))
    .sort((a, b) => a.item.createdAt - b.item.createdAt);
}

/** A result only asks for attention when the work is over: not while the agent or the tests run, and not after a stop. */
function needsOf({ turns, items }: ChatState): NeedsYouItem[] {
  const isOver = turns.at(-1)?.state === 'done';
  return items.filter((item): item is NeedsYouItem => {
    if (item.kind === 'limit' || item.kind === 'pull-request' || item.kind === 'review' || item.kind === 'watch') return item.state === 'open';
    if (item.kind === 'result') return item.state === 'partly-accepted' || (item.state === 'open' && isOver && testsOf(item) !== 'running');
    return waitsForUser(item);
  });
}

/** Whether the agent waits for an answer to this during its turn. */
export function waitsForUser(item: Item): item is AskItem {
  return (item.kind === 'question' || item.kind === 'approval' || item.kind === 'plan' || item.kind === 'repository') && item.state === 'open';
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
  return { ...emptyState, projects: snapshot.projects, repositories: snapshot.repositories, agents: snapshot.agents, plugins: snapshot.plugins, prompts: snapshot.prompts, chats, lowRoom: snapshot.lowRoom };
}

function applyChange(state: ClientState, change: Change): ClientState {
  switch (change.type) {
    case 'project':
      return { ...state, projects: replace(state.projects, change.project) };
    case 'repository':
      return { ...state, repositories: replace(state.repositories, change.repository) };
    case 'agent':
      return { ...state, agents: replace(state.agents, change.agent) };
    case 'plugin':
      return { ...state, plugins: replace(state.plugins, change.plugin) };
    case 'plugin-removed':
      return { ...state, plugins: state.plugins.filter(({ id }) => id !== change.pluginId) };
    case 'prompt':
      return { ...state, prompts: replace(state.prompts, change.prompt) };
    case 'prompt-removed':
      return { ...state, prompts: state.prompts.filter(({ id }) => id !== change.promptId) };
    case 'low-room':
      return { ...state, lowRoom: change.lowRoom };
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
      const { chat, turns, items } = change;
      return { ...state, chats: new Map(state.chats).set(chat.id, { chat, loaded: false, turns, items }) };
    }
    case 'turns-removed':
      return updateChat(state, change.chatId, (chat) => {
        const gone = new Set(chat.turns.filter((turn) => turn.number >= change.from).map((turn) => turn.id));
        return {
          ...chat,
          turns: change.turns.reduce(insert, chat.turns.filter((turn) => !gone.has(turn.id))),
          items: change.items.reduce(insert, chat.items.filter((item) => !gone.has(item.turnId))),
        };
      });
    case 'turns-restored':
      return updateChat(state, change.chatId, (chat) => ({ ...chat, turns: change.turns.reduce(insert, chat.turns), items: change.items.reduce(insert, chat.items) }));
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
