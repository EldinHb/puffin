import { expect, test } from 'vitest';
import { againAt, claudeSubscription, codexSubscription, freeAt, restIn } from '../src/engine/agents/subscription.ts';
import { FakeAgent } from '../src/engine/agents/fake.ts';
import { agentThat, eventually, folder, online, start, startChat, stop } from './engine-client.ts';

test('what an agent says about the plan is each limit apart, and nothing when it does not say', () => {
  const resets_at = '2026-12-24T18:00:00.000Z';
  expect(claudeSubscription({ subscription_type: 'max', rate_limits: { five_hour: { utilization: 62, resets_at }, seven_day: { utilization: 8, resets_at: null }, seven_day_opus: null } })).toMatchObject({
    name: 'Max',
    windows: [{ name: '5 hours', usedPercent: 62, resetsAt: Date.parse(resets_at) }, { name: 'Week', usedPercent: 8, resetsAt: null }],
  });
  expect(claudeSubscription({ subscription_type: null, rate_limits: null })).toBeUndefined();

  const window = (usedPercent: number, windowDurationMins: number | null) => ({ usedPercent, windowDurationMins, resetsAt: 1000 });
  const main = { limitName: null, primary: window(10, 300), secondary: window(20, 10080), planType: 'plus' };
  const other = { limitName: 'Reviews', primary: window(30, 1440), secondary: null, planType: 'plus' };
  expect(codexSubscription({ rateLimits: main, rateLimitsByLimitId: { codex: main, reviews: other } })).toMatchObject({
    name: 'Plus',
    windows: [{ name: '5 hours', usedPercent: 10, resetsAt: 1_000_000 }, { name: 'Week', usedPercent: 20 }, { name: '1 day, Reviews', usedPercent: 30 }],
  });
  expect(codexSubscription({ rateLimits: { limitName: null, primary: null, secondary: null, planType: 'unknown' }, rateLimitsByLimitId: null })).toBeUndefined();
});

test('a limit is over when the last window that is full begins again, and nobody guesses it', () => {
  const window = (usedPercent: number, resetsAt: number | null) => ({ name: 'x', usedPercent, resetsAt });
  const at = (...windows: ReturnType<typeof window>[]) => freeAt({ name: 'Plus', windows, readAt: 0 }, 4);
  expect([at(window(100, 5), window(100, 9), window(40, 99)), at(window(99, 5)), at(window(100, 5), window(100, null)), freeAt(undefined)]).toEqual([9, null, null, null]);
  // It began again since that was read.
  expect([at(window(100, 3)), at(window(100, 3), window(100, 9))]).toEqual([null, 9]);
});

test('how long a limit lasts is read from what an agent says of it, and only from that', () => {
  const MINUTE = 60_000;
  expect(restIn('You have reached your quota. Resets in 163h40m27s.')).toBe((163 * 60 + 40) * MINUTE + 27_000);
  expect(restIn('Your quota will reset after 2 hours 5 minutes.')).toBe(125 * MINUTE);
  expect(restIn('Details: [map[metadata:map[quotaResetDelay:"1h2m3.5s"]]]')).toBe(62 * MINUTE + 3500);
  expect(restIn('{"quotaResetDelay": "45s"}')).toBe(45_000);
  for (const text of ['You exceeded your current quota.', 'It ran for 3 minutes.', 'Resets in a while.', 'Try again in May.']) expect(restIn(text), text).toBeNull();
});

test('the time that Codex names is on the clock of here, and never too early', () => {
  const now = new Date(2026, 11, 27, 16, 40, 12);
  expect(againAt('Upgrade to Pro, or try again at 6:39 PM.', now)).toBe(new Date(2026, 11, 27, 18, 40).getTime());
  expect(againAt('Try again at Jan 2nd, 2027 12:05 AM.', now)).toBe(new Date(2027, 0, 2, 0, 6).getTime());
  expect(againAt('Try again at 12:00 PM.', now)).toBe(new Date(2026, 11, 27, 12, 1).getTime());
  for (const text of ['Try again later.', 'It began again at 3.', 'Try again at Foo 99th, 2027 1:00 AM.']) expect(againAt(text, now), text).toBeNull();
});

test('the use of the subscription follows while an agent works', async () => {
  stop();
  const now = (usedPercent: number) => ({ name: 'Max', windows: [{ name: 'Week', usedPercent, resetsAt: null }], readAt: Date.now() });
  await start(0, agentThat((_, events) => {
    events.subscription(now(63));
    events.text('a', 'Done.');
    return Promise.resolve();
  }, async () => ({ ...(await new FakeAgent().describe()), subscription: now(62) })));
  const client = await online();
  await eventually(() => expect(client.state.agents[0]?.subscription?.windows[0]?.usedPercent).toBe(62));
  await startChat(client, folder);
  await eventually(() => expect(client.state.agents[0]?.subscription?.windows[0]?.usedPercent).toBe(63));
});
