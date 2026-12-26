import type { AgentModel, LimitItem } from '../../protocol/index.ts';
import type { MenuItem } from '../shell/state.ts';

// Where a chat stops and asks, in dollars.

export const LIMITS = [2, 5, 10, 25];
const STEP = 5;

export const money = (amount: number) => `$${Number.isInteger(amount) ? amount : amount.toFixed(2)}`;
export const limitName = (limit: number | null) => (limit === null ? 'No limit' : `Stop at ${money(limit)}`);

/** Why a limit does nothing with this model. */
export const whyNoLimit = (model: AgentModel | null | undefined) => (model && !model.hasPrice ? `Puffin does not know what ${model.name} costs, so a limit does not work.` : null);

export interface LimitChoice {
  limit: number | null;
  isNow: boolean;
  cannot: string | null;
}

/** `used` is what the chat already used, and `more` another amount to offer. */
export function limitChoices(now: number | null, used: number, why: string | null, more?: number): LimitChoice[] {
  if (why) return [{ limit: null, isNow: true, cannot: null }];
  const all = [...new Set([...LIMITS, ...(now === null ? [] : [now]), ...(more === undefined ? [] : [more])])].sort((a, b) => a - b);
  return [...all, null].map((limit) => ({ limit, isNow: limit === now, cannot: limit !== null && limit <= used ? 'This chat already used more.' : null }));
}

export const limitItems = (choices: LimitChoice[], why: string | null, pick: (limit: number | null) => void): MenuItem[] => [
  { head: why ?? 'Stop and ask me at' },
  ...choices.map(({ limit, isNow, cannot }): MenuItem => ({ text: limit === null ? 'No limit' : money(limit), checked: isNow, cannot, run: () => pick(limit) })),
];

/** The next limit to propose, which is always more than was used. */
export function raised({ limit, used }: Pick<LimitItem, 'limit' | 'used'>): number {
  return limit + STEP * Math.max(1, Math.floor((used - limit) / STEP) + 1);
}
