import type { Agent } from '../../protocol/index.ts';

export type Subscription = NonNullable<Agent['subscription']>;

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
