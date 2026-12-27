import { expect, test } from 'vitest';
import type { Step } from '../src/engine/agents/agent.ts';
import { AutoCheck } from '../src/engine/agents/auto-check.ts';

function check() {
  const steps = new Map<string, Step>();
  return { auto: new AutoCheck({ ownStep: (key, step) => void steps.set(key, step) }), steps };
}

test('three commands that Auto could not check come to the user, the others are refused, and that is said once', () => {
  const { auto, steps } = check();
  expect([auto.refusal(), auto.refusal(), auto.refusal()]).toEqual([null, null, null]);
  expect(steps.size).toBe(0);
  expect(auto.refusal()).toContain('Nobody judged it unsafe.');
  expect(auto.refusal()).toContain('does not answer now');
  expect([...steps.values()]).toMatchObject([{ title: 'Auto’s check does not answer now', state: 'failed', about: expect.stringContaining('choose another mode') as string }]);
});

test('what Claude Code refused by itself is one line, and nothing when it refused nothing', () => {
  const { auto, steps } = check();
  auto.refusedByItself(0);
  expect(steps.size).toBe(0);
  auto.refusedByItself(1);
  auto.refusedByItself(4);
  expect([...steps.values()].map(({ about }) => about)).toEqual(['Claude Code refused 4 actions that it could not check. To decide about them yourself, choose another mode.']);
});
