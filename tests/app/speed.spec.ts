import { join } from 'node:path';
import { Store } from '../../src/engine/store.ts';
import { expect, makeHome, Puffin, removeHome, test } from './driver.ts';
import { LONG_REPLY } from '../../src/engine/agents/fake.ts';

const TURNS = 400;

/** Fills the data folder before the app starts, so that a test does not have to wait for 400 turns. */
function seedLongChat(home: string) {
  const store = new Store(home);
  const time = Date.now() - 1_000_000;
  store.write(() => {
    store.putProject({ id: 'garden', name: 'garden-planner', folder: join(home, 'garden-planner'), createdAt: time, noCheckpoints: null, trustedAt: time, brings: [], addresses: [], allowed: [], sandbox: false, noWorktrees: null, setup: null, test: null, copies: [] });
    store.putChat({
      id: 'long', projectId: 'garden', title: 'A year of work', agentId: 'fake', modelId: 'fake-large', effortId: 'medium', modeId: 'edits',
      createdAt: time, updatedAt: time, waiting: [], worktree: null, limit: null, used: null, rewoundAt: null, removedAt: null,
    });
    for (let number = 1; number <= TURNS; number++) {
      const id = `turn-${number}`;
      store.putTurn({
        id, chatId: 'long', number, state: 'done', stoppedBy: null, problem: null, startedAt: time, endedAt: time + 48_000, checkpointId: null, checkpointGaps: [],
        usage: { inputTokens: 1000, cachedTokens: 0, outputTokens: 100, dollars: 0.01 }, removedAt: null,
      });
      const item = { chatId: 'long', turnId: id, createdAt: time };
      store.putItem({ ...item, id: `ask-${number}`, number: number * 2, kind: 'text', from: 'user', text: `Question ${number}.` });
      store.putItem({ ...item, id: `answer-${number}`, number: number * 2 + 1, kind: 'text', from: 'agent', text: `Answer ${number}.\n\n${LONG_REPLY}` });
    }
  });
  store.close();
}

test(`a chat of ${TURNS} turns opens at once, scrolls smoothly and shows everything`, async () => {
  const home = makeHome();
  seedLongChat(home);
  const puffin = new Puffin(home);
  try {
    await puffin.open();
    const { page } = puffin;
    await page.locator('#rail').getByRole('button', { name: 'Projects and chats' }).click();
    const opened = await page.evaluate(async () => {
      const row = [...document.querySelectorAll<HTMLElement>('#side .item')].find((one) => one.textContent.includes('A year of work'))!;
      const start = performance.now();
      row.click();
      while (!document.querySelector('.turn')) await new Promise(requestAnimationFrame);
      return performance.now() - start;
    });
    await expect(puffin.view).toContainText(`Question ${TURNS}.`);

    // Scrolls up as fast as a hand can, all the way to the first turn. Nothing may jump on the way.
    const scrolled = await puffin.view.locator('.scroll').evaluate(async (view) => {
      const frames: number[] = [];
      let jumps = 0;
      let last = performance.now();
      while (view.scrollTop > 0 || !view.textContent.includes('Question 1.')) {
        const top = view.getBoundingClientRect().top;
        const mark = [...view.querySelectorAll('.turn')].find((one) => one.getBoundingClientRect().bottom > top)!;
        const before = mark.getBoundingClientRect().top;
        const by = Math.min(400, view.scrollTop);
        view.scrollTop -= by;
        await new Promise(requestAnimationFrame);
        if (Math.abs(mark.getBoundingClientRect().top - before - by) > 2) jumps++;
        frames.push(performance.now() - last);
        last = performance.now();
      }
      frames.sort((a, b) => a - b);
      return { frames: frames.length, jumps, half: frames[Math.floor(frames.length / 2)]!, most: frames[Math.floor(frames.length * 0.95)]!, worst: frames.at(-1)! };
    });
    console.log('long chat', { opened, ...scrolled });
    expect(opened).toBeLessThan(500);
    expect(scrolled.jumps).toBe(0);
    expect(scrolled.most).toBeLessThan(34);
    expect(puffin.errors).toEqual([]);
  } finally {
    await puffin.close();
    removeHome(home);
  }
});

test('typing stays quick while two chats stream', async ({ garden }) => {
  const { page } = garden;
  await garden.send('Give me a long reply');
  await garden.newChat();
  await garden.paneKey('|');
  await garden.send('Give me another long reply');
  await expect(page.locator('.busy:visible')).toHaveCount(2);

  // From each key until the frame with its letter is ready.
  await page.evaluate(() => {
    const times: number[] = [];
    (globalThis as unknown as { times: number[] }).times = times;
    document.addEventListener(
      'keydown',
      () => {
        const start = performance.now();
        requestAnimationFrame(() => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => times.push(performance.now() - start);
          port2.postMessage(null);
        });
      },
      { capture: true },
    );
  });
  const text = 'The quick brown fox jumps over the lazy dog, and then does it again. ';
  await garden.box.pressSequentially(text, { delay: 30 });
  await expect(garden.box).toHaveValue(text);
  await expect(page.locator('.busy:visible')).toHaveCount(2); // They were busy all the time.
  const times = (await page.evaluate(() => (globalThis as unknown as { times: number[] }).times)).sort((a, b) => a - b);
  const at = (share: number) => Number(times[Math.floor((times.length - 1) * share)]!.toFixed(1));
  console.log('typing', { keys: times.length, half: at(0.5), most: at(0.95), worst: at(1) });
  expect(times).toHaveLength(text.length);
  expect(at(0.95)).toBeLessThan(50);
});
