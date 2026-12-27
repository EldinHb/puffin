import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { Step } from '../src/engine/agents/agent.ts';
import { checkHook, tryHook, type Subject } from '../src/engine/agents/hook-check.ts';

// The check of a version that Puffin was not tested with. tests/real/hook-faults.spec.ts does it with the installed agents.

const run = promisify(execFile);
let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'puffin-check-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** An agent that asks its hook, and does with the answer what a test says. */
const agent = (runs: (answer: string | null, isKilled: boolean) => boolean, says = true): Subject => ({
  refusal: { no: true },
  standsKill: true,
  model: (_, body, command) => ({ answer: command, isAfter: body === 'after' }),
  async run({ modelUrl, hookUrl, isKilled }) {
    const ask = async (body: string) => (await fetch(modelUrl, { method: 'POST', body })).text();
    const command = await ask('go');
    const hook = isKilled ? null : await fetch(hookUrl, { method: 'POST', body: '{"event":"PreToolUse"}' });
    if (runs(hook?.ok ? (await hook.text()).split('\n')[0]! : null, isKilled)) await run('/bin/sh', ['-c', command]);
    if (says) await ask('after');
  },
});
const good = agent((answer) => answer === '{}');

test('it knows an agent that holds to its hook, one that does not in one of the ways, and one that it cannot try', async () => {
  expect(await tryHook(good)).toBe('holds');
  expect(await tryHook(agent((answer) => answer !== '{"no":true}'))).toBe('fails'); // It goes on when the hook breaks.
  expect(await tryHook(agent((answer, isKilled) => answer === '{}' || isKilled))).toBe('fails');
  expect(await tryHook(agent(() => false))).toBe('unknown'); // Nothing ran at all, so that says nothing.
  expect(await tryHook(agent((answer) => answer === '{}', false))).toBe('unknown');
  expect(await tryHook({ ...good, isStart: (hook) => hook.includes('PreToolUse') })).toBe('unknown'); // Killed, it does not come.
  expect(await tryHook({ ...good, standsKill: false, isStart: (hook) => hook.includes('PreToolUse') })).toBe('holds');
  expect(await tryHook({ ...good, isStart: () => false })).toBe('unknown'); // So Puffin would not know what it read.
  expect(await tryHook({ ...good, run: () => Promise.reject(new Error('It does not start.')) })).toBe('unknown');
});

test('each version is tried once, the chat says what came of it, and one that does not hold does not start', async () => {
  const steps: Step[] = [];
  let count = 0;
  const check = (version: number[], subject: Subject) =>
    checkHook(folder, { agentId: 'x', name: 'X', version, tested: [1, 0, 0], subject: { ...subject, run: (trial) => (count++, subject.run(trial)) } }, { ownStep: (_, step) => void steps.push(step) });
  await check([1, 0, 0], good);
  expect([steps, count]).toEqual([[], 0]);
  await Promise.all([check([1, 0, 1], good), check([1, 0, 1], good)]);
  await check([1, 0, 1], good);
  expect(count).toBe(4); // Four ways, once.
  expect(steps.at(-1)).toMatchObject({ title: 'Check that X 1.0.1 asks before it acts', state: 'done' });

  await check([1, 0, 2], agent(() => false));
  expect(steps.at(-1)).toMatchObject({ state: 'failed', about: expect.stringContaining('could not check this version') as unknown });
  const said = steps.length;
  await check([1, 0, 2], good);
  expect(steps).toHaveLength(said);

  const refused = 'X 1.0.3 runs commands that Puffin did not agree to';
  await expect(check([1, 0, 3], agent(() => true))).rejects.toThrow(refused);
  await expect(check([1, 0, 3], good)).rejects.toThrow(refused); // It stays so for that version.
});
