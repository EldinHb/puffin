import type { Agent, Chat, Item, Later } from './records.ts';
import type { PluginWait } from './plugins.ts';
import { isUnhurried, needsOf, waitsForUser, type ChatState, type ClientState, type NeedsYouItem } from './state.ts';
import { resultStatus, statusOf } from './status.ts';

// The one list of what waits for the user. The Inbox, its number, and everything else that counts or lists it reads
// this. It is worked out from the state each time, so nothing in it can be old.

/** In the order of the Inbox: agents that cannot go on without you, then finished work, then pull requests, first your own. */
const KINDS = [
  'question', 'approval', 'plan', 'team', 'repository', 'limit', 'agent-limit', 'watch', 'stopped', 'stuck', 'failed', 'cut', 'plugin', 'result', 'answer',
  'pull-request', 'ready', 'to-merge', 'before', 'comments', 'changes-asked', 'check-failed', 'went-back', 'changed-after', 'review', 'asks-review', 'changed-often',
] as const;
export type WaitingKind = (typeof KINDS)[number];

export interface Waiting {
  /** Stays the same for as long as it is about the same thing, also after a restart. */
  id: string;
  /** Another one when the thing itself changed or happened again, so that what was put away for later comes back. */
  version: string;
  kind: WaitingKind;
  /** Null for what is of no project, such as a sign-in. */
  projectId: string | null;
  /** Null for what is no chat. */
  chatId: string | null;
  since: number;
  /** An agent stands still in the middle of its work until there is an answer. */
  agentWaits: boolean;
  /** For "agent-limit": which agent takes no more, and until when. Absent when the agent does not say when. `isOver`: it takes more again since then, and the chat still stands still. */
  limit?: { agentId: string; until?: number; isOver?: true };
  /** What asks, for everything in a chat but how a turn ended and a team that got stuck. */
  item?: NeedsYouItem;
  /** What a plugin that comes with Puffin waits for. */
  wait?: PluginWait & { pluginId: string };
}

/**
 * One line in the Inbox. Three or more of a kind in one project share one, and count as one, also when fewer are left. All chats
 * that stand still because their agent is at its limit share one for each agent, of whatever project: it is one thing, with one end.
 */
export interface WaitingRow {
  id: string;
  kind: WaitingKind;
  projectId: string | null;
  /** Of the oldest. */
  since: number;
  /** The oldest first. */
  all: Waiting[];
}

export interface Inbox {
  now: WaitingRow[];
  /** Questions that no agent waits for, while it works on. "When you have time". They do not count and give no notification. */
  whenTime: WaitingRow[];
  /** What the user put away. It does not count. */
  later: WaitingRow[];
}

type State = Pick<ClientState, 'chats' | 'plugins'> & { later: Later[] };

const ENOUGH = 3;

const waitsOfItem = (chat: Chat, item: NeedsYouItem): Waiting => ({
  id: item.id,
  version: item.kind === 'result' ? [resultStatus(item).text, item.problem?.message].join(' ') : 'open',
  kind: item.kind === 'watch' && item.why === 'ready' ? 'ready' : item.kind,
  projectId: chat.projectId,
  chatId: chat.id,
  since: item.createdAt,
  agentWaits: waitsForUser(item),
  item,
});

const AFTER_TURN = ['result', 'limit', 'pull-request', 'review'];
/** The user decided about what a turn left behind, and so has seen how that turn ended. */
export const isSettled = (item: Item) => 'state' in item && AFTER_TURN.includes(item.kind) && !['open', 'shown', 'replaced', 'partly-accepted'].includes(item.state);

/** By the state of a chat, which is another one with each change. So streaming in one chat does not look through all of them. */
const known = new WeakMap<ChatState, Waiting[]>();

/** By the state of a chat, as above. */
const unhurried = new WeakMap<ChatState, Waiting[]>();
function whenTimeOf(state: ChatState): Waiting[] {
  let found = unhurried.get(state);
  if (!found) {
    const needs = needsOf(state);
    unhurried.set(state, (found = state.items.filter(isUnhurried).filter((item) => !needs.includes(item)).map((item) => waitsOfItem(state.chat, item))));
  }
  return found;
}

function waitsOfChat(state: ChatState): Waiting[] {
  let waits = known.get(state);
  if (!waits) known.set(state, (waits = lookAt(state)));
  return waits;
}

/** Everything in one chat. Also what is no item: how the last turn ended, and a team that got stuck. */
function lookAt(state: ChatState): Waiting[] {
  const { chat, turns, items } = state;
  const needs = needsOf(state);
  // Work with an open question is one thing: the question. Once that is settled the result takes its place.
  const isAsked = needs.some(isUnhurried);
  if (needs.length) return needs.filter(({ kind }) => !isAsked || kind !== 'result').map((item) => waitsOfItem(chat, item));
  const turn = turns.at(-1);
  if (!turn) return [];
  const status = statusOf({ turn, need: undefined, result: items.findLast((item) => item.kind === 'result'), team: chat.team }).state;
  const one = (kind: WaitingKind, version = turn.id, since = turn.endedAt ?? turn.startedAt): Waiting[] => [{ id: `${kind}:${chat.id}`, version, kind, projectId: chat.projectId, chatId: chat.id, since, agentWaits: false }];
  // It can get stuck again while no turn of the lead came between.
  if (status === 'needs-you') return one('stuck', `${turn.id} ${chat.team?.stoppedAt ?? ''}`, chat.team?.stoppedAt);
  if (status === 'failed' && turn.problem?.code === 'agent-at-limit') {
    if (chat.goesOn?.turnId === turn.id) return []; // The user chose already.
    const { until } = turn.problem;
    // It is so for as long as it lasts, also when the user saw it. Without an end it goes as any other failure does.
    return until === undefined && chat.unread !== turn.id ? [] : one('agent-limit').map((it) => ({ ...it, limit: { agentId: chat.agentId, ...(until !== undefined && { until }) } }));
  }
  if (chat.unread !== turn.id || chat.forPull) return []; // What else went wrong there is told with the pull request.
  if (turn.continueDismissed) return []; // The user leaves it as it is, so there is nothing to offer.
  if (status === 'stopped') return turn.stoppedBy === 'engine' ? one('cut') : [];
  return status === 'failed' ? one('failed') : status === 'done' ? one('answer') : [];
}

const waitsOfPlugins = (plugins: ClientState['plugins']): Waiting[] =>
  plugins
    .filter(({ isOn, outside }) => isOn && !outside)
    .flatMap(({ id: pluginId, waits = [] }) => waits.map((wait) => ({ id: `${pluginId}:${wait.id}`, version: `${wait.since} ${wait.version}`, kind: wait.group ?? ('plugin' as const), projectId: wait.projectId, chatId: null, since: wait.since, agentWaits: false, wait: { ...wait, pluginId } })));

/**
 * When the limit is over nothing goes on by itself, so the chat stays here until the user dealt with it. What Puffin runs
 * by itself does go on. Null when it is not there any more.
 */
function atNow(one: Waiting, { chats }: State, now: number): Waiting | null {
  if (one.limit?.until === undefined || one.limit.until > now) return one;
  const { chat, items } = chats.get(one.chatId!)!;
  const isDealtWith = items.some((item) => item.turnId === one.version && isSettled(item));
  return chat.byItself || isDealtWith ? null : { ...one, limit: { ...one.limit, isOver: true } };
}

/** `isSeen` leaves out what the user has in front of them at this moment. `lines`: the ids of the shared lines that were there already. Those stay one line until one thing is left in them. */
export function inboxOf(state: State, now: number, isSeen: (one: Waiting) => boolean = () => false, lines: ReadonlySet<string> = new Set()): Inbox {
  const later = new Map(state.later.filter(({ until }) => until > now).map((one) => [one.id, one.version]));
  const all = [...[...state.chats.values()].flatMap(waitsOfChat), ...waitsOfPlugins(state.plugins)].flatMap((one) => atNow(one, state, now) ?? []).filter((one) => !isSeen(one));
  const isLater = ({ id, version }: Waiting) => later.get(id) === version;
  const whenTime = [...state.chats.values()].flatMap(whenTimeOf).filter((one) => !isSeen(one));
  return { whenTime: rowsOf(whenTime.filter((one) => !isLater(one)), lines, 'time:'), now: rowsOf(all.filter((one) => !isLater(one)), lines), later: rowsOf([...all, ...whenTime].filter(isLater), lines, 'later:') };
}

/** `where` keeps the ids of shared lines apart. */
function rowsOf(all: Waiting[], lines: ReadonlySet<string>, where = ''): WaitingRow[] {
  const groups = new Map<string, Waiting[]>();
  // Since the same moment, as when the engine stopped: in the order of the chats, the oldest first.
  for (const one of all.sort((a, b) => a.since - b.since)) {
    const key = one.limit ? `${where}${one.limit.isOver ? 'limit-over' : 'limit'}:${one.limit.agentId}` : `${where}many:${one.kind}:${one.projectId ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), one]);
  }
  const rowOf = (id: string, members: Waiting[]): WaitingRow => ({ id, kind: members[0]!.kind, projectId: members.every(({ projectId }) => projectId === members[0]!.projectId) ? members[0]!.projectId : null, since: members[0]!.since, all: members });
  return [...groups]
    .flatMap(([key, members]) => (members.length >= ENOUGH || members[0]!.limit || (members.length > 1 && lines.has(key)) ? [rowOf(key, members)] : members.map((one) => rowOf(one.id, [one]))))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.since - b.since);
}

/** Whether an agent is at its limit as far as Puffin knows, with the end when that is known. For who is offered to go on with the work of another. */
export function limitOf({ agents, chats }: { agents: Pick<Agent, 'id' | 'subscription'>[]; chats: Iterable<Pick<ChatState, 'turns'> & { chat: Pick<Chat, 'agentId'> }> }, agentId: string, now: number): { until: number | null } | null {
  // A limit for a part, such as one model, has a comma in its name. The agent still works without it.
  const windows = agents.find(({ id }) => id === agentId)?.subscription?.windows ?? [];
  const full = windows.filter(({ name, usedPercent, resetsAt }) => usedPercent >= 100 && !name.includes(', ') && (resetsAt === null || resetsAt > now)).map(({ resetsAt }) => resetsAt);
  for (const { chat, turns } of chats) {
    const problem = turns.at(-1)?.problem;
    if (chat.agentId === agentId && problem?.code === 'agent-at-limit' && (problem.until ?? 0) > now) full.push(problem.until!);
  }
  return full.length ? { until: full.every((one) => one !== null) ? Math.max(...full) : null } : null;
}
