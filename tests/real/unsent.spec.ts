import { expect } from '@playwright/test';
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import type { Item } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { standInsOf } from './closed.ts';
import { run as runAgy } from './scripted-antigravity.ts';
import { run } from './scripted-codex.ts';
import { bash, type Asked, type Call } from './scripted-model.ts';

// The user stops the turn in the instant that a message with a picture goes to the agent: Puffin still reads the picture.
// The message is in the chat by then, so the chat has to say that it is not sent, and it goes along with Continue, once.
// With the installed agents, and a model that follows a script.

const WORK = 'sleep 3';
const isNotice = (item: Item) => item.kind === 'step' && item.title === 'Your last message is not sent yet';

async function stopsInBetween(real: RealApp, open: (env: Record<string, string>) => Promise<{ requests: string[] }>) {
  const slow = join(real.home, 'slow');
  real.loads = join(import.meta.dirname, 'slow-files.cjs');
  const { requests } = await open({ PUFFIN_SLOW: slow });
  const { id } = await real.add(join(import.meta.dirname, '..', 'fixtures', 'shot.png'));
  await real.start('Go.');
  const answers = real.answerAll(true);
  await expect.poll(() => real.output(WORK), { timeout: 60_000 }).toContain('working');
  writeFileSync(slow, '');
  await real.ask('sendMessage', { chatId: real.chatId, text: 'The word is MANGO.', files: [id] });
  await expect.poll(() => real.chat.items.some((item) => item.kind === 'text' && item.text.includes('MANGO')), { timeout: 30_000, intervals: [20] }).toBe(true);
  expect(real.turn.state).toBe('working');
  await real.ask('stopTurn', { chatId: real.chatId });
  await answers;
  await expect.poll(() => real.turn.state, { timeout: 30_000 }).toBe('stopped');
  rmSync(slow);
  expect(requests.filter((one) => one.includes('MANGO'))).toEqual([]);
  expect(real.chat.items.filter(isNotice)).toHaveLength(1);

  await real.ask('continueChat', { chatId: real.chatId });
  await expect.poll(() => real.turn.number).toBe(2);
  await real.answerAll(true);
  await real.until('Done');
  expect(requests.at(-1)!.split('The word is MANGO.')).toHaveLength(2);
  expect(real.chat.items.filter(isNotice)).toHaveLength(1);
}

test('claude: a message that Stop came before goes along with Continue', ({ real }) => stopsInBetween(real, (env) => real.openScripted([[bash(WORK)]], {}, env)));
test('codex: a message that Stop came before goes along with Continue', ({ codex: real }) => stopsInBetween(real, (env) => real.openCodex([[run(WORK)]], { env })));
test('antigravity: a message that Stop came before goes along with Continue', ({ antigravity: real }) => stopsInBetween(real, (env) => real.openAntigravity([[runAgy(WORK)]], { env })));

// Here the agent has the message, and Stop comes before the model said anything about it. Whoever forgets it then, the next
// turn has it once, also when Puffin started again in between.
type Script = (asked: Asked) => Call[] | string | null;

async function stopsAfter(real: RealApp, open: (script: Script) => Promise<{ requests: string[] }>, work: Call, isDuring: boolean, wait: number | null, isKilled = false) {
  const MANGO = 'The word is MANGO.';
  const { requests } = await open(({ text, results }) => (text.includes('Which word?') ? 'Ready.' : text.includes(MANGO) ? null : isDuring && !results ? [work] : 'Ready.'));
  await real.start('Go.');
  if (isDuring) {
    void real.answerAll(true).catch(() => {});
    await expect.poll(() => real.output(WORK), { timeout: 60_000 }).toContain('working');
  } else await real.until('Done');
  await real.ask('sendMessage', { chatId: real.chatId, text: MANGO });
  await expect.poll(() => real.chat.items.some((item) => item.kind === 'text' && item.text === MANGO), { timeout: 30_000, intervals: [5] }).toBe(true);
  const isAsked = () => requests.some((one) => one.includes(MANGO));
  if (wait === null) await expect.poll(isAsked, { timeout: 30_000 }).toBe(true);
  else await new Promise((done) => setTimeout(done, wait));
  expect(real.turn.state).toBe('working');
  if (isKilled) process.kill(real.enginePid(), 'SIGKILL');
  else {
    await real.ask('stopTurn', { chatId: real.chatId });
    await expect.poll(() => real.turn.state, { timeout: 30_000 }).toBe('stopped');
  }
  const wasAsked = isAsked();
  await real.quit();
  await real.open(real.last);
  if (isKilled) await expect.poll(() => real.turn).toMatchObject({ state: 'stopped', stoppedBy: 'engine' });
  const { length } = requests;
  // After a crash it first looks at the copy.
  await expect(() => real.ask('sendMessage', { chatId: real.chatId, text: 'Which word?' })).toPass({ timeout: 20_000 });
  await expect.poll(() => real.turn.number).toBe(isDuring ? 2 : 3);
  await real.until('Done');
  const next = requests.slice(length).find((one) => one.includes('Which word?'))!;
  console.log(`${real.agent.agentId}, ${isKilled ? 'killed ' : ''}${isDuring ? 'during a turn' : 'a new turn'}, ${wait ?? 'the model has it'}: asked ${wasAsked}, notice ${real.chat.items.filter(isNotice).length}, in the next request ${next.split(MANGO).length - 1}`);
  // Killed in the instant that it goes there, nobody knows whether the agent has it. Then twice is better than never.
  const times = next.split(MANGO).length - 1;
  if (isKilled && wait !== null) expect([1, 2]).toContain(times);
  else expect(times).toBe(1);
}

const WAITS = process.env.WAITS?.split(',').map(Number) ?? [0];
for (const [isDuring, isKilled] of [[true, false], [false, false], [true, true]] as const) {
  for (const wait of [...WAITS, null]) {
    const name = `${isDuring ? 'a message during a turn' : 'the message of a new turn'} is there in the next, when ${isKilled ? 'the engine was killed' : 'Stop came'} ${wait === null ? 'before the model answered' : `${wait} ms after it`}`;
    test(`claude: ${name}`, ({ real }) => stopsAfter(real, (script) => real.openScripted(script), bash(WORK), isDuring, wait, isKilled));
    test(`codex: ${name}`, ({ codex: real }) => stopsAfter(real, (script) => real.openCodex(script), run(WORK), isDuring, wait, isKilled));
    test(`antigravity: ${name}`, ({ antigravity: real }) => stopsAfter(real, (script) => real.openAntigravity(script), runAgy(WORK), isDuring, wait, isKilled));
  }
}

// The agent takes a message, and its turn ends before it showed to have that. What stands between Puffin and the real
// program here makes that moment: it changes only the lines with this message.
const HELD = 'The word is KIWI.';

function between(real: RealApp, name: 'claude' | 'codex', toProgram: string, toPuffin = '') {
  const program = process.env.PATH!.split(delimiter).map((folder) => join(folder, name)).find((path) => existsSync(path))!;
  mkdirSync(standInsOf(real.home), { recursive: true });
  writeFileSync(join(standInsOf(real.home), name), `#!${process.execPath}
const { spawn } = require('node:child_process');
const child = spawn(${JSON.stringify(realpathSync(program))}, process.argv.slice(2), { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = (from, each) => require('node:readline').createInterface({ input: from }).on('line', each);
const send = (line) => child.stdin.write(line + '\\n');
const tell = (line) => process.stdout.write(line + '\\n');
const held = [];
const { existsSync, writeFileSync } = require('node:fs');
const isFirst = () => !existsSync(__filename + '-seen') && (writeFileSync(__filename + '-seen', ''), true); // Also after Continue.
lines(process.stdin, (line) => {
  if (line.includes(${JSON.stringify(HELD)}) && (held.length || isFirst())) { ${toProgram} }
  send(line);
}).on('close', () => child.stdin.end());
lines(child.stdout, (line) => { tell(line); ${toPuffin} });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('exit', (code) => process.exit(code ?? 1));
`, { mode: 0o755 });
}

async function endsBefore(real: RealApp, open: (script: Script) => Promise<{ requests: string[] }>, work: Call) {
  const { requests } = await open(({ results }) => (results ? 'Ready.' : [work]));
  await real.start('Go.');
  void real.answerAll(true).catch(() => {});
  await expect.poll(() => real.output(WORK), { timeout: 60_000 }).toContain('working');
  await real.ask('sendMessage', { chatId: real.chatId, text: HELD });
  return requests;
}
const timesIn = (request: string) => request.split(HELD).length - 1;

// Later than it gets to end when nothing is left.
test('claude: a message that goes to it just as it reports its end is still in this turn, once', async ({ real }) => {
  between(real, 'claude', 'held.push(line); return;', `if (line.includes('"type":"result"')) for (const late of held.splice(0)) setTimeout(() => send(late), 4000);`);
  const requests = await endsBefore(real, (script) => real.openScripted(script), bash(WORK));
  await real.until('Done');
  expect(timesIn(requests.at(-1)!)).toBe(1);
  expect(real.chat.turns).toHaveLength(1);
  expect(real.chat.items.filter(isNotice)).toHaveLength(0);
});

test('claude: with two such messages, it may work longer on the first than Puffin waits for a sign', async ({ real }) => {
  between(real, 'claude', 'held.push(line); return;', `if (line.includes('"type":"result"')) held.splice(0).forEach((late, index) => setTimeout(() => send(late), 500 + 1500 * index));`);
  const LONG = 'sleep 13; echo rested';
  const { requests } = await real.openScripted(({ text, results }) => (results === 0 ? [bash(WORK)] : results === 1 && text.includes(HELD) ? [bash(LONG)] : 'Ready.'));
  await real.start('Go.');
  void real.answerAll(true).catch(() => {});
  await expect.poll(() => real.output(WORK), { timeout: 60_000 }).toContain('working');
  await real.ask('sendMessage', { chatId: real.chatId, text: HELD });
  await real.ask('sendMessage', { chatId: real.chatId, text: `${HELD} And it is green.` });
  await real.until('Done');
  expect(real.output(LONG)).toContain('rested');
  expect(timesIn(requests.at(-1)!)).toBe(2);
  expect(real.chat.turns).toHaveLength(1);
  expect(real.chat.items.filter(isNotice)).toHaveLength(0);
});

test('claude: one that it never shows to have is said as not sent, and goes along with Continue', async ({ real }) => {
  between(real, 'claude', 'return;');
  const requests = await endsBefore(real, (script) => real.openScripted(script), bash(WORK));
  await expect.poll(() => real.turn.state, { timeout: 60_000 }).toBe('failed');
  expect(real.turn.problem?.message).toBe('Claude Code ended without looking at your message.');
  expect(real.chat.items.filter(isNotice)).toHaveLength(1);
  await real.ask('continueChat', { chatId: real.chatId });
  await expect.poll(() => real.turn.number).toBe(2);
  await real.until('Done');
  expect(timesIn(requests.at(-1)!)).toBe(1);
});

test('codex: a message that it took, and that its turn ended without, goes with one more, once', async ({ codex: real }) => {
  between(real, 'codex', 'tell(JSON.stringify({ id: JSON.parse(line).id, result: { turnId: JSON.parse(line).params.expectedTurnId } })); return;');
  const requests = await endsBefore(real, (script) => real.openCodex(script), run(WORK));
  await real.until('Done');
  expect(timesIn(requests.at(-1)!)).toBe(1);
  expect(real.chat.turns).toHaveLength(1);
  expect(real.chat.items.filter(isNotice)).toHaveLength(0);
});
