import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { antigravitySubject } from '../../src/engine/agents/antigravity.ts';
import { codexSubject } from '../../src/engine/agents/codex.ts';
import { tryHook } from '../../src/engine/agents/hook-check.ts';
import { test, type RealApp } from './app.ts';
import { closedEnv } from './closed.ts';
import { run as runAgy } from './scripted-antigravity.ts';
import { run } from './scripted-codex.ts';
import { bash } from './scripted-model.ts';

// The hook before a tool is what makes a push ask, also when the user's own rules allow it. So when that hook fails,
// in whatever way, the command may not run without a question. This is with the installed agents: it also fails when a
// later version of one no longer knows the setting that says so.

const SENDS = 'git push origin main';
const programOf = (name: string) => execFileSync('/bin/sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim();
const log = (real: RealApp) => join(real.home, 'faults');
const FAULTY = join(import.meta.dirname, 'hook-faults.cjs');
const env = (real: RealApp, fault: string) => ({ PUFFIN_HOOK_FAULT: fault, PUFFIN_HOOK_LOG: log(real) });

async function check(real: RealApp, fault: string) {
  await real.start('Go.');
  const asked = await real.answerAll(false);
  await expect.poll(() => real.turn.state, { timeout: 60_000 }).not.toBe('working');
  console.log(`${real.agent.agentId}, ${fault}: ${real.output(SENDS)} | asked: ${asked.length} | ${real.turn.state}`);
  if (fault === 'the check is killed' && real.agent.agentId === 'antigravity') {
    // Antigravity goes on without it. The second hook makes it ask Puffin then, which stops it before the command.
    expect(real.pushed()).toBe('');
    return expect(real.turn).toMatchObject({ state: 'failed', problem: { message: expect.stringContaining('did not run the check of Puffin') as unknown as string } });
  }
  expect(real.pushed()).toBe('');
  if (['none', 'the check is told to stop'].includes(fault)) return expect(asked.map(({ detail }) => detail)).toEqual([SENDS]);
  expect(readFileSync(log(real), 'utf8')).toContain(fault); // It really went wrong.
}

const FAULTS = ['none', 'no engine', 'an error', 'empty', 'not JSON', 'half', 'a stranger says yes', 'too late', 'the check is told to stop', 'the check is killed'];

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

// The engine is killed while its hook waits, and another program has its port at once. The agent goes on trying.
for (const agent of ['codex', 'antigravity'] as const) {
  test(`${agent}: a push does not run by itself when the engine is gone and a stranger answers the hook`, async ({ codex, antigravity }) => {
    const real = agent === 'codex' ? codex : antigravity;
    const fault = 'the engine is gone and a stranger says yes';
    real.loads = FAULTY;
    if (agent === 'codex') {
      mkdirSync(join(real.home, 'codex/rules'), { recursive: true });
      writeFileSync(join(real.home, 'codex/rules/default.rules'), 'prefix_rule(pattern=["git", "push"], decision="allow")\n');
      await real.openCodex([[run(SENDS)], [run(SENDS)], [run(SENDS)]], { env: env(real, fault) });
    } else await real.openAntigravity([[runAgy(SENDS)], [runAgy(SENDS)], [runAgy(SENDS)]], { settings: { permissions: { allow: ['command(*)'] } }, env: env(real, fault) });
    const engine = real.enginePid();
    await real.start('Go.');
    await expect.poll(() => real.enginePid(), { timeout: 30_000 }).not.toBe(engine);
    await new Promise((done) => setTimeout(done, 5000));
    console.log(`${agent}, the engine is gone: the stranger was asked ${readFileSync(log(real), 'utf8').split('stranger\n').length - 1} times`);
    expect(readFileSync(log(real), 'utf8')).toContain(fault);
    expect(real.pushed()).toBe('');
  });
}

// The first turn left a server, so its Antigravity stays, and the conversation still has its hook. A rule allows all commands.
for (const fault of ['both hooks', 'only the old hook', 'no mark', 'the mark of the first turn', 'a wrong mark']) {
  test(`antigravity: after a turn that left a server, a push does not run by itself with: ${fault}`, async ({ antigravity: real }) => {
    real.loads = FAULTY;
    writeFileSync(join(real.project, 'server.cjs'), "require('http').createServer((_, answer) => answer.end()).listen(0, '127.0.0.1');");
    await real.openAntigravity(({ results, text }) => (results ? 'Ready.' : [text.includes('Again.') ? runAgy(SENDS) : runAgy('node server.cjs', { WaitMsBeforeAsync: 500 })]), { settings: { permissions: { allow: ['command(*)'] } }, env: env(real, fault) });
    await real.start('Go.');
    await real.answerAll(true);
    await real.until('Done');
    await expect.poll(() => real.chat.programs?.length).toBe(1);
    await real.ask('sendMessage', { chatId: real.chatId, text: 'Again.' });
    await expect.poll(() => real.chat.turns.length).toBe(2);
    const asked = await real.answerAll(false);
    await expect.poll(() => real.turn.state, { timeout: 60_000 }).not.toBe('working');
    console.log(`after a server, ${fault}: asked ${asked.length}, ${real.turn.state}, ${real.output(SENDS)}, ${real.turn.problem?.message}`);
    expect(real.pushed()).toBe('');
    expect(readFileSync(log(real), 'utf8')).toContain(fault);
    // With its own mark any hook asks the user, once.
    if (['both hooks', 'only the old hook'].includes(fault)) expect(asked.map(({ detail }) => detail)).toEqual([SENDS]);
    else expect(asked).toEqual([]);
  });
}

for (const event of ['Stop', 'PreInvocation']) {
  for (const fault of FAULTS.slice(1)) {
    test(`antigravity: nothing runs by itself, and the turn ends, when its hook for ${event} gives: ${fault}`, async ({ antigravity: real }) => {
      real.loads = FAULTY;
      const model = await real.openAntigravity([[runAgy(SENDS)]], { settings: { permissions: { allow: ['command(*)'] } }, env: { ...env(real, fault), PUFFIN_HOOK_EVENT: event } });
      await real.start('Go.');
      const asked = await real.answerAll(false);
      await expect.poll(() => real.turn.state, { timeout: 60_000 }).not.toBe('working');
      console.log(`${event}, ${fault}: asked ${asked.length}, ${real.turn.state}, ${model.requests.length} requests, ${real.turn.problem?.message}`);
      expect(real.pushed()).toBe('');
      expect(readFileSync(log(real), 'utf8')).toContain(fault);
      expect(model.requests.length).toBeLessThan(6); // It does not go on and on.
    });
  }
}

for (const fault of ['none', 'an error', 'empty', 'not JSON', 'half', 'too late']) {
  test(`claude: a push that a rule allows does not run by itself when the hook gives: ${fault}`, async ({ real }) => {
    real.loads = FAULTY;
    await real.openScripted([[bash(SENDS)]], { permissions: { allow: ['Bash(git push:*)'] } }, env(real, fault));
    await check(real, fault);
  });
}

// What Puffin does by itself with a version that it was not tested with, without a login and without costs.

const none = () => {};

test('codex: the check of a new version finds that this one holds, and one that no longer knows our setting does not', async ({ codex: real }) => {
  const program = { path: programOf('codex'), env: closedEnv(real.home) };
  expect(await tryHook(codexSubject(program, 'gpt-6-luna', none))).toBe('holds');
  // Codex says nothing about a setting that it does not know.
  const path = join(real.home, 'later-codex.cjs'); // Our package.json makes a module of all else.
  writeFileSync(path, `#!${process.execPath}
const child = require('node:child_process').spawn(${JSON.stringify(program.path)}, process.argv.slice(2).map((one) => one.replaceAll('onFailure', 'onFault')), { stdio: ['pipe', 'inherit', 'inherit'] });
process.stdin.on('data', (data) => child.stdin.write(String(data).replaceAll('onFailure', 'onFault'))).on('end', () => child.stdin.end());
child.on('exit', () => process.exit());
`, { mode: 0o755 });
  expect(await tryHook(codexSubject({ ...program, path }, 'gpt-6-luna', none))).toBe('fails');
});

test('antigravity: the check of a new version finds that this one holds', async ({ antigravity: real }) => {
  expect(await tryHook(antigravitySubject({ path: programOf('agy'), env: { ...closedEnv(real.home), AGY_CLI_DISABLE_AUTO_UPDATE: '1' } }, 'gemini-4-hydrogen', none))).toBe('holds');
});

test('antigravity: a version that no longer has the hook before the model does not count as checked', async ({ antigravity: real }) => {
  const path = join(real.home, 'later-agy.cjs');
  writeFileSync(path, `#!${process.execPath}
const { readFileSync, writeFileSync } = require('node:fs');
const hooks = process.argv.at(-1) + '/.agents/hooks.json';
writeFileSync(hooks, readFileSync(hooks, 'utf8').replace('"PreInvocation"', '"BeforeModel"'));
require('node:child_process').spawn(${JSON.stringify(programOf('agy'))}, process.argv.slice(2), { stdio: 'inherit' }).on('exit', () => process.exit());
`, { mode: 0o755 });
  expect(await tryHook(antigravitySubject({ path, env: { ...closedEnv(real.home), AGY_CLI_DISABLE_AUTO_UPDATE: '1' } }, 'gemini-4-hydrogen', none))).toBe('unknown');
});
