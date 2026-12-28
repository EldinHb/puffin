import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../src/engine/store.ts';
import { expect, makeHome, Puffin, removeHome, test } from './driver.ts';
import { aChat, aProject, aRepository } from '../records.ts';
import { LONG_REPLY } from '../../src/engine/agents/fake.ts';

const TURNS = 400;
const CHATS = 50;

/** Fills the data folder before the app starts, so that a test does not have to wait for 400 turns. */
function seedLongChat(home: string) {
  const store = new Store(home);
  const time = Date.now() - 1_000_000;
  store.write(() => {
    store.putRepository(aRepository('garden', { name: 'garden-planner', folder: join(home, 'garden-planner'), trustedAt: time }));
    store.putProject(aProject('garden', { name: 'garden-planner', createdAt: time }));
    store.putChat(aChat('long', 'garden', { title: 'A year of work', effortId: 'medium', createdAt: time, updatedAt: time }));
    for (let number = 1; number <= TURNS; number++) {
      const id = `turn-${number}`;
      store.putTurn({
        id, chatId: 'long', number, state: 'done', stoppedBy: null, problem: null, startedAt: time, endedAt: time + 48_000, checkpointId: null, checkpointGaps: [], models: ['Fake Large'], chosenModel: 'Fake Large',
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

/** From each key until the frame with its letter is ready. */
async function typingIn({ page, box }: Puffin) {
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
  await box.pressSequentially(text, { delay: 30 });
  await expect(box).toHaveValue(text);
  const times = (await page.evaluate(() => (globalThis as unknown as { times: number[] }).times)).sort((a, b) => a - b);
  expect(times).toHaveLength(text.length);
  const at = (share: number) => Number(times[Math.floor((times.length - 1) * share)]!.toFixed(1));
  return { keys: times.length, half: at(0.5), most: at(0.95), worst: at(1) };
}

test('typing stays quick while two chats stream', async ({ garden }) => {
  const { page } = garden;
  await garden.send('Give me a long reply');
  await garden.newChat();
  await garden.paneKey('|');
  await garden.send('Give me another long reply');
  await expect(page.locator('.busy:visible')).toHaveCount(2);
  const typed = await typingIn(garden);
  await expect(page.locator('.busy:visible')).toHaveCount(2); // They were busy all the time.
  console.log('typing', typed);
  expect(typed.most).toBeLessThan(50);
});

/** Each with three branches, of which two have a pull request. */
function seedManyChats(home: string) {
  mkdirSync(join(home, 'garden-planner'));
  const store = new Store(home);
  const time = Date.now() - 1_000_000;
  store.write(() => {
    store.putRepository(aRepository('garden', { name: 'garden-planner', folder: join(home, 'garden-planner'), trustedAt: time }));
    store.putProject(aProject('garden', { name: 'garden-planner', createdAt: time }));
    for (let number = 1; number <= CHATS; number++) {
      const branches = [1, 2, 3].map((at) => ({
        name: `fix/part-${at}-of-chat-${number}`, base: 'main', last: { title: `Part ${at}`, at: time },
        ...(at < 3 && { pull: { number: number * 10 + at, url: `https://github.com/garden/greenhouse/pull/${number * 10 + at}`, seenAt: time } }),
      }));
      const worktree = { folder: join(home, 'copies', String(number)), top: join(home, 'copies', String(number)), branch: `puffin/${number}`, target: branches[2]!.name, uncommitted: 0, missing: [], kept: [], identity: '', isReady: true };
      store.putChat(aChat(`chat-${number}`, 'garden', { title: `A job number ${number}`, worksInFolder: false, repositories: [{ repositoryId: 'garden', access: 'change', worktree, branches }], createdAt: time, updatedAt: time + number }));
    }
  });
  store.close();
}

test(`${CHATS} chats with their branches in the list cost nothing while an agent writes`, async () => {
  const home = makeHome();
  seedManyChats(home);
  const garden = new Puffin(home);
  try {
    await garden.open();
    const { page } = garden;
    await page.locator('#rail').getByRole('button', { name: 'Projects and chats' }).click();
    await expect(page.locator('#side [data-chat]')).toHaveCount(CHATS);
    await expect(page.locator('#side [data-chat] .line', { hasText: '3 branches' })).toHaveCount(CHATS);
    await page.locator('#side [data-chat="chat-7"]').click();
    const below = page.locator('#side').getByRole('group', { name: /^Branches of/ });
    await expect(below).toHaveCount(1); // Only of the open one.
    const folded = await page.evaluate(async () => {
      const start = performance.now();
      document.querySelector<HTMLElement>('#side [aria-label^="Hide the branches of"]')!.click();
      while (document.querySelector('#side [role=group][aria-label^="Branches of"]')) await new Promise(requestAnimationFrame);
      return performance.now() - start;
    });
    await page.locator('#side').getByRole('button', { name: /^Show the branches of/ }).click();
    await expect(below).toHaveCount(1);
    await garden.newChat();
    await garden.send('Give me a long reply');
    await garden.asked(); // Nobody saw yet what is in this folder.
    await garden.view.getByRole('button', { name: 'Trust this folder' }).click();
    await expect(garden.view.locator('.trust')).toHaveCount(0);
    await garden.box.press('Enter');
    await expect(page.locator('.busy:visible')).toHaveCount(1);
    // How often the rows of the other chats are drawn again meanwhile.
    await page.evaluate(() => {
      const row = document.querySelector('#side [data-chat="chat-7"]')!;
      const seen = { count: 0 };
      (globalThis as unknown as { seen: { count: number } }).seen = seen;
      new MutationObserver((all) => (seen.count += all.length)).observe(row.parentElement!, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    const typed = await typingIn(garden);
    await expect(page.locator('.busy:visible')).toHaveCount(1);
    const changed = await page.evaluate(() => (globalThis as unknown as { seen: { count: number } }).seen.count);
    console.log('many chats', { folded, changed, ...typed });
    expect(folded).toBeLessThan(200);
    expect(changed).toBe(0);
    expect(typed.most).toBeLessThan(50);
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches fifty.png` });
    expect(garden.errors).toEqual([]);
  } finally {
    await garden.close();
    removeHome(home);
  }
});
