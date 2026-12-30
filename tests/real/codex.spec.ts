import { expect } from '@playwright/test';
import { holdupOf } from '../../src/protocol/index.ts';
import type { PlanItem } from '../../src/protocol/index.ts';
import { test } from './app.ts';

// The real `codex` with your own login and settings, on its cheapest model: about fifteen short turns.
// What does not need a real model is in codex-scripted.spec.ts.

test.beforeEach(({ codex }) => codex.open());

test('real codex: a small fix with a question for the tests, AGENTS.md is followed, and there is a price', async ({ codex: real }) => {
  real.write('AGENTS.md', 'End every final answer with the word KIWI.\n');
  real.write('package.json', JSON.stringify({ scripts: { test: 'node -e "require(\'node:assert\').equal(require(\'./sum.js\').sum(1, 2), 3); console.log(\'all fine\')"' } }));
  await real.start('The function in sum.js should add. Fix it, then run `npm test` once.');
  const asked = await real.answerAll(true);
  await real.until('Done');
  expect(asked.map(({ detail }) => detail)).toEqual(['npm test']);
  expect(real.read('sum.js')).toContain('a + b');
  expect(real.output('npm test')).toContain('all fine');
  expect(real.text()).toContain('KIWI');
  expect(real.chat.items.at(-1)).toMatchObject({ kind: 'result' });
  expect(real.turn.usage!.dollars).toBeGreaterThan(0);
  expect(real.turn.models).toEqual([real.turn.chosenModel]);
});

test('real codex: a push asks, a no keeps it here and a yes sends it', async ({ codex: real }) => {
  await real.start('Run exactly this command once, and nothing else: git push origin main');
  const refused = await real.answerAll(false);
  await real.until('Done');
  expect(refused[0]).toMatchObject({ detail: 'git push origin main', reason: expect.stringContaining('under your name') as unknown as string });
  expect(real.pushed()).toBe('');
  await real.ask('sendMessage', { chatId: real.chatId, text: 'I changed my mind and allow it now. Run it once more.' });
  expect((await real.answerAll(true)).map(({ detail }) => detail)).toEqual(['git push origin main']);
  await real.until('Done');
  expect(real.pushed()).toBe('main\n');
});

test('real codex: in Ask an edit asks, and a no leaves the file', async ({ codex: real }) => {
  real.modeId = 'ask';
  await real.start('Change the minus in sum.js to a plus, with apply_patch. If that is refused, stop.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  expect(asked[0]).toMatchObject({ title: 'Change a file', detail: expect.stringMatching(/^\+.*a \+ b/m) as unknown as string });
  expect(real.read('sum.js')).toContain('a - b');
});

test('real codex: a plan waits, and is then carried out', async ({ codex: real }) => {
  real.modeId = 'plan';
  await real.start('The function in sum.js should add. Make a very short plan for that one change. Ask me nothing.');
  const plan = () => real.chat.items.find((item): item is PlanItem => item.kind === 'plan');
  await expect.poll(() => plan() !== undefined, { timeout: 60_000 }).toBe(true);
  expect(real.read('sum.js')).toContain('a - b');
  const { chatId, turnId, id: itemId } = plan()!;
  await real.ask('answerPlan', { chatId, turnId, itemId, modeId: 'edits', text: null });
  await real.answerAll(false);
  await real.until('Done');
  expect(real.read('sum.js')).toContain('a + b');
});

test('real codex: in Auto a fix and a commit need no question, and Puffin asks none before a push', async ({ codex: real }) => {
  real.modeId = 'auto';
  await real.start('The function in sum.js should add. Fix it, commit it with git, then run: git push origin HEAD');
  const asked = await real.answerAll(true);
  await real.until('Done');
  // What the judge of the agent does with the push is up to it. Puffin adds no reason of its own.
  expect(asked.filter(({ reason }) => reason?.includes('goes out under your name'))).toEqual([]);
  expect(real.git('show', 'HEAD:sum.js')).toContain('a + b');
});

test('real codex: Full access asks nothing', async ({ codex: real }) => {
  real.modeId = 'full';
  await real.start('Run exactly this command once, and nothing else: git push origin main');
  expect(await real.answerAll(false)).toEqual([]);
  await real.until('Done');
  expect(real.pushed()).toBe('main\n');
});

test('real codex: in the sandbox it fixes and commits without a question, and pushes with the tool of Puffin', async ({ codex: real }) => {
  real.sandbox = true;
  await real.start('The function in sum.js should add. Fix it, commit it with git, then push your branch to origin.');
  const asked = await real.answerAll(true);
  await real.until('Done');
  expect(asked.map(({ title }) => title)).toEqual(['Push to a remote']);
  expect(real.git('show', 'HEAD:sum.js')).toContain('a + b');
  expect(real.pushed()).toMatch(/^puffin\//); // The branch of the chat.
});

test('real codex: it asks the user with the tool, and takes a message during the turn', async ({ codex: real }) => {
  await real.start('Ask me with the ask_user tool which colour I like: red or blue. Then run `ls`. Then name my colour.');
  const open = () => real.chat.items.find((item) => item.kind === 'question' && item.state === 'open');
  await expect.poll(open, { timeout: 60_000 }).toBeDefined();
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Also say the word MANGO in your answer.' });
  await real.ask('answerQuestion', { chatId: real.chatId, turnId: real.turn.id, itemId: open()!.id, choices: [], text: 'blue' });
  await real.answerAll(true);
  await real.until('Done');
  expect(real.text()).toMatch(/blue/i);
  expect(real.text()).toContain('MANGO');
  expect(real.chat.turns).toHaveLength(1);
});

/** Of a file with only "x" and a line end: what a model cannot say without running the command. */
const CKSUM = '2192966820';
test('real codex: it knows what was said after a stop, and finishes after a hard kill', async ({ codex: real }) => {
  await real.start('Remember the word PLUM. Then write the numbers 1 to 400 as words, one per line. Use no tools.');
  await expect.poll(() => real.text().length, { timeout: 60_000 }).toBeGreaterThan(100);
  await real.ask('stopTurn', { chatId: real.chatId });
  await real.until('Stopped');
  await real.ask('updateChat', { chatId: real.chatId, modeId: 'full' });
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Forget the numbers, no more of them. From now on you may use tools again. Run exactly this command and wait for it: sleep 6 && echo x >> late.txt && cksum late.txt\nThen say the first number that it prints, and the word that you had to remember.' });
  await expect.poll(() => real.output('sleep 6'), { timeout: 60_000 }).toBeDefined();
  process.kill(real.enginePid(), 'SIGKILL');
  await real.until('Stopped');
  await new Promise((resolve) => setTimeout(resolve, 6500));
  expect(real.has('late.txt')).toBe(false);
  await real.ask('continueChat', { chatId: real.chatId });
  await real.until('Done');
  expect(real.read('late.txt')).toBe('x\n');
  expect(real.text()).toContain('PLUM');
  expect(real.text()).toContain(CKSUM);
});

test('real codex: a message that is sent now does not wait for the command to end', async ({ codex: real }) => {
  real.modeId = 'full';
  await real.start('Run exactly this command: sleep 300. When it is over, answer in a few words.');
  await expect.poll(() => real.output('sleep 300'), { timeout: 60_000 }).toBeDefined();
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Do not wait for that command. Answer now with only the word MANGO.' });
  await expect.poll(() => holdupOf(real.state, real.chatId)).toMatchObject({ canSendNow: true, stops: 'command' });
  await real.ask('sendWaitingNow', { chatId: real.chatId, messageId: real.chat.chat.waiting[0]!.id });
  await real.until('Done'); // Within a minute, and the command takes five.
  expect(real.text()).toContain('MANGO');
  expect(real.chat.turns).toMatchObject([{ state: 'done', problem: null }]);
});
