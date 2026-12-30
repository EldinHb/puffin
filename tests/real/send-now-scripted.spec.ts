import { expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { holdupOf } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { run as agyRun } from './scripted-antigravity.ts';
import { run as codexRun, THINKS } from './scripted-codex.ts';
import { bash } from './scripted-model.ts';

// A message that is sent while the agent works, with the real programs and a scripted model, so it costs nothing: when it reaches
// the model by itself, and what `sendWaitingNow` does.

/** A home folder of the test, so that no program writes in the user's. */
function ownHome(real: RealApp) {
  const home = join(real.home, 'program-home');
  mkdirSync(home, { recursive: true });
  return { HOME: home };
}
const openClaude = (real: RealApp, script: Parameters<RealApp['openScripted']>[0]) => real.openScripted(script, {}, ownHome(real));
const openCodex = (real: RealApp, script: Parameters<RealApp['openCodex']>[0]) => real.openCodex(script, { env: ownHome(real) });

/** Sends one while the agent works. It waits. */
async function add(real: RealApp, text: string) {
  await real.ask('sendMessage', { chatId: real.chatId, text });
  return real.chat.chat.waiting.at(-1)!.id;
}

const working = (real: RealApp, detail: string) => expect.poll(() => real.chat.items.some((item) => item.kind === 'step' && item.state === 'working' && item.detail?.includes(detail)), { timeout: 40_000 }).toBe(true);

const holdup = (real: RealApp) => holdupOf(real.state, real.chatId);

const sendNow = (real: RealApp, messageId: string) => real.ask('sendWaitingNow', { chatId: real.chatId, messageId });

/** One turn that was not stopped, and nothing is left to send. */
async function expectOneTurn(real: RealApp) {
  await real.until('Done');
  expect(real.chat.turns).toMatchObject([{ state: 'done', problem: null }]);
  expect(real.chat.chat.waiting).toEqual([]);
}

/** What the model was asked last, without what is only for a title. */
const asked = ({ requests }: { requests: string[] }) => requests.findLast((one) => one.includes('"tools"'))!;

test('claude: a command that only waits is ended for a message that is sent now', async ({ real }) => {
  real.modeId = 'full';
  const model = await openClaude(real, ({ text }) => (text.includes('APPLE') ? 'Heard it.' : [bash('sleep 30')]));
  await real.start('Go.');
  await working(real, 'sleep 30');
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ why: 'step', canSendNow: true, stops: 'command' });
  const from = Date.now();
  await sendNow(real, messageId);
  await expectOneTurn(real);
  expect(Date.now() - from).toBeLessThan(20_000); // Not after the command.
  expect(asked(model)).toContain('without stopping you');
  expect(real.text()).toContain('Heard it.');
});

test('claude: a command that writes is not ended, and two messages go with its result, in order', async ({ real }) => {
  real.modeId = 'full';
  const model = await openClaude(real, ({ results }) => (results ? 'Ready.' : [bash('sleep 4 && echo whole > made.txt')]));
  await real.start('Go.');
  await working(real, 'made.txt');
  const first = await add(real, 'APPLE');
  await add(real, 'BANANA');
  await expect.poll(() => holdup(real)).toMatchObject({ why: 'step', canSendNow: false });
  await expect(sendNow(real, first)).rejects.toThrow('cannot be ended halfway');
  await expectOneTurn(real);
  expect(real.read('made.txt')).toBe('whole\n');
  expect(asked(model).indexOf('APPLE')).toBeGreaterThan(-1);
  expect(asked(model).indexOf('BANANA')).toBeGreaterThan(asked(model).indexOf('APPLE'));
});

test('claude: a command that fails passes on what was written meanwhile', async ({ real }) => {
  real.modeId = 'full';
  const model = await openClaude(real, ({ results }) => [[bash('sleep 3 && false')], [bash('echo 2')]][results] ?? 'Ready.');
  await real.start('Go.');
  await working(real, 'false');
  await add(real, 'APPLE');
  await expectOneTurn(real);
  // With the request after the failed command, not only after the next one.
  expect(model.requests.filter((one) => one.includes('"tools"'))[1]).toContain('APPLE');
});

test('claude: a thought without tools is cut for a message that is sent now, and the turn goes on', async ({ real }) => {
  const model = await openClaude(real, ({ text }) => (text.includes('APPLE') ? 'Heard it.' : null));
  await real.start('Go.');
  await expect.poll(() => model.requests.filter((one) => one.includes('"tools"')).length, { timeout: 40_000 }).toBe(1);
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ canSendNow: true, stops: null });
  await sendNow(real, messageId);
  await expectOneTurn(real);
  expect(real.text()).toContain('Heard it.');
});

test('claude: a helper agent that only waits is ended for a message that is sent now', async ({ real }) => {
  real.modeId = 'full';
  await openClaude(real, ({ text, results }) => {
    if (!text.includes('Go.')) return results ? 'Looked.' : [bash('sleep 30')]; // The helper.
    if (text.includes('APPLE')) return 'Heard it.';
    return results ? 'Ready.' : [{ name: 'Agent', input: { description: 'Look around', prompt: 'Look around.', subagent_type: 'general-purpose' } }];
  });
  await real.start('Go.');
  await working(real, 'sleep 30');
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ canSendNow: true, stops: 'helper' });
  const from = Date.now();
  await sendNow(real, messageId);
  await expectOneTurn(real);
  expect(Date.now() - from).toBeLessThan(20_000);
  expect(real.text()).toContain('Heard it.');
  expect(real.chat.items.filter((item) => item.kind === 'step' && item.state === 'working')).toEqual([]);
});

test('codex: a command that only waits does not hold up a message that is sent now', async ({ codex: real }) => {
  real.modeId = 'full';
  const model = await openCodex(real, ({ text }) => (text.includes('APPLE') ? 'Heard it.' : [codexRun('sleep 30', { yield_time_ms: 30_000 })]));
  await real.start('Go.');
  await working(real, 'sleep 30');
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ canSendNow: true, stops: 'command' });
  const from = Date.now();
  await sendNow(real, messageId);
  await expect.poll(() => real.text(), { timeout: 20_000 }).toContain('Heard it.');
  expect(Date.now() - from).toBeLessThan(20_000);
  await expectOneTurn(real);
  expect(model.requests.at(-1)).toContain('without stopping you');
});

test('codex: a command that writes is not ended, and two messages go after it, in order', async ({ codex: real }) => {
  real.modeId = 'full';
  const model = await openCodex(real, ({ text }) => (text.includes('_output"') ? 'Ready.' : [codexRun('sleep 4 && echo whole > made.txt', { yield_time_ms: 30_000 })]));
  await real.start('Go.');
  await working(real, 'made.txt');
  const first = await add(real, 'APPLE');
  await add(real, 'BANANA');
  await expect.poll(() => holdup(real)).toMatchObject({ why: 'step', canSendNow: false });
  await expect(sendNow(real, first)).rejects.toThrow('cannot be ended halfway');
  await expectOneTurn(real);
  expect(real.read('made.txt')).toBe('whole\n');
  expect(model.requests.at(-1)!.indexOf('BANANA')).toBeGreaterThan(model.requests.at(-1)!.indexOf('APPLE'));
});

test('codex: a thought is cut for a message that is sent now', async ({ codex: real }) => {
  const model = await openCodex(real, ({ text }) => (text.includes('APPLE') ? 'Heard it.' : THINKS));
  await real.start('Go.');
  await expect.poll(() => model.requests.length, { timeout: 40_000 }).toBeGreaterThan(0);
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ canSendNow: true, stops: null });
  await sendNow(real, messageId);
  await expectOneTurn(real);
  expect(real.text()).toContain('Heard it.');
});

test('antigravity: a command that only waits is cancelled for a message that is sent now', async ({ antigravity: real }) => {
  real.modeId = 'full';
  const model = await real.openAntigravity(({ text }) => (text.includes('APPLE') ? 'Heard it.' : [agyRun('sleep 30')]));
  await real.start('Go.');
  await working(real, 'sleep 30');
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ canSendNow: true, stops: 'command' });
  const from = Date.now();
  await sendNow(real, messageId);
  await expectOneTurn(real);
  expect(Date.now() - from).toBeLessThan(20_000);
  expect(real.text()).toContain('Heard it.');
  expect(model.requests.at(-1)).toContain('without stopping you');
});

test('antigravity: a command that writes is not cancelled', async ({ antigravity: real }) => {
  real.modeId = 'full';
  const model = await real.openAntigravity(({ results }) => (results ? 'Ready.' : [agyRun('sleep 4 && echo whole > made.txt')]));
  await real.start('Go.');
  await working(real, 'made.txt');
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ why: 'step', canSendNow: false });
  await expect(sendNow(real, messageId)).rejects.toThrow('cannot be ended halfway');
  await expectOneTurn(real);
  expect(real.read('made.txt')).toBe('whole\n');
  expect(model.requests.at(-1)).toContain('APPLE');
});

test('antigravity: a thought is cancelled for a message that is sent now', async ({ antigravity: real }) => {
  const model = await real.openAntigravity(({ text }) => (text.includes('APPLE') ? 'Heard it.' : null));
  await real.start('Go.');
  await expect.poll(() => model.requests.length, { timeout: 40_000 }).toBeGreaterThan(0);
  const messageId = await add(real, 'APPLE');
  await expect.poll(() => holdup(real)).toMatchObject({ canSendNow: true, stops: null });
  await sendNow(real, messageId);
  await expectOneTurn(real);
  expect(real.text()).toContain('Heard it.');
});
