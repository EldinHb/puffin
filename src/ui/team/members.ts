import { needsYou, taskStatus, teamAsks, usedBy, waitsForUser, type Chat, type ChatState, type Task, type TaskStatus, type TeamItem } from '../../protocol/index.ts';
import type { AgentShape } from '../components/Mark.tsx';
import type { IconName } from '../icons/icons.ts';

// Who is in a team and what each is at, for the card in the chat, the messages, a task and the board.

export interface Look {
  shape: AgentShape;
  icon: IconName;
}

export const LEAD: Look = { shape: 'a', icon: 'star' };
export const PUFFIN: Look = { shape: 'c', icon: 'settings' };

/** By what the lead called them. Only for a picture, so a name that says nothing gets a tool. */
const TRADES: [RegExp, IconName][] = [
  [/back|server|api|data|store|import/i, 'database'],
  [/front|interface|\bui\b|screen|design|web|page/i, 'web'],
  [/test|check/i, 'checklist'],
  [/doc|text|writ/i, 'description'],
];

/** `index` is the place among the workers, so that two beside each other never look the same. */
export const lookOf = (name: string, index: number, isReviewer: boolean): Look =>
  isReviewer ? { shape: 'd', icon: 'rule' } : { shape: index % 2 ? 'c' : 'b', icon: TRADES.find(([words]) => words.test(name))?.[1] ?? 'build' };

/** Those of the last team of this chat. An earlier one is over for good. */
export const workersOf = ({ chat, team }: ChatState): ChatState[] => (team?.workers ?? []).filter((one) => one.chat.lead?.itemId === chat.team?.itemId);

/** Who came with this card, as long as its team is the last one: the first plan, or more workers later. */
export function broughtBy(lead: ChatState, item: TeamItem): ChatState[] {
  const first = lead.items.find(({ id }) => id === lead.chat.team?.itemId);
  if (item.id !== first?.id && !(item.isMore && first && item.number > first.number)) return [];
  return workersOf(lead).filter(({ chat }) => item.workers.some(({ name }) => name === chat.lead!.name));
}

/** How many were in the team before this card, so that who joins gets the picture that it keeps. */
export function peopleBefore(lead: ChatState | undefined, item: TeamItem): number {
  if (!lead || !item.isMore) return 0;
  const all = workersOf(lead);
  const at = all.findIndex(({ chat }) => item.workers.some(({ name }) => name === chat.lead!.name));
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

/** The lead first. */
export function membersOf(lead: ChatState): Member[] {
  const stateOf = ({ turns, items }: ChatState) => {
    const state = turns.at(-1)?.state;
    return { isWorking: state === 'working', isBusy: state === 'working' && !items.some(waitsForUser), isStopped: state === 'stopped' };
  };
  return [
    { chat: lead.chat, name: 'Lead', look: LEAD, ...stateOf(lead) },
    ...workersOf(lead).map((one, index) => ({ chat: one.chat, name: one.chat.title, look: lookOf(one.chat.title, index, one.chat.lead!.isReviewer), ...stateOf(one) })),
  ];
}

export interface TaskRow {
  id: string;
  title: string;
  worker: string;
  look: Look;
  status: TaskStatus;
  /** What the user has to answer for it to go on: an approval, or the result. */
  asks: string | null;
}

export function rowOf(lead: ChatState, task: Task): TaskRow {
  const worker = membersOf(lead).find(({ chat }) => chat.id === task.workerId);
  const status = taskStatus(lead, task);
  const approval = teamAsks(lead).find(({ chatId }) => chatId === task.workerId && status.state === 'needs-you');
  // The work is over and waits to be accepted, in one result with that of the others.
  const isOver = lead.chat.team?.state === 'done' && status.column === 'finish' && !task.isReview;
  const result = isOver ? needsYou({ chats: new Map([[lead.chat.id, lead]]) }).find(({ item }) => item.kind === 'result')?.item : undefined;
  return { id: task.id, title: task.title, worker: worker?.name ?? '', look: worker?.look ?? lookOf('', 0, task.isReview), status, asks: (approval ?? result)?.id ?? null };
}

/** What one member used by itself. */
export const ownUse = ({ chat, turns }: ChatState) => usedBy({ chat, turns });
