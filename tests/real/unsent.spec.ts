import { expect } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Item } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';
import { run as runAgy } from './scripted-antigravity.ts';
import { run } from './scripted-codex.ts';
import { bash } from './scripted-model.ts';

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
