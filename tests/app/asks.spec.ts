import { join } from 'node:path';
import { Store } from '../../src/engine/store.ts';
import { aChat, aProject, aRepository, aTurn } from '../records.ts';
import { weakText } from './contrast.ts';
import { expect, makeHome, Puffin, removeHome, test } from './driver.ts';

// What a chat asks stays above its reply box while the card itself is not on screen.

const strip = (garden: Puffin) => garden.view.getByRole('region', { name: 'Open questions' });
const line = (garden: Puffin) => strip(garden).locator('.askline');
const inStrip = (garden: Puffin) => strip(garden).locator('.askcard');
const inChat = (garden: Puffin, name = 'Question') => garden.view.locator('.scroll').getByRole('region', { name, exact: true });
const scroller = (garden: Puffin) => garden.view.locator('.scroll');
const row = (garden: Puffin) => garden.page.locator('#side .chatrow').first();
const shoot = async (garden: Puffin, name: string) => {
  if (!process.env.PUFFIN_SHOTS) return;
  await garden.page.mouse.move(0, 0);
  await garden.settled();
  await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/${name}.png` });
};
const inBothModes = async (garden: Puffin, name: string) => {
  await expect.poll(async () => (await weakText(garden.page)).weak).toEqual([]);
  await shoot(garden, `${name}-light`);
  await garden.palette('dark mode');
  await expect.poll(async () => (await weakText(garden.page)).weak).toEqual([]);
  await shoot(garden, `${name}-dark`);
  await garden.palette('ledger');
  await expect.poll(async () => (await weakText(garden.page)).weak).toEqual([]);
  await shoot(garden, `${name}-ledger`);
  await garden.palette('puffin theme');
  await garden.palette('light mode');
};
/** A hand on the wheel: also for the box that follows the end. */
async function scrollTo(garden: Puffin, top: number) {
  await scroller(garden).evaluate((view, top) => {
    view.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    view.scrollTop = top;
  }, top);
}
const toEnd = (garden: Puffin) => scroller(garden).evaluate((view) => void (view.scrollTop = view.scrollHeight));
const places = (garden: Puffin) =>
  garden.view.evaluate((view) => ({ top: view.querySelector('.scroll')!.scrollTop, box: view.querySelector('.composer')!.getBoundingClientRect().top, first: view.querySelector('.turn')!.getBoundingClientRect().top }));

/** A chat with enough in it to scroll. */
async function longChat(garden: Puffin) {
  await garden.inFront();
  await garden.size(1100, 700);
  await garden.say('Give me a long reply');
}

test('a question that the agent waits for stays in view: nothing moves, the card is the same one, and a number answers it', async ({ garden }) => {
  const { page } = garden;
  await longChat(garden);
  await garden.send('Ask me a question');
  await garden.asked(inChat(garden));
  await expect(strip(garden)).toHaveCount(0); // It is on screen itself.
  await expect(garden.box).toHaveAttribute('placeholder', 'Answer, or write something else');
  await inChat(garden).getByLabel('Your own answer').fill('Only frost');

  await scrollTo(garden, 40);
  const before = await places(garden);
  await expect(line(garden)).toContainText('Needs you: Which days should the warning cover?');
  expect(await places(garden)).toEqual(before);
  await inBothModes(garden, 'asks-needed');
  await expect(strip(garden).getByRole('button')).toHaveCount(1); // One line gives no answer.

  await garden.box.fill('A thought of my own');
  await line(garden).click();
  await expect(inStrip(garden)).toBeFocused();
  await expect(inStrip(garden).getByLabel('Your own answer')).toHaveValue('Only frost');
  expect(await places(garden)).toEqual(before);
  await inBothModes(garden, 'asks-needed-open');
  await inStrip(garden).getByLabel('Your own answer').fill('');
  await expect(inChat(garden).getByLabel('Your own answer')).toHaveValue('');

  // Escape makes it one line, and keeps what the user did.
  await page.keyboard.press('Escape');
  await expect(line(garden)).toBeVisible();
  await expect(garden.box).toBeFocused();
  await expect(garden.box).toHaveValue('A thought of my own');
  await garden.box.fill('');

  await garden.paneKey('q');
  await expect(inStrip(garden)).toBeFocused();
  await garden.asked(inStrip(garden));
  await page.keyboard.press('Enter'); // On the card itself it answers nothing.
  await expect(inStrip(garden)).toBeFocused();
  await page.keyboard.press('1');
  await expect(strip(garden)).toHaveCount(0);
  await expect(garden.box).toBeFocused();
  await expect(garden.view).toContainText('You chose “Tonight”.');
});

test('words in the reply box answer the one question that holds up the agent, and never an approval', async ({ garden }) => {
  await garden.send('Ask me a question');
  await garden.asked(inChat(garden));
  await garden.box.fill('Only when it freezes');
  await garden.box.press('Enter');
  await expect(garden.view).toContainText('You chose “Only when it freezes”.');
  await garden.finished();

  await garden.send('Ask for approval');
  const approval = inChat(garden, 'Approval');
  await garden.asked(approval);
  await expect(garden.box).not.toHaveAttribute('placeholder', /Answer/);
  await garden.box.fill('Yes, go on');
  await garden.box.press('Enter');
  await expect(garden.view.locator('.waiting')).toContainText('Waits for your answer above');
  await expect(approval).toBeVisible();
  await approval.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(garden.view.locator('.waiting')).toHaveCount(0, { timeout: 20_000 });
});

test('a prompt that is put in an empty box while a question stands there answers it too', async ({ garden }) => {
  await garden.ask('savePrompt', { name: 'Only frost', text: 'Only when it freezes', projectId: null });
  await garden.send('Ask me a question');
  await garden.asked(inChat(garden));
  await garden.palette('Only frost');
  await expect(garden.box).toHaveValue('Only when it freezes');
  await garden.box.press('Enter');
  await expect(garden.view).toContainText('You chose “Only when it freezes”.');
});

test('the line for an approval says the command, and the ring is around the whole open card', async ({ garden }) => {
  await longChat(garden);
  await garden.send('Ask for approval');
  await garden.asked(inChat(garden, 'Approval'));
  await scrollTo(garden, 40);
  await expect(line(garden)).toContainText('Needs you: npm install date-fns');
  await shoot(garden, 'asks-approval-line-light');
  await line(garden).press('Enter');
  const ring = (selector: string) => garden.view.locator(selector).evaluate((element) => getComputedStyle(element).outlineStyle);
  expect([await ring('.asks'), await ring('.askcard')]).toEqual(['solid', 'none']);
  await inBothModes(garden, 'asks-approval-open');
});

test('a question that the agent does not wait for says what it does meanwhile, and does not count until the turn is over', async ({ garden }) => {
  test.slow(); // The agent works on for a while.
  const { page } = garden;
  await longChat(garden);
  await garden.send('ask later slowly');
  const card = inChat(garden);
  await garden.asked(card);
  await expect(card).toContainText('The agent goes on: “I keep them for 30 days.”');
  await expect(row(garden)).toContainText('Working · 1 question');
  await expect(garden.category(/^Inbox$/)).toBeVisible();
  await expect(garden.box).not.toHaveAttribute('placeholder', /Answer/);
  await scrollTo(garden, 40);
  await expect(line(garden)).toContainText('Question: How long should old readings stay?');
  await shoot(garden, 'asks-line-light');

  // In the Inbox it stands apart, with the same card.
  await garden.palette('inbox');
  const waiting = garden.page.locator('#side').getByRole('region', { name: 'When you have time' });
  await expect(waiting.locator('.inrow')).toHaveCount(1);
  await expect(garden.view).toContainText(/asked (just now|1 minute ago)/);
  await expect(garden.view.locator('.inbar')).toContainText('When you have time');
  await expect(garden.view).toContainText('Before it asked, the agent said');
  await shoot(garden, 'asks-inbox-light');
  await garden.view.getByRole('button', { name: /Open the chat/ }).click();
  await expect(card).toBeFocused();

  // Now nothing goes on without the user.
  await expect(garden.view.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 60_000 });
  await garden.finished();
  await expect(garden.category('Inbox, 1 waiting for you')).toBeVisible();
  await garden.category('Projects and chats').click();
  await expect(row(garden)).toContainText('Needs you');
  await expect(card).toContainText('The agent went on without it');
  await expect(card).toContainText('An answer starts the agent again.');
  await scrollTo(garden, 40);
  await expect(line(garden)).toContainText('Needs you: How long');
  await line(garden).click();
  await garden.asked(inStrip(garden));
  await inBothModes(garden, 'asks-open');
  await inStrip(garden).focus();
  await page.keyboard.press('2');
  await expect(strip(garden)).toHaveCount(0);
  await toEnd(garden);
  const answer = garden.view.locator('.msg.user').last();
  await expect(answer).toContainText('How long should old readings stay?');
  await expect(answer.locator('.bubble')).toHaveText('A year');
  await garden.finished();
  await expect(garden.category(/^Inbox$/)).toBeVisible();
});

test('“Fine as it is” settles one of two, the next takes its place, and the agent can take one back', async ({ garden }) => {
  await longChat(garden);
  await garden.say('ask later');
  await garden.say('ask later second');
  await scrollTo(garden, 40);
  await expect(line(garden)).toContainText('How long should old readings stay?');
  await expect(line(garden)).toContainText('2 open');
  await line(garden).click();
  await strip(garden).getByRole('button', { name: 'Next question' }).click();
  await expect(inStrip(garden)).toContainText('Which unit should the export use?');
  await strip(garden).getByRole('button', { name: 'Previous question' }).click();
  await garden.asked(inStrip(garden));
  await inStrip(garden).getByRole('button', { name: 'Fine as it is' }).click();
  await expect(inStrip(garden)).toContainText('Which unit should the export use?');
  await expect(inStrip(garden)).toBeFocused();
  await expect(garden.view.locator('.scroll')).toContainText('You said it is fine as it is: “I keep them for 30 days.”');

  const { items } = await garden.page.evaluate(() => ({ items: [...document.querySelectorAll('.scroll .card.ask')].map((one) => (one as HTMLElement).dataset.item!) }));
  await garden.say(`take back ${items[0]}`);
  await expect(garden.view).toContainText('Not needed any more. The agent says: “You already said it in other words.”');
  await expect(strip(garden)).toHaveCount(0);
});

test('after the last answer a new question is a line again, and only the user makes it a card', async ({ garden }) => {
  await longChat(garden);
  await garden.say('ask later');
  await scrollTo(garden, 40);
  await line(garden).click();
  await garden.asked(inStrip(garden));
  await inStrip(garden).getByRole('button', { name: 'Fine as it is' }).click();
  await expect(strip(garden)).toHaveCount(0);
  await garden.say('ask later second');
  await scrollTo(garden, 40);
  await expect(line(garden)).toBeVisible();
  await expect(inStrip(garden)).toHaveCount(0);
});

test('a limit that is over stays in the Inbox until the user lets those chats go on', async ({ garden }) => {
  await garden.inFront();
  await garden.send('use up the limit shortly');
  const letIt = garden.view.getByRole('button', { name: 'Let it go on' });
  await expect(letIt).toBeVisible({ timeout: 20_000 });
  await expect(garden.view.getByRole('button', { name: /^(Wait until|Try now|Let .+ do)/ })).toHaveCount(0);
  await expect(row(garden)).toContainText('Can go on again');

  const { projectId } = await garden.ask('addProject', { folder: `${garden.home}/garden-planner` });
  for (const text of ['use up the limit shortly, two', 'use up the limit shortly, three', 'use up the limit shortly, four']) await garden.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text });
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow')).toHaveText([/can go on again\s*4 chats wait/], { timeout: 20_000 });
  await garden.waiting.locator('.inrow').click();
  const card = garden.view.locator('.card.ask');
  await expect(card).toContainText('Three of them go on at a time.');
  await inBothModes(garden, 'limit-over');
  await garden.asked(card);
  await card.getByRole('button', { name: 'Let them go on' }).click();
  // All four went on, so what is there now is what they said.
  await expect(garden.waiting.locator('.inrow')).toHaveText([/4 answers/]);
});

test('what was typed before the question came is no answer to it, and what was typed after it is, also over a restart', async ({ garden }) => {
  garden.holdAfter('Paragraph 1.');
  await garden.send('A long reply');
  await garden.wrote('Paragraph 1.');
  await garden.send('Ask me a question'); // It waits for the end of this turn.
  await expect(garden.view.locator('.waiting')).toContainText('Ask me a question');
  await garden.box.pressSequentially('Water the roses too');
  garden.goOn();
  const question = inChat(garden);
  await expect(question).toBeVisible({ timeout: 20_000 });
  await garden.box.press('Enter');
  await expect(garden.view.locator('.waiting')).toContainText('Water the roses too');
  await expect(question).toBeVisible();

  await garden.box.pressSequentially('Only when it freezes');
  await garden.page.reload();
  await expect(garden.box).toHaveValue('Only when it freezes');
  await garden.box.press('Enter');
  await expect(garden.view).toContainText('You chose “Only when it freezes”.');
  await expect(garden.view.locator('.waiting')).toHaveCount(0, { timeout: 20_000 });
});

test('a message that the user keeps in view stays until they reply to it, and is no question', async ({ garden }) => {
  await longChat(garden);
  await garden.send('Ask for approval');
  await garden.asked(inChat(garden, 'Approval'));
  await inChat(garden, 'Approval').getByRole('button', { name: 'Don’t allow' }).click();
  await garden.finished();
  const first = garden.view.locator('.msg:has(> .keep)').first();
  await first.scrollIntoViewIfNeeded();
  await first.hover();
  const pin = first.getByRole('button', { name: 'Keep in view' });
  await expect(pin).toHaveCSS('opacity', '1');
  await shoot(garden, 'asks-pin-light');
  await pin.click();
  await expect(first.getByRole('button', { name: 'Don’t keep in view' })).toHaveAttribute('aria-pressed', 'true');
  await garden.waits('Kept', false);
  await toEnd(garden);
  await expect(line(garden)).toContainText('Kept:');
  await line(garden).click();
  await inBothModes(garden, 'asks-kept');

  await strip(garden).getByRole('button', { name: 'Take it away' }).click();
  await expect(strip(garden)).toHaveCount(0);
  await expect(garden.box).toBeFocused();
  await garden.page.locator('.snack.on').getByRole('button').click();
  await line(garden).click(); // It is a line again.
  await inStrip(garden).getByLabel('Reply to this').fill('One day is fine');
  await inStrip(garden).getByLabel('Reply to this').press('Enter');
  await expect(strip(garden)).toHaveCount(0);
  await expect(garden.view.locator('.msg.user').last().locator('.repliesto')).toBeVisible();
  await expect(garden.view.locator('.msg.user').last().locator('.bubble')).toHaveText('One day is fine');
});

test('in a low pane an open card has all the room above the reply box', async ({ garden }) => {
  await longChat(garden);
  await garden.send('Ask me a question');
  await garden.asked(inChat(garden));
  await garden.paneKey('-', 'ArrowUp', 'Escape');
  await garden.settled();
  await scrollTo(garden, 0);
  await line(garden).click();
  await garden.settled();
  const { pane, card, box } = await garden.view.evaluate((view) => ({ pane: view.getBoundingClientRect(), card: view.querySelector('.asks')!.getBoundingClientRect(), box: view.querySelector('.composer')!.getBoundingClientRect() }));
  expect(pane.height).toBeLessThan(420);
  expect(card.top - pane.top).toBeLessThan(12);
  expect(box.bottom).toBeLessThanOrEqual(pane.bottom);
  await shoot(garden, 'asks-low-light');
  await garden.page.keyboard.press('Escape');
  await expect(line(garden)).toBeVisible();
  expect(await scroller(garden).evaluate((view) => view.scrollTop)).toBe(0);
});

test('a question of long ago is found, also where the chat is not drawn yet', async () => {
  const home = makeHome();
  const store = new Store(home);
  const time = Date.now() - 1_000_000;
  store.write(() => {
    store.putRepository(aRepository('garden', { name: 'garden-planner', folder: join(home, 'garden-planner'), trustedAt: time }));
    store.putProject(aProject('garden', { name: 'garden-planner', createdAt: time }));
    store.putChat(aChat('long', 'garden', { title: 'A year of work', createdAt: time, updatedAt: time }));
    for (let number = 1; number <= 90; number++) {
      const turnId = `turn-${number}`;
      store.putTurn(aTurn(turnId, 'long', { number, state: 'done', startedAt: time, endedAt: time + 1000 }));
      const item = { chatId: 'long', turnId, createdAt: time };
      store.putItem({ ...item, id: `say-${number}`, number: number * 2, kind: 'text', from: 'agent', text: `Answer ${number}.\n\n${'More of it. '.repeat(60)}` });
      if (number === 3) store.putItem({ ...item, id: 'old-question', number: 7, kind: 'question', question: 'How long should old readings stay?', options: [], multiple: false, state: 'open', answer: null, meanwhile: 'I keep them.' });
    }
  });
  store.close();
  const puffin = new Puffin(home);
  try {
    await puffin.open();
    await puffin.category('Projects and chats').click();
    await puffin.page.locator('#side .item', { hasText: 'A year of work' }).click();
    await line(puffin).click();
    await strip(puffin).getByRole('button', { name: 'Show in the chat' }).click();
    await expect(inChat(puffin)).toBeInViewport();
    await expect(inChat(puffin)).toBeFocused();
    await expect(strip(puffin)).toHaveCount(0);
    expect(puffin.errors).toEqual([]);
  } finally {
    await puffin.close();
    removeHome(home);
  }
});

test('Accept says what the agent chose while its question is open, and settles that', async ({ garden }) => {
  await garden.repository();
  await garden.newChat();
  await garden.say('A job, and ask later');
  await garden.say('More of the job');
  const result = inChat(garden, 'Result');
  await expect(result).toContainText('1 question still open. This was made with “I keep them for 30 days.” Accept agrees with that.');
  await shoot(garden, 'asks-result-light');
  await result.getByRole('button', { name: 'Accept into main' }).click();
  await expect(garden.view).toContainText('You accepted the work, made with “I keep them for 30 days.”');
});

// Its end is two hours from now, so late in the evening that is on another day.
test('an agent at its limit: wait for its end, take that back, or let another one go on', async ({ garden }) => {
  await garden.inFront();
  const { projectId } = await garden.ask('addProject', { folder: `${garden.home}/garden-planner` });
  for (const text of ['use up the limit', 'use up the limit again']) await garden.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text });
  await expect(garden.category('Inbox, 1 waiting for you')).toBeVisible();
  await garden.palette('inbox');
  await expect(garden.waiting.locator('.inrow')).toHaveCount(1);
  await expect(garden.waiting.locator('.inrow')).toContainText('2 chats wait');
  const card = garden.view.locator('.card.ask');
  await garden.asked(card);
  await expect(card.getByRole('heading')).toHaveText('2 chats wait');
  await expect(garden.view.getByText('is at its limit')).toHaveCount(1); // Said once.
  await inBothModes(garden, 'limit-inbox');
  await card.getByRole('button', { name: /^Wait until (\w{3} at )?\d\d:\d\d$/ }).click();
  await expect(garden.category(/^Inbox$/)).toBeVisible();
  await garden.category('Projects and chats').click();
  await expect(row(garden)).toContainText(/Goes on (\w{3} )?at \d\d:\d\d/);
  await garden.page.locator('.snack.on').getByRole('button').click();
  await expect(garden.category('Inbox, 1 waiting for you')).toBeVisible();

  await expect(row(garden)).toContainText('The agent is at its limit');
  await row(garden).locator('.item').click();
  await expect(garden.view.locator('.msg .row').last().getByRole('button').last()).toHaveText('Try now');
  await garden.view.getByRole('button', { name: /^Wait until/ }).click();
  await expect(garden.view).toContainText(/This goes on by itself (on \w{3} )?at \d\d:\d\d, while Puffin is open\./);
  await shoot(garden, 'limit-chat-light');
  await garden.view.getByRole('button', { name: 'Don’t go on by itself' }).click();
  await garden.view.getByRole('button', { name: /^Let .+ do this$/ }).first().click();
  await expect(garden.view).toContainText('goes on. ');
  await garden.finished();
  await garden.view.getByRole('button', { name: /^Model:/ }).click();
  await garden.page.getByRole('menuitem', { name: /^Back to/ }).click();
  await expect(garden.view.getByRole('alert').last()).toHaveText('Fake agent is at its limit now. Choose another agent, or wait.');
});
