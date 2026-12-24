import type { ChatState, Item, Turn, Usage } from '../../protocol/index.ts';

export interface TurnView {
  turn: Turn;
  items: Item[];
}

/** Whether the agent has a turn. It may also be waiting for the user. */
export const isWorking = ({ turns }: ChatState) => turns.at(-1)?.state === 'working';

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

/** Why something the agent asked never got an answer. */
export function whyUnanswered({ state, stoppedBy }: Turn): string {
  if (state === 'stopped') return stoppedBy === 'engine' ? 'Not answered, because the engine stopped' : 'Not answered, because you stopped the agent';
  if (state === 'failed') return 'Not answered, because the agent had a problem';
  return state === 'done' ? 'Not answered, because the agent went on without it' : 'Not answered';
}

/** What the turns used together. Dollars are of the turns with a known price, and null when there are none. */
export function totalUse(turns: Turn[]): Usage | null {
  const used = turns.flatMap(({ usage }) => usage ?? []);
  if (!used.length) return null;
  return used.reduce((sum, one) => ({
    inputTokens: sum.inputTokens + one.inputTokens,
    cachedTokens: sum.cachedTokens + one.cachedTokens,
    outputTokens: sum.outputTokens + one.outputTokens,
    dollars: sum.dollars === null ? one.dollars : sum.dollars + (one.dollars ?? 0),
  }));
}
