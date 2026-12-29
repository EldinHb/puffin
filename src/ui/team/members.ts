import { isTaskDone, needsOf, taskStatus, teamAsks, usedBy, waitsForUser, workerOf, type Agent, type Chat, type ChatState, type Item, type Task, type TaskStatus, type TeamItem } from '../../protocol/index.ts';
import { isWider, type WiderMode } from './plan.ts';
import { lookOfSpecialist, tradeOf, type Look } from './specialists.ts';

// Who is in a team and what each is at, for the card in the chat, the messages, a task and the board.

/** What the user reads for the lead. Nobody explains “lead” on a screen. */
const YOUR_AGENT = 'Your agent';
/** A name in the middle of a sentence. */
export const inText = (name: string) => (name === YOUR_AGENT ? 'your agent' : name);
export const LEAD: Look = { shape: 'a', icon: 'star' };
export const PUFFIN: Look = { shape: 'c', icon: 'settings' };

interface Who {
  name: string;
  specialistId?: string | undefined;
  isReviewer: boolean;
}

/** A specialist looks the same everywhere. For others `index` is the place among the workers, so that two beside each other never look the same. */
export const lookOf = ({ name, specialistId, isReviewer }: Who, index: number): Look =>
  specialistId ? lookOfSpecialist(specialistId, name) : isReviewer ? { shape: 'd', icon: 'rule' } : { shape: index % 2 ? 'c' : 'b', icon: tradeOf(name) };

/** Of a member of a plan, before it is at work. */
export const lookInPlan = (item: TeamItem, name: string, there: number): Look => {
  const index = item.workers.findIndex((one) => one.name === name);
  return lookOf(item.workers[index] ?? { name, isReviewer: false }, there + index);
};

/** Those of the last team of this chat. An earlier one is over for good. */
export const workersOf = ({ chat, team }: ChatState): ChatState[] => (team?.workers ?? []).filter((one) => one.chat.lead?.itemId === chat.team?.itemId);

/**
 * Who came with this card, by the name in the plan, as long as its team is the last one: the first plan, or more workers later.
 * The user can have put another specialist in the place of one, with a name of its own. The task says who that is.
 */
export function broughtBy(lead: ChatState, item: TeamItem): Map<string, ChatState> {
  const first = lead.items.find(({ id }) => id === lead.chat.team?.itemId);
  if (item.id !== first?.id && !(item.isMore && first && item.number > first.number)) return new Map();
  const all = workersOf(lead);
  const came = new Map<string, ChatState>();
  const put = (name: string, one: ChatState | undefined) => void (one && ![...came.values()].includes(one) && came.set(name, one));
  for (const { title, worker } of item.tasks) {
    // A plan for more workers can give a task to one who was there.
    if (!item.workers.some(({ name }) => name === worker)) continue;
    const task = lead.team?.tasks.findLast((one) => one.title === title);
    if (!came.has(worker)) put(worker, all.find(({ chat }) => chat.id === task?.workerId));
  }
  const rest = () => item.workers.filter(({ name }) => !came.has(name));
  for (const { name } of rest()) put(name, all.find(({ chat }) => chat.lead!.name === name));
  for (const { name, isReviewer } of rest()) if (isReviewer) put(name, all.find((one) => one.chat.lead!.isReviewer && ![...came.values()].includes(one)));
  return came;
}

/** The wider mode that one of a team is in. Undefined in Ask and Accept edits, which are never named. */
export function widerModeOf(agents: Agent[], { agentId, modeId, lead }: Chat): WiderMode | undefined {
  const kind = agents.find(({ id }) => id === agentId)?.modes.find(({ id }) => id === modeId)?.kind;
  return lead && !lead.isReviewer && isWider(kind) ? kind : undefined;
}

/** Who in the team of now is wider than Accept edits. `builders` is how many change files. */
export function widerIn(lead: ChatState, agents: Agent[]): { builders: number; wider: { name: string; mode: WiderMode; isWorking: boolean }[] } {
  const builders = workersOf(lead).filter((one) => !one.chat.lead!.isReviewer);
  return {
    builders: builders.length,
    wider: builders.flatMap(({ chat, turns }) => {
      const mode = widerModeOf(agents, chat);
      return mode ? [{ name: chat.title, mode, isWorking: turns.at(-1)?.state === 'working' }] : [];
    }),
  };
}

/** How many were in the team before this card, so that who joins gets the picture that it keeps. */
export function peopleBefore(lead: ChatState | undefined, item: TeamItem): number {
  if (!lead || !item.isMore) return 0;
  const all = workersOf(lead);
  const came = [...broughtBy(lead, item).values()];
  const at = all.findIndex((one) => came.includes(one));
  return at < 0 ? all.length : at;
}

export interface Member {
  chat: Chat;
  name: string;
  look: Look;
  isWorking: boolean;
  /** It works, but not while it waits for the user. */
  isBusy: boolean;
  isStopped: boolean;
}

export interface Asker {
  /** The chat of the lead, where it asks. */
  chatId: string;
  name: string;
  look: Look;
}

/** Who of the team, or which specialist, asks this in the chat of the lead. */
export function askerOf(lead: ChatState, item: Item): Asker | undefined {
  const worker = workerOf(lead, item);
  if (!worker) return undefined;
  const index = workersOf(lead).findIndex(({ chat }) => chat.id === worker.id);
  return { chatId: lead.chat.id, name: worker.title, look: lookOf({ ...worker.lead!, name: worker.title }, Math.max(0, index)) };
}

/** The lead first. */
export function membersOf(lead: ChatState): Member[] {
  const stateOf = ({ turns, items }: ChatState) => {
    const state = turns.at(-1)?.state;
    return { isWorking: state === 'working', isBusy: state === 'working' && !items.some(waitsForUser), isStopped: state === 'stopped' };
  };
  return [
    { chat: lead.chat, name: YOUR_AGENT, look: LEAD, ...stateOf(lead) },
    ...workersOf(lead).map((one, index) => ({ chat: one.chat, name: one.chat.title, look: lookOf({ ...one.chat.lead!, name: one.chat.title }, index), ...stateOf(one) })),
  ];
}

export interface TaskRow {
  id: string;
  title: string;
  worker: string;
  look: Look;
  status: TaskStatus;
  isDone: boolean;
  /** What the user has to answer for it to go on: an approval, or the result. */
  asks: string | null;
  /** Its agent is at the limit of the subscription. `isAlone` when nobody else is at work meanwhile. */
  limit: { instead: NonNullable<Task['waitsForAgent']>['instead']; isAlone: boolean } | null;
}

export function rowOf(lead: ChatState, task: Task): TaskRow {
  const worker = membersOf(lead).find(({ chat }) => chat.id === task.workerId);
  const status = taskStatus(lead, task);
  const approval = teamAsks(lead).find(({ chatId }) => chatId === task.workerId && status.state === 'needs-you');
  // The work is over and waits to be accepted, in one result with that of the others.
  const isOver = lead.chat.team?.state === 'done' && status.column === 'finish' && !task.isReview;
  const result = isOver ? needsOf(lead).find(({ kind }) => kind === 'result') : undefined;
  const isAlone = !lead.team?.tasks.some((other) => other.id !== task.id && taskStatus(lead, other).state === 'working');
  return { id: task.id, title: task.title, worker: worker?.name ?? '', look: worker?.look ?? lookOf({ name: '', isReviewer: task.isReview }, 0), status, isDone: isTaskDone(lead, task), asks: (approval ?? result)?.id ?? null, limit: status.icon === 'limit' ? { instead: task.waitsForAgent?.instead ?? null, isAlone } : null };
}

/** What one member used by itself. */
export const ownUse = ({ chat, turns }: ChatState) => usedBy({ chat, turns });
