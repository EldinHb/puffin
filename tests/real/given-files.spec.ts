import { expect } from '@playwright/test';
import { join } from 'node:path';
import type { TextItem } from '../../src/protocol/index.ts';
import { test, type RealApp } from './app.ts';

// One short turn with each real agent, on its cheapest model: does it really see what the user adds?
// The names of the files say nothing about what is in them.

async function sees(real: RealApp) {
  for (const name of ['shot.png', 'words.mp4', 'page.pdf']) real.files.push((await real.add(join(import.meta.dirname, '..', 'fixtures', name))).id);
  await real.start('Answer in three short lines: 1. the error code in the picture, 2. all words that the video shows, in order, 3. the amount in the PDF. Change nothing.');
  const asked = await real.answerAll(false);
  await real.until('Done');
  const message = real.chat.items.find((item): item is TextItem => item.kind === 'text' && item.from === 'user')!;
  const steps = real.chat.items.flatMap((item) => (item.kind === 'step' ? [`${item.state}: ${item.title} ${item.detail ?? ''}`] : []));
  console.log(JSON.stringify({ answer: real.text(), about: message.files?.map(({ about }) => about), steps, asked: asked.map(({ detail }) => detail) }, null, 1));
  expect(real.text()).toContain('4172');
  expect(real.text()).toMatch(/mango[^]*river[^]*candle/i);
  expect(real.text()).toContain('318');
  expect(asked).toEqual([]); // It may read them in every mode.
}

test('real claude: sees a screenshot, a video and a PDF of one message', ({ real }) => sees(real));

test('real codex: sees a screenshot, a video and a PDF of one message', async ({ codex: real }) => {
  await real.open();
  await sees(real);
});

test('real antigravity: sees a screenshot, a video and a PDF of one message', async ({ antigravity: real }) => {
  await real.open();
  await sees(real);
});
