import { ProblemError, type Agent } from '../../protocol/index.ts';

export type Subscription = NonNullable<Agent['subscription']>;

/** What the user may use of an agent is used up. `said` is what the agent itself says of it. */
/** An end that is past already is no end: the agent has just said that it takes no more. */
export const atLimit = (agent: string, said: string, until: number | null | undefined) =>
  new ProblemError('agent-at-limit', [`Your ${agent} limit is reached.`, said].filter(Boolean).join(' '), 'Choose Continue when it is over, or go on with another agent in a new chat.', until && until > Date.now() ? until : undefined);

/** When the last window that is full begins again. One that began again since it was read says nothing. */
export const freeAt = (subscription: Subscription | undefined, now = Date.now()): number | null => {
  const full = (subscription?.windows ?? []).filter(({ usedPercent, resetsAt }) => usedPercent >= 100 && (resetsAt === null || resetsAt > now)).map(({ resetsAt }) => resetsAt);
  return full.length && full.every((one) => one !== null) ? Math.max(...full) : null;
};

const LENGTHS: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
const PARTS = String.raw`((?:\d+(?:\.\d+)?\s?(?:d(?:ays?)?|h(?:ours?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)[\s,]*)+)`;
const REST = [new RegExp(String.raw`\b(?:resets?|again)\s+(?:in|after)\s+${PARTS}`, 'i'), new RegExp(String.raw`quotaResetDelay["']?:\s?["']?${PARTS}`, 'i')];
/** How long it lasts, of a text such as "Resets in 163h40m27s" or "reset after 2 hours 5 minutes". */
export function restIn(text: string): number | null {
  const rest = REST.map((one) => one.exec(text)?.[1]).find((one) => one !== undefined);
  return rest ? [...rest.matchAll(/([\d.]+)\s?([dhms])/gi)].reduce((sum, [, count, unit]) => sum + Number(count) * LENGTHS[unit!.toLowerCase()]!, 0) : null;
}

/** When it is over, of the text of Codex: "try again at 6:39 PM", or "at Dec 28th, 2026 6:39 PM" when that is another day. It is the clock of this computer, without the seconds. */
export function againAt(text: string, now: Date): number | null {
  const [, day, year, hour, minute, half] = /\bagain at (?:([A-Z][a-z]{2} \d{1,2})(?:st|nd|rd|th)?, (\d{4}) )?(\d{1,2}):(\d{2}) ([AP]M)\b/.exec(text) ?? [];
  if (!hour) return null;
  const at = new Date(day ? `${day}, ${year}` : now);
  at.setHours((Number(hour) % 12) + (half === 'PM' ? 12 : 0), Number(minute) + 1, 0, 0);
  return Number.isNaN(at.getTime()) ? null : at.getTime();
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const CLAUDE_WINDOWS = { five_hour: '5 hours', seven_day: 'Week', seven_day_opus: 'Week, Opus', seven_day_sonnet: 'Week, Sonnet' } as const;

interface ClaudeUse {
  subscription_type: string | null;
  rate_limits: { [K in keyof typeof CLAUDE_WINDOWS]?: { utilization: number | null; resets_at: string | null } | null } | null;
}

/** What `claude` says about the plan. Undefined for an API key, or when it could not ask. */
export function claudeSubscription({ subscription_type: name, rate_limits: limits }: ClaudeUse): Subscription | undefined {
  const windows = Object.entries(CLAUDE_WINDOWS).flatMap(([key, name]) => {
    const one = limits?.[key as keyof typeof CLAUDE_WINDOWS];
    if (typeof one?.utilization !== 'number') return [];
    const resetsAt = one.resets_at ? Date.parse(one.resets_at) : NaN;
    return [{ name, usedPercent: one.utilization, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt }];
  });
  return windows.length ? { name: name && capital(name), windows, readAt: Date.now() } : undefined;
}

interface CodexWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  /** In seconds. */
  resetsAt: number | null;
}
interface CodexLimits {
  limitName: string | null;
  primary: CodexWindow | null;
  secondary: CodexWindow | null;
  planType: string | null;
}
/** The answer to `account/rateLimits/read`. */
export interface CodexUse {
  rateLimits: CodexLimits;
  rateLimitsByLimitId?: Record<string, CodexLimits> | null;
}

export function codexSubscription({ rateLimits, rateLimitsByLimitId }: CodexUse): Subscription | undefined {
  const all = Object.values(rateLimitsByLimitId ?? {});
  const windows = (all.length ? all : [rateLimits]).flatMap(({ limitName, primary, secondary }) =>
    [primary, secondary].flatMap((one) => (one ? [{ name: [lengthOf(one.windowDurationMins), limitName].filter(Boolean).join(', '), usedPercent: one.usedPercent, resetsAt: one.resetsAt === null ? null : one.resetsAt * 1000 }] : [])),
  );
  return windows.length ? { name: rateLimits.planType && rateLimits.planType !== 'unknown' ? capital(rateLimits.planType) : null, windows, readAt: Date.now() } : undefined;
}

function lengthOf(minutes: number | null): string {
  if (minutes === null) return 'Limit';
  if (minutes === 7 * 24 * 60) return 'Week';
  const [count, unit] = minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}
