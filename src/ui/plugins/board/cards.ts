import { COLUMNS, type ChatState, type ClientState, type Column } from '../../../protocol/index.ts';
import { engineState } from '../../client.ts';
import type { IconName } from '../../icons/icons.ts';
import { isRecord } from '../../lib/check.ts';
import { savedStore } from '../../lib/saved.ts';
import { lookInPlan, peopleBefore, rowOf } from '../../team/members.ts';
import type { Look } from '../../team/specialists.ts';

// What is on the board: the tasks of teams, and those of a plan that waits for the user.

export interface Card {
  id: string;
  chatId: string;
  chatTitle: string;
  /** Null for one of a plan that was not approved yet. */
  taskId: string | null;
  title: string;
  /** Who does it. */
  worker: string;
  look: Look;
  isWorking: boolean;
  text: string;
  column: Column;
  /** What waits for the user in the chat, with its picture. */
  asks: { itemId: string; icon: IconName } | null;
}

const WEEK = 7 * 24 * 60 * 60 * 1000;

function planned(lead: ChatState): Card[] {
  const { chat, items } = lead;
  const item = items.findLast((one) => one.kind === 'team');
  if (item?.kind !== 'team' || item.state !== 'open') return [];
  const about = { chatId: chat.id, chatTitle: chat.title, taskId: null, isWorking: false, text: 'Waits for your yes', column: 'plan', asks: { itemId: item.id, icon: 'checklist' } } as const;
  return item.tasks.map(({ title, worker }) => ({ ...about, id: `${item.id}/${title}`, title, worker, look: lookInPlan(item, worker, peopleBefore(lead, item)) }));
}

function cardsOf(lead: ChatState, now: number): Card[] {
  const { chat, team, items } = lead;
  const result = items.findLast((one) => one.kind === 'result');
  const all = (team?.tasks ?? []).flatMap((task): Card[] => {
    const { title, worker, look, status, asks } = rowOf(lead, task);
    if (status.state === 'thrown-away') return [];
    // An older one does not have the moment that it was accepted.
    if (status.state === 'accepted' && now - (result?.acceptedAt ?? result?.createdAt ?? 0) > WEEK) return [];
    const icon = asks !== result?.id ? 'shield' : status.icon === 'problem' ? 'error' : 'check_circle';
    return [{ id: task.id, chatId: chat.id, chatTitle: chat.title, taskId: task.id, title, worker, look, isWorking: status.state === 'working', text: status.text, column: status.column, asks: asks ? { itemId: asks, icon } : null }];
  });
  return [...planned(lead), ...all];
}

/** Of one project, the newest chat first, so that no card moves because somebody wrote something. */
export const boardOf = ({ chats }: Pick<ClientState, 'chats'>, projectId: string | undefined, now: number): Card[] =>
  [...chats.values()]
    .filter(({ chat }) => chat.projectId === projectId && !chat.forPull)
    .sort((a, b) => b.chat.createdAt - a.chat.createdAt)
    .flatMap((one) => cardsOf(one, now));

export const inColumns = (cards: Card[]) => COLUMNS.map((column) => ({ ...column, cards: cards.filter((one) => one.column === column.id) }));

/** The chat whose tasks are shown alone, by project. */
export const onlyChat = savedStore<Record<string, string>>('board-chat', {}, (saved) =>
  isRecord(saved) ? (Object.fromEntries(Object.entries(saved).filter(([, one]) => typeof one === 'string')) as Record<string, string>) : null,
);

/** On all boards, for the palette. */
export const allCards = (now: number) => engineState().projects.flatMap(({ id }) => boardOf(engineState(), id, now));
