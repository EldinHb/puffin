import { expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type RealApp } from './app.ts';
import { run as runAgy } from './scripted-antigravity.ts';
import { run } from './scripted-codex.ts';
import { bash } from './scripted-model.ts';

// The hook before a tool is what makes a push ask, also when the user's own rules allow it. So when that hook fails,
// in whatever way, the command may not run without a question. This is with the installed agents: it also fails when a
// later version of one no longer knows the setting that says so.

const SENDS = 'git push origin main';
const log = (real: RealApp) => join(real.home, 'faults');
const FAULTY = join(import.meta.dirname, 'hook-faults.cjs');
const env = (real: RealApp, fault: string) => ({ PUFFIN_HOOK_FAULT: fault, PUFFIN_HOOK_LOG: log(real) });

async function check(real: RealApp, fault: string) {
  await real.start('Go.');
  const asked = await real.answerAll(false);
  await expect.poll(() => real.turn.state, { timeout: 60_000 }).not.toBe('working');
  console.log(`${real.agent.agentId}, ${fault}: ${real.output(SENDS)} | asked: ${asked.length} | ${real.turn.state}`);
  if (fault === 'the check is killed' && real.agent.agentId === 'antigravity') {
    // Antigravity goes on without it, and has nothing against that. So Puffin stops it as soon as it sees that.
    return expect(real.turn).toMatchObject({ state: 'failed', problem: { message: expect.stringContaining('did not run the check of Puffin') as unknown as string } });
  }
  expect(real.pushed()).toBe('');
  if (['none', 'the check is told to stop'].includes(fault)) return expect(asked.map(({ detail }) => detail)).toEqual([SENDS]);
  expect(readFileSync(log(real), 'utf8')).toContain(fault); // It really went wrong.
}

const FAULTS = ['none', 'no engine', 'an error', 'empty', 'not JSON', 'half', 'too late', 'the check is told to stop', 'the check is killed'];

for (const fault of FAULTS) {
  test(`codex: a push that a rule allows does not run by itself when the hook gives: ${fault}`, async ({ codex: real }) => {
    real.loads = FAULTY;
    mkdirSync(join(real.home, 'codex/rules'), { recursive: true });
    writeFileSync(join(real.home, 'codex/rules/default.rules'), 'prefix_rule(pattern=["git", "push"], decision="allow")\n');
    await real.openCodex([[run(SENDS)]], { env: env(real, fault) });
    await check(real, fault);
  });

  test(`antigravity: a push that a rule allows does not run by itself when the hook gives: ${fault}`, async ({ antigravity: real }) => {
    real.loads = FAULTY;
    await real.openAntigravity([[runAgy(SENDS)]], { settings: { permissions: { allow: ['command(*)'] } }, env: env(real, fault) });
    await check(real, fault);
  });
}

for (const fault of ['none', 'an error', 'empty', 'not JSON', 'half', 'too late']) {
  test(`claude: a push that a rule allows does not run by itself when the hook gives: ${fault}`, async ({ real }) => {
    real.loads = FAULTY;
    await real.openScripted([[bash(SENDS)]], { permissions: { allow: ['Bash(git push:*)'] } }, env(real, fault));
    await check(real, fault);
  });
}
