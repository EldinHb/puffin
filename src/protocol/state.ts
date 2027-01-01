import type { BridgeEvent } from './bridge.ts';
import type { Change, Holdup, Snapshot } from './messages.ts';
import type { Problem } from './problem.ts';
import type { Plugin, PluginAsk } from './plugins.ts';
import type { Agent, AgentMessage, ApprovalItem, AskItem, Chat, Item, Later, LimitItem, LowRoom, Program, Project, Prompt, PullRequestItem, QuestionItem, Repository, ResultItem, ReviewItem, Summary, Task, Turn, Usage, WaitingMessage, WatchItem, WorkerMode } from './records.ts';
import { REMOTE_OFF, type RemoteState } from './remote.ts';
import type { Safeguard } from './safeguards.ts';
import type { Specialist, WithSpecialists } from './specialists.ts';
import { isSeenLater, statusOf, testsOf, waitWords, type Status } from './status.ts';

/** A chat as the window knows it. */
export interface ChatState {
  chat: Chat;
  /** Until this is true, turns and items hold only the last turn, what waits for the user, and the last result. */
  loaded: boolean;
  /** In order, as are the items. */
  turns: Turn[];
  items: Item[];
  /** Only when it has, or had, a team (`chat.team`), or when a specialist looked. Who is in the team of now has its `chat.team.itemId` in `lead.itemId`. */
  team?: TeamState;
  /** What its agent left running, oldest first. Not there when nothing runs. */
  programs?: Program[];
}

export interface TeamState {
  /** As chats of their own, with `chat.lead`. Use loadChat for all that one did. */
  workers: ChatState[];
  /** In the order of the plan, without what was dropped or rewound. */
  tasks: Task[];
  /** Null until loadMessages. */
  messages: AgentMessage[] | null;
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
  /** What panels of plugins ask an agent now: those that wait for a yes, and those that an agent answers. */
  pluginAsks: PluginAsk[];
  /** What holds back messages that wait, by chat. See `holdupOf`. */
  holdups: Holdup[];
  prompts: Prompt[];
  /** In the order of the page. For a lead: `specialistsFor`. */
  specialists: Specialist[];
  /** What new chats begin with. */
  withSpecialists: WithSpecialists;
  /** For new chats, with “By itself”. Null or not there when not chosen. */
  workersMode?: WorkerMode | null;
  /** Puffin's safeguards, for the chats in “Auto with Puffin's safeguards”. */
  safeguards: Safeguard[];
  /** Without the workers of teams: those are in the chat of their lead. Find any with `chatOf`. */
  chats: ReadonlyMap<string, ChatState>;
  /** The disk is nearly full, and what Puffin keeps takes a part of it. Say it, and offer the list of `listKept`. */
  lowRoom: LowRoom | null;
  /** What the user put away in the Inbox. */
  later: Later[];
  /** Null until the engine told it. */
  summary: Summary | null;
  /** Using Puffin from other devices: whether it is on, and which ones are paired. */
  remote: RemoteState;
}

export const emptyState: ClientState = {
  connection: 'connecting',
  problem: null,
  projects: [],
  repositories: [],
  agents: [],
  plugins: [],
  pluginAsks: [],
  holdups: [],
  prompts: [],
  specialists: [],
  withSpecialists: 'ask',
  safeguards: [],
  chats: new Map(),
  lowRoom: null,
  later: [],
  summary: null,
  remote: REMOTE_OFF,
};

/** The next state after an event. Everything that did not change keeps its identity, so React can skip it. */
export function nextState(state: ClientState, event: BridgeEvent): ClientState {
  switch (event.type) {
    case 'offline':
      return { ...state, connection: state.connection === 'connecting' ? 'connecting' : 'offline', problem: event.problem, pluginAsks: [], holdups: [] }; // The engine withdraws them too.
    case 'stuck':
      return { ...state, problem: event.problem };
    case 'refused':
      return { ...state, connection: 'offline', problem: event.problem, pluginAsks: [], holdups: [] };
    case 'welcome':
      return { ...(event.snapshot ? fromSnapshot(event.snapshot) : state), connection: 'online', problem: null, pluginAsks: [], holdups: [] }; // Those that are open come right after.
    case 'chat':
      return updateChat(state, event.chatId, (chat) => ({
        ...chat,
        loaded: true,
        turns: event.turns,
        items: event.items,
      }));
    case 'messages':
      return updateTeam(state, event.chatId, (team) => ({ ...team, messages: event.messages }));
    case 'change':
      return applyChange(state, event.change);
    case 'plugin-asks':
      return { ...state, pluginAsks: event.asks };
    case 'holdups':
      return { ...state, holdups: event.holdups };
    case 'plugin':
    case 'plugin-ended':
    case 'branches':
    case 'browser':
    case 'picture':
    case 'app-ask':
      return state; // For who follows it, and not for all.
  }
}

/** What holds back the messages that wait in this chat. Undefined when none waits, or when the turn is over: then `sendWaiting` sends them. */
export const holdupOf = ({ holdups }: Pick<ClientState, 'holdups'>, chatId: string): Holdup | undefined => holdups.find((one) => one.chatId === chatId);

/**
 * What a button of a plugin wrote does not go into a turn in which Puffin's own data can be open, so in one that the
 * user began it waits for a turn of its own.
 */
export const waitsForOwnTurn = ({ startedBy }: Pick<Turn, 'startedBy'>, { byPuffin }: Pick<WaitingMessage, 'byPuffin'>) => !!byPuffin && startedBy !== 'watch' && startedBy !== 'puffin';

/** A chat, or the one of a worker. */
export function chatOf({ chats }: Pick<ClientState, 'chats'>, id: string): ChatState | undefined {
  const chat = chats.get(id);
  if (chat) return chat;
  for (const { team } of chats.values()) {
    const worker = team?.workers.find((one) => one.chat.id === id);
    if (worker) return worker;
  }
  return undefined;
}

/** The status of a chat, for every place that shows it. */
export function chatStatus(chat: ChatState): Status {
  const status = statusOf({ turn: chat.turns.at(-1), need: needsOf(chat)[0], result: chat.items.findLast((item) => item.kind === 'result'), team: chat.chat.team });
  // The chat hears of its team just before its workers and tasks come.
  const { workers = [], tasks = [] } = chat.team ?? {};
  const isWaiting = chat.chat.team?.state === 'working' && status.state === 'working' && [chat, ...workers].every(({ turns }) => turns.at(-1)?.state !== 'working');
  const waiting = isWaiting ? tasks.find(({ waitsForAgent }) => waitsForAgent) : undefined;
  if (waiting) return { state: 'working', text: waitWords(waiting.waitsForAgent!), icon: 'limit' };
  const { goesOn } = chat.chat;
  // It stands still, and the user chose how it goes on. `goesOn` has when, or with which agent.
  return goesOn && status.state === 'failed' && goesOn.turnId === chat.turns.at(-1)?.id ? { state: 'stopped', text: goesOn.with ? 'Waits for another agent' : 'Goes on by itself', icon: 'limit' } : status;
}

/** The repositories of a project or a chat, in order. The first is where the agent starts. */
export function repositoriesOf(state: Pick<ClientState, 'repositories'>, { repositories }: Pick<Project | Chat, 'repositories'>): Repository[] {
  return repositories.flatMap(({ repositoryId }) => state.repositories.find(({ id }) => id === repositoryId) ?? []);
}

/** What a chat used up to now, with the turn that is going on and with its team. Null when nothing was reported. */
export function usedBy({ chat, turns, team }: Pick<ChatState, 'chat' | 'turns' | 'team'>): Usage | null {
  const now = turns.at(-1)?.state === 'working' ? turns.at(-1)!.usage : null;
  const all = [chat.used, now, ...(team?.workers ?? []).map(usedBy)].filter((one) => one !== null);
  return all.length ? all.reduce(addUsage) : null;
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

/** The worker of the team of this chat that an item is from. Undefined for the agent of the chat itself. */
export const workerOf = ({ team }: ChatState, item: Item): Chat | undefined => team?.workers.find(({ chat }) => chat.id === item.chatId)?.chat;

/** What the workers of the team of this chat ask the user, oldest first. Show it in this chat. */
export const teamAsks = ({ team }: ChatState): ApprovalItem[] =>
  (team?.workers ?? []).flatMap(({ items }) => items.filter((item): item is ApprovalItem => item.kind === 'approval' && item.state === 'open')).sort((a, b) => a.createdAt - b.createdAt);

/** What waits for the user in one chat and its team. A result only asks for attention when the work is over: not while an agent or the tests run, and not after a stop. */
/** What a chat asks the user. What a worker of a team asks is with the chat of its lead; `workerOf` says who. For all chats together there is `inboxOf`. */
export function needsOf(chat: ChatState): NeedsYouItem[] {
  const { turns, items } = chat;
  const last = turns.at(-1);
  const isOver = (last?.state === 'done' || isSeenLater(last)) && chat.chat.team?.state !== 'working';
  const own = items.filter((item): item is NeedsYouItem => {
    if (item.kind === 'limit' || item.kind === 'pull-request' || item.kind === 'review' || item.kind === 'watch') return item.state === 'open';
    // While the agent goes on, nobody has to hurry.
    if (isUnhurried(item)) return last?.state !== 'working' && chat.chat.team?.state !== 'working';
    if (item.kind === 'result') return item.state === 'partly-accepted' || (item.state === 'open' && isOver && testsOf(item) !== 'running');
    return waitsForUser(item);
  });
  // Its work may have to change with the answer.
  return [...teamAsks(chat), ...own.filter((item) => item.kind !== 'result'), ...own.filter((item) => item.kind === 'result')];
}

/** Whether the agent waits for an answer to this during its turn. */
export function waitsForUser(item: Item): item is AskItem {
  return ((item.kind === 'question' && item.meanwhile === undefined) || item.kind === 'approval' || item.kind === 'plan' || item.kind === 'repository' || item.kind === 'team') && item.state === 'open';
}

/** An open question that the agent does not wait for. */
export const isUnhurried = (item: Item): item is QuestionItem => item.kind === 'question' && item.meanwhile !== undefined && item.state === 'open';

/** All that a chat asks and that is still open, for above its reply box: first what holds up the agent, then the oldest. No finished work. */
export const asksOf = (chat: ChatState): NeedsYouItem[] => {
  const open = [...needsOf(chat).filter(({ kind }) => kind !== 'result'), ...chat.items.filter(isUnhurried)];
  const isHurried = (item: NeedsYouItem) => Number(waitsForUser(item));
  return [...new Set(open)].sort((a, b) => isHurried(b) - isHurried(a) || a.createdAt - b.createdAt);
};

/** The question that a message of the user answers now: the only thing that holds up the agent. Never an approval. */
export function answeredBy(items: Item[]): QuestionItem | null {
  const [one, ...others] = items.filter(waitsForUser);
  return one?.kind === 'question' && !others.length ? one : null;
}

function fromSnapshot(snapshot: Snapshot): ClientState {
  const chats = new Map(snapshot.chats.map((chat) => [chat.id, withRecords(chat, snapshot)]));
  return { ...emptyState, projects: snapshot.projects, repositories: snapshot.repositories, agents: snapshot.agents, plugins: snapshot.plugins, prompts: snapshot.prompts, specialists: snapshot.specialists, withSpecialists: snapshot.withSpecialists, workersMode: snapshot.workersMode, safeguards: snapshot.safeguards, chats, lowRoom: snapshot.lowRoom, later: snapshot.later, summary: snapshot.summary, remote: snapshot.remote };
}

/** A chat of which only the last things are known, with its team. */
function withRecords(chat: Chat, all: Pick<Snapshot, 'turns' | 'items' | 'workers' | 'tasks'> & Partial<Pick<Snapshot, 'programs'>>): ChatState {
  const only = <T extends { chatId: string }>(records: T[]) => records.filter(({ chatId }) => chatId === chat.id);
  const workers = all.workers.filter(({ lead }) => lead?.chatId === chat.id).map((worker) => withRecords(worker, all));
  const tasks = only(all.tasks).reduce(insertTask, []);
  const programs = only(all.programs ?? []);
  return { chat, loaded: false, turns: only(all.turns), items: only(all.items), ...((chat.team || workers.length || tasks.length) && { team: { workers, tasks, messages: null } }), ...(programs.length && { programs }) };
}

function applyChange(state: ClientState, change: Change): ClientState {
  switch (change.type) {
    case 'project':
      return { ...state, projects: replace(state.projects, change.project).sort((a, b) => a.createdAt - b.createdAt) }; // One that comes back stands where it was.
    case 'project-removed':
      return { ...state, projects: state.projects.filter(({ id }) => id !== change.projectId) };
    case 'repository':
      return { ...state, repositories: replace(state.repositories, change.repository) };
    case 'agent':
      return { ...state, agents: replace(state.agents, change.agent) };
    case 'plugin':
      return { ...state, plugins: replace(state.plugins, change.plugin) };
    case 'plugin-removed':
      return { ...state, plugins: state.plugins.filter(({ id }) => id !== change.pluginId) };
    case 'plugin-notice':
    case 'done':
      return state; // For who shows notifications, and the list of what was done.
    case 'prompt':
      return { ...state, prompts: replace(state.prompts, change.prompt) };
    case 'prompt-removed':
      return { ...state, prompts: state.prompts.filter(({ id }) => id !== change.promptId) };
    case 'specialists':
      return { ...state, specialists: change.specialists, withSpecialists: change.withSpecialists, workersMode: change.workersMode };
    case 'low-room':
      return { ...state, lowRoom: change.lowRoom };
    case 'safeguards':
      return { ...state, safeguards: change.safeguards };
    case 'later':
      return { ...state, later: change.later };
    case 'summary':
      return { ...state, summary: change.summary };
    case 'remote':
      return { ...state, remote: change.remote };
    case 'programs':
      return updateChat(state, change.chatId, (chat) => {
        const next = { ...chat, programs: change.programs };
        if (!change.programs.length) delete (next as ChatState).programs;
        return next;
      });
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
      return { ...state, chats: new Map(state.chats).set(change.chat.id, withRecords(change.chat, change)) };
    }
    case 'worker':
      return updateTeam(state, change.chat.lead!.chatId, (team) => {
        const known = team.workers.find(({ chat }) => chat.id === change.chat.id);
        const now = known ? { ...known, chat: change.chat } : { chat: change.chat, loaded: true, turns: [], items: [] };
        return { ...team, workers: known ? team.workers.map((one) => (one === known ? now : one)) : [...team.workers, now] };
      });
    case 'task':
      return updateTeam(state, change.task.chatId, (team) => ({ ...team, tasks: insertTask(team.tasks, change.task) }));
    case 'agent-message':
      return updateTeam(state, change.message.chatId, (team) => (team.messages ? { ...team, messages: withMessage(team.messages, change.message) } : team));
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
  if (!chat) return updateWorker(state, chatId, update);
  const next = update(chat);
  return next === chat ? state : { ...state, chats: new Map(state.chats).set(chatId, next) };
}

function updateWorker(state: ClientState, workerId: string, update: (chat: ChatState) => ChatState): ClientState {
  const lead = [...state.chats.values()].find(({ team }) => team?.workers.some(({ chat }) => chat.id === workerId));
  if (!lead) return state;
  const workers = lead.team!.workers.map((one) => (one.chat.id === workerId ? update(one) : one));
  if (workers.every((one, index) => one === lead.team!.workers[index])) return state;
  return updateTeam(state, lead.chat.id, (team) => ({ ...team, workers }));
}

function updateTeam(state: ClientState, chatId: string, update: (team: TeamState) => TeamState): ClientState {
  const chat = state.chats.get(chatId);
  if (!chat) return state;
  return { ...state, chats: new Map(state.chats).set(chatId, { ...chat, team: update(chat.team ?? { workers: [], tasks: [], messages: null }) }) };
}

function insertTask(list: Task[], task: Task): Task[] {
  const others = list.filter(({ id }) => id !== task.id);
  return task.droppedAt === null && !task.removedAt ? [...others, task].sort((a, b) => a.number - b.number) : others;
}

const withMessage = (list: AgentMessage[], message: AgentMessage) => (message.removedAt ? list.filter(({ id }) => id !== message.id) : insert(list, message));

function replace<T extends { id: string }>(list: T[], record: T): T[] {
  const index = list.findIndex((one) => one.id === record.id);
  return index === -1 ? [...list, record] : list.with(index, record);
}

function insert<T extends { id: string; number: number }>(list: T[], record: T): T[] {
  const index = list.findLastIndex((one) => one.number <= record.number);
  return list[index]?.id === record.id ? list.with(index, record) : list.toSpliced(index + 1, 0, record);
}
