import { expect, test } from 'vitest';
import { claudeSubscription, codexSubscription } from '../src/engine/agents/subscription.ts';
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
