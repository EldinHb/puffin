import { usedBy, type ApprovalItem, type ChatState, type Item, type StepItem, type Turn, type Usage } from '../../protocol/index.ts';
import { listed } from '../lib/text.ts';

export interface TurnView {
  turn: Turn;
  items: Item[];
}

/** Whether the agent has a turn. It may also be waiting for the user. */
export const isWorking = ({ turns }: ChatState) => turns.at(-1)?.state === 'working';

/** Whether the agent works, or its team. */
export const isAtWork = (chat: ChatState) => isWorking(chat) || chat.chat.team?.state === 'working';

const before = new WeakMap<Turn, TurnView>();

/** The items of each turn. A turn in which nothing changed gives the same object again, so it is not drawn again. */
export function turnsOf({ turns, items }: ChatState): TurnView[] {
  const byTurn = new Map<string, Item[]>();
  for (const item of items) {
    const list = byTurn.get(item.turnId);
    if (list) list.push(item);
    else byTurn.set(item.turnId, [item]);
  }
  return turns.map((turn) => {
    const own = byTurn.get(turn.id) ?? [];
    const old = before.get(turn);
    if (old && old.items.length === own.length && old.items.every((item, index) => item === own[index])) return old;
    const view = { turn, items: own };
    before.set(turn, view);
    return view;
  });
}

/** What comes of a turn, and stands below it. */
const AFTER = ['result', 'pull-request', 'review', 'round', 'watch'] as const;
type AfterItem = Extract<Item, { kind: (typeof AFTER)[number] }>;
export const isAfter = (item: Item): item is AfterItem => (AFTER as readonly string[]).includes(item.kind);

export type SaidItem = Exclude<Item, StepItem | AfterItem>;

/** What stands in the conversation, in order. What the user allowed in a row is one list. */
export function saidIn(items: Item[]): (SaidItem | ApprovalItem[])[] {
  const all: (SaidItem | ApprovalItem[])[] = [];
  for (const item of items) {
    if (item.kind === 'step' || isAfter(item)) continue;
    const last = all.at(-1);
    if (item.kind !== 'approval' || !item.allowed) all.push(item);
    else if (Array.isArray(last) && !last.at(-1)!.wentToAuto) last.push(item);
    else all.push([item]);
  }
  return all;
}

/** Why something the agent asked never got an answer. */
export function whyUnanswered({ state, stoppedBy }: Turn): string {
  if (state === 'stopped' && stoppedBy === 'limit') return 'Not answered, because the chat reached its limit';
  if (state === 'stopped') return stoppedBy === 'engine' ? 'Not answered, because the engine stopped' : 'Not answered, because you stopped the agent';
  if (state === 'failed') return 'Not answered, because the agent had a problem';
  return state === 'done' ? 'Not answered, because the agent went on without it' : 'Not answered';
}

/**
 * The models that worked beside or instead of the chosen one, or null when there were none. A plan is
 * said to be theirs only when it can be nobody else's: one other model, that came first.
 */
export function otherModels({ models, chosenModel }: Turn, items: Item[]): string | null {
  if (chosenModel === null) return null;
  const others = models.filter((name) => name !== chosenModel);
  if (!others.length) return null;
  const isPlanner = others.length === 1 && models[0] === others[0] && items.some(({ kind }) => kind === 'plan');
  const verb = isPlanner ? 'Planned with' : others.length < models.length ? 'Also used' : 'Used';
  return `${verb} ${listed(others)}`;
}

export interface TotalUse extends Usage {
  /** Whether a finished turn has no known price, for example because the agent was killed. */
  isPartial: boolean;
}

/** What the chat and its team used, also in turns that were rewound. Dollars are of the turns with a known price, and null when there are none. */
export function totalUse(chat: Pick<ChatState, 'chat' | 'turns' | 'team'>): TotalUse | null {
  const used = usedBy(chat);
  return used && { ...used, isPartial: [chat, ...(chat.team?.workers ?? [])].flatMap(({ turns }) => turns).some(({ usage, state }) => usage?.dollars === null && state !== 'working') };
}
