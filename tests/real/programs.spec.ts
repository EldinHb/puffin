import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Program } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { run as runAgy } from './scripted-antigravity.ts';
import { run as runCodex } from './scripted-codex.ts';
import { bash } from './scripted-model.ts';

// What each real agent does with a server that it leaves running, with a scripted model, so free. It writes all the
// time: an agent that goes away can take the place where that goes with it.

const SERVER = `
  let count = 0;
  setInterval(() => console.log('still here', ++count), 100);
  require('http').createServer((_, answer) => answer.end('count ' + count)).listen(0, '127.0.0.1');
`;
const ready = (real: RealApp) => writeFileSync(join(real.project, 'server.cjs'), SERVER);
const programs = (real: RealApp) => real.chat.programs ?? [];
const answer = async ({ ports }: Program) => (await fetch(`http://127.0.0.1:${ports[0]}`)).text();
/** All that runs with the mark of an agent of this test. macOS shows the folder in what they run. */
const left = (real: RealApp) => execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((line) => /server\.cjs|app-server/.test(line) && line.includes(real.home));

/** One turn that starts it, one that hears of it, and Stop. */
async function goesOn(real: RealApp, requests: () => string, between?: () => Promise<void>) {
  await real.start('Go.');
  await real.answerAll(true);
  await real.until('Done');
  await expect.poll(() => programs(real).map(({ ports }) => ports.length), { timeout: 15_000 }).toEqual([1]);
  const [server] = programs(real);
  expect(server!.command).toBe('node server.cjs');
  const count = async () => Number((await answer(server!)).split(' ')[1]);
  const before = await count();
  await new Promise((done) => setTimeout(done, 3000));
  expect(await count()).toBeGreaterThan(before + 10); // It does not wait for a reader of what it writes.

  await real.ask('sendMessage', { chatId: real.chatId, text: 'Again.' });
  await expect.poll(() => real.chat.turns.length).toBe(2);
  await real.answerAll(true);
  await real.until('Done');
  expect(requests()).toContain(`http://localhost:${server!.ports[0]}`);
  expect(programs(real)).toEqual([server]);
  expect(await answer(server!)).toContain('count');
  await between?.();

  await real.ask('stopProgram', { chatId: real.chatId, programId: server!.id });
  await expect.poll(() => programs(real)).toEqual([]);
  await expect(answer(server!)).rejects.toThrow();
  await expect.poll(() => left(real)).toEqual([]);
}

for (const sandbox of [false, true]) {
  test(`claude: a server goes on after the turn${sandbox ? ', also from the sandbox' : ''}`, async ({ real }) => {
    real.sandbox = sandbox;
    ready(real);
    const model = await real.openScripted(({ text }) => (text.includes('Again.') || text.includes('tool_result') ? 'Ready.' : [bash('node server.cjs > "$TMPDIR/server.log" 2>&1 < /dev/null &')]));
    await goesOn(real, () => model.requests.at(-1)!);
  });
}

test('codex: a server in an open session goes on after the turn, and nothing of Codex stays after Stop', async ({ codex: real }) => {
  ready(real);
  const model = await real.openCodex(({ results, text }) => (results || text.includes('Again.') ? 'Ready.' : [runCodex('node server.cjs', { yield_time_ms: 1000 })]));
  await goesOn(real, () => model.requests.at(-1)!, async () => {
    // The first thread belongs to the Codex that stayed. All later turns go on in one other.
    for (const count of [3, 4]) {
      await real.ask('sendMessage', { chatId: real.chatId, text: 'Again.' });
      await expect.poll(() => real.chat.turns.length).toBe(count);
      await real.until('Done');
    }
    const threads = readdirSync(join(real.home, 'codex/sessions'), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.jsonl'));
    expect(threads).toHaveLength(2);
  });
  expect(real.chat.items.find((item) => item.kind === 'step' && item.detail === 'node server.cjs')).toMatchObject({ state: 'done', about: 'This goes on after the turn.' });
});

test('antigravity: a server goes on after the turn', async ({ antigravity: real }) => {
  ready(real);
  const model = await real.openAntigravity(({ results, text }) => (results || text.includes('Again.') ? 'Ready.' : [runAgy('node server.cjs > "$TMPDIR/server.log" 2>&1 < /dev/null &')]));
  await goesOn(real, () => model.requests.at(-1)!);
});

test('antigravity: a server that it puts in the background itself goes on, and the turn ends', async ({ antigravity: real }) => {
  ready(real);
  const model = await real.openAntigravity(({ results, text }) => (results ? 'Ready.' : [text.includes('Again.') ? runAgy('echo second') : runAgy('node server.cjs', { WaitMsBeforeAsync: 500 })]));
  await goesOn(real, () => model.requests.at(-1)!);
  expect(real.chat.items.find((item) => item.kind === 'step' && item.detail === 'node server.cjs')).toMatchObject({ state: 'done', about: 'This goes on after the turn.' });
  // The next turn works as always beside the one that stayed, and that one said nothing more when its server was stopped.
  expect(real.output('echo second')).toContain('done: second');
  expect(real.text()).toBe('Ready.\nReady.');
});

test('antigravity: work in the background that is no server is waited for', async ({ antigravity: real }) => {
  await real.openAntigravity(({ results, text }) => (/built it/.test(text.split('echo').at(-1)!) ? 'It is built.' : results ? 'I wait for it.' : [runAgy('sleep 9; echo built it', { WaitMsBeforeAsync: 500 })]));
  await real.start('Go.');
  await real.answerAll(true);
  await real.until('Done');
  expect(real.turn.endedAt! - real.turn.startedAt).toBeGreaterThan(8000);
  expect(programs(real)).toEqual([]);
});

test('codex: a server behind `&` is ended by Codex, and it hears that before it says that it runs', async ({ codex: real }) => {
  ready(real);
  const model = await real.openCodex(({ results }) => (results ? 'Ready.' : [runCodex('nohup node server.cjs > /dev/null 2>&1 &')]));
  await real.start('Go.');
  await real.answerAll(true);
  await real.until('Done');
  expect(model.requests.at(-1)).toContain('Codex ends everything that a command puts in the background');
  expect(programs(real)).toEqual([]);
});

for (const agent of ['claude', 'codex'] as const) {
  test(`${agent}: a turn that only does short commands leaves nothing`, async ({ real, codex }) => {
    const one = agent === 'claude' ? real : codex;
    if (agent === 'claude') await one.openScripted([[bash('git status && (sleep 0.1 &)')]]);
    else await one.openCodex([[runCodex('git status')]]);
    await one.start('Go.');
    await one.answerAll(true);
    await one.until('Done');
    await new Promise((done) => setTimeout(done, 2500));
    expect(programs(one)).toEqual([]);
    expect(left(one)).toEqual([]);
  });
}

test('claude: a server goes on when the engine crashes, and ends when it is told to stop', async ({ real }) => {
  ready(real);
  await real.openScripted([[bash('node server.cjs > "$TMPDIR/server.log" 2>&1 < /dev/null &')]]);
  await real.start('Go.');
  await real.answerAll(true);
  await real.until('Done');
  await expect.poll(() => programs(real)[0]?.ports.length, { timeout: 15_000 }).toBe(1);
  const [server] = programs(real);
  const engine = real.enginePid();
  process.kill(engine, 'SIGKILL');
  await expect.poll(() => real.enginePid(), { timeout: 20_000 }).not.toBe(engine);
  await expect.poll(() => programs(real)).toEqual([server]);
  expect(await answer(server!)).toContain('count');
  await real.quit();
  expect(left(real)).toEqual([]);
});

test('codex: a server in its session ends with a crash of the engine, and the chat says so', async ({ codex: real }) => {
  ready(real);
  await real.openCodex(({ results }) => (results ? 'Ready.' : [runCodex('node server.cjs', { yield_time_ms: 1000 })]));
  await real.start('Go.');
  await real.answerAll(true);
  await real.until('Done');
  await expect.poll(() => programs(real)[0]?.ports.length, { timeout: 15_000 }).toBe(1);
  const engine = real.enginePid();
  process.kill(engine, 'SIGKILL');
  await expect.poll(() => real.enginePid(), { timeout: 20_000 }).not.toBe(engine);
  await expect.poll(() => left(real), { timeout: 15_000 }).toEqual([]);
  await expect.poll(() => real.chat.items.at(-1), { timeout: 15_000 }).toMatchObject({ title: 'Stopped a program', detail: 'node server.cjs' });
});
