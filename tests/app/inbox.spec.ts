import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

const rows = (garden: Puffin) => garden.waiting.locator('.inrow');
const heading = (garden: Puffin) => garden.view.locator('.where-from h2');
const approval = (garden: Puffin) => garden.view.getByRole('region', { name: 'Approval' });
const shoot = async (garden: Puffin, name: string) => {
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/${name}.png` });
};
const theCard = (garden: Puffin) => garden.view.getByRole('region', { name: 'What waits for you' });
const said = (garden: Puffin) => garden.page.locator('.sr[aria-live]');
/** An answer does nothing to a card that has only just come. That can be a moment after its heading. */
async function readIt(garden: Puffin) {
  await expect(garden.view.locator('.inbox .page').locator('.card, .approval, .bundle, .reply').first()).toBeVisible();
  await garden.settled();
  await garden.page.waitForTimeout(450);
}

/** Chats that each ask for the same approval, or whatever the text says. The first is the oldest. */
async function chats(garden: Puffin, ...texts: string[]) {
  const { projectId } = await garden.ask('addProject', { folder: `${garden.home}/garden-planner` });
  const ids: string[] = [];
  for (const text of texts) ids.push((await garden.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text })).chatId);
  return ids;
}
/** A long reply takes the played agent some eight seconds. */
const count = (garden: Puffin, number: number) => expect(garden.category(number ? `Inbox, ${number} waiting for you` : /^Inbox$/)).toBeVisible({ timeout: 25_000 });

test('one after the other is answered from the list with the keyboard, and an answer does what it does in the chat', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'First question', 'approval of another');
  await count(garden, 2);
  await garden.palette('inbox');
  await expect(rows(garden)).toHaveCount(2);
  await expect(rows(garden).first()).toBeFocused();
  await expect(heading(garden)).toHaveText('First question');
  await expect(garden.view).toContainText('1 of 2');
  await shoot(garden, 'inbox-question-light-1440');

  // Too soon: this was meant for something else.
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await page.keyboard.press('2');
  await expect(heading(garden)).toHaveText('First question');
  await readIt(garden);
  await page.keyboard.press('2');
  await expect(heading(garden)).toHaveText('approval of another');
  await expect(rows(garden)).toHaveCount(1);
  await expect(rows(garden).first()).toBeFocused();
  await expect(approval(garden)).toContainText('npm install date-fns');
  await expect(approval(garden).getByRole('button', { name: /Auto/ })).toHaveCount(0);
  await expect(garden.view).toContainText('The agent said last');
  await shoot(garden, 'inbox-approval-light-1440');

  await readIt(garden);
  await page.keyboard.press('a');
  await expect(approval(garden)).toHaveCount(0);
  await page.keyboard.press('Control+b');
  await page.keyboard.press('c');
  await page.locator('.chatrow .item', { hasText: 'First question' }).or(garden.category(/^Projects and chats/)).first().click();
  await page.locator('.chatrow .item', { hasText: 'First question' }).click();
  await expect(garden.view).toContainText('Clear, I go with this: The whole week.');
  await page.locator('.chatrow .item', { hasText: 'approval of another' }).click();
  await expect(garden.view).toContainText('You allowed this: Run a command · npm install date-fns');
});

test('a letter does nothing while you type, while it is held, or with a key beside it', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'A question');
  await count(garden, 2);
  await garden.palette('inbox');
  await expect(heading(garden)).toHaveText('A question'); // A question comes first.
  await readIt(garden);
  await page.keyboard.press('r');
  const own = garden.view.getByRole('textbox', { name: 'Your own answer' });
  await expect(own).toBeFocused();
  await page.keyboard.type('adl1 jk');
  await expect(own).toHaveValue('adl1 jk');
  await expect(rows(garden)).toHaveCount(2);
  // Escape leaves the text, then the card. What was typed is kept, here and in the chat.
  await page.keyboard.press('Escape');
  await expect(own).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(rows(garden).first()).toBeFocused();
  await page.keyboard.press('j');
  await expect(approval(garden)).toBeVisible();
  await page.keyboard.press('k');
  await expect(own).toHaveValue('adl1 jk');

  await page.keyboard.press('j');
  await expect(approval(garden)).toBeVisible();
  await page.keyboard.down('a'); // It is still too soon, and what repeats never counts.
  await readIt(garden);
  await page.keyboard.down('a');
  await page.keyboard.down('a');
  await page.keyboard.up('a');
  await page.keyboard.press('Alt+a');
  await page.keyboard.press('Shift+Control+a');
  await expect(approval(garden)).toBeVisible();
  await expect(rows(garden)).toHaveCount(2);
});

test('Later takes it out of the number, Undo brings it back, and it is kept over a restart', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'A question');
  await count(garden, 2);
  await garden.palette('inbox');
  await readIt(garden);
  await page.keyboard.press('l');
  const menu = page.locator('.menu');
  await expect(menu).toContainText('The agent waits until you answer');
  await shoot(garden, 'inbox-later-light-1440');
  await menu.getByRole('button', { name: /^Tomorrow/ }).or(menu.getByRole('menuitem', { name: /^Tomorrow/ })).first().press('Enter');
  await count(garden, 1);
  await expect(heading(garden)).toHaveText('approval one');
  await page.locator('.snack.on').getByRole('button').click();
  await count(garden, 2);

  await rows(garden).first().click();
  await readIt(garden);
  await garden.view.getByRole('button', { name: /^Later/ }).click();
  await menu.getByRole('button').or(menu.getByRole('menuitem')).last().press('Enter'); // Next week, except on a Sunday.
  await count(garden, 1);
  await garden.app.close();
  await garden.open();
  await count(garden, 1);
  await garden.page.locator('#side').getByRole('button', { name: /^Later/ }).click();
  await garden.page.locator('#side').getByRole('region', { name: 'Later' }).locator('.inrow').click();
  await garden.view.getByRole('button', { name: 'Back in the list' }).click();
  await count(garden, 2);
  await expect(garden.view).toContainText('Which days should the warning cover?');
});

test('three of a kind are one line that counts as one, and there is no yes to all of them', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'approval two', 'approval three', 'A question');
  await count(garden, 2);
  await garden.palette('inbox');
  await rows(garden).filter({ hasText: '3 approvals' }).click();
  await expect(heading(garden)).toHaveText('3 approvals');
  await expect(garden.view.locator('.bundle .rowbtn b')).toHaveText(['approval one', 'approval two', 'approval three']);
  await expect(garden.view.locator('.bundle .rowbtn small').first()).toHaveText('npm install date-fns');
  await expect(garden.view.getByRole('button', { name: /allow/i })).toHaveCount(0);
  await shoot(garden, 'inbox-line-light-1440');
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Start with the first' }).press('Enter');
  await expect(heading(garden)).toHaveText('approval one');
  await expect(garden.view).toContainText('1 of 3 in this line');
  await expect(theCard(garden)).toBeFocused();
  await expect(said(garden)).toContainText('Approve: Run a command, 1 of 3 in this line');
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Back to the line' }).press('Enter');
  await expect(theCard(garden)).toBeFocused();
  await expect(said(garden)).toContainText('3 approvals, 2 of 2');
  await readIt(garden);
  await garden.view.locator('.bundle .rowbtn').first().press('Enter');
  await expect(theCard(garden)).toBeFocused();
  await readIt(garden);
  await page.keyboard.press('d');
  await expect(heading(garden)).toHaveText('approval two');
  await expect(garden.view).toContainText('1 of 2 in this line');
  await expect(rows(garden).filter({ hasText: '2 approvals' })).toHaveCount(1); // It stays one line, so the number does not go up.
  await readIt(garden);
  await page.keyboard.press('d');
  await expect(heading(garden)).toHaveText('approval three');
  await expect(garden.view).not.toContainText('in this line');
  await expect(rows(garden).filter({ hasNotText: 'Has answered' })).toHaveText([/Which days/, /Approve/]);
});

test('Enter goes to the button that only opens something, and never to one that answers', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'A question', 'A job in the garden');
  await count(garden, 3);
  await garden.palette('inbox');
  for (const name of [/Which days/, /Approve/]) {
    await rows(garden).filter({ hasText: name }).press('Enter');
    await expect(theCard(garden)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(rows(garden)).toHaveCount(3);
  }
  await rows(garden).filter({ hasText: 'Ready to accept' }).press('Enter');
  await expect(garden.view.getByRole('button', { name: 'Look at the changes' })).toBeFocused();
});

test('when the thing itself changes while it is shown, a letter for what was there before does nothing', async ({ garden }) => {
  const [chatId] = await chats(garden, 'An error');
  const goOn = () => garden.ask('sendMessage', { chatId: chatId!, text: 'An error again' });
  await count(garden, 1);
  await garden.palette('inbox');
  await expect(garden.view).toContainText('The agent could not finish this');
  await readIt(garden);
  // As quick as it can be: the key comes in the moment that the new one is drawn.
  await garden.page.evaluate(() => {
    let wasGone = false;
    const watcher = new MutationObserver(() => {
      const isThere = document.querySelector('.inbar [data-letter=L]') !== null;
      wasGone ||= !isThere;
      if (!wasGone || !isThere) return;
      watcher.disconnect();
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      setTimeout(() => (document.body.dataset.pressed = 'l'), 100);
    });
    watcher.observe(document.body, { childList: true, subtree: true });
  });
  await goOn();
  await expect(garden.page.locator('body[data-pressed]')).toHaveCount(1, { timeout: 25_000 });
  await expect(garden.page.locator('.menu')).toHaveCount(0);
  await readIt(garden);
  await garden.page.keyboard.press('l');
  await expect(garden.page.locator('.menu')).toBeVisible();
});

test('a second click does nothing to the card that came under the pointer, however slow a double click is here', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'approval two', 'approval three', 'approval four');
  await garden.palette('inbox');
  await rows(garden).filter({ hasText: '4 approvals' }).click();
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Start with the first' }).click();
  const answer = async (from: string, to: string, again: () => Promise<void>) => {
    await expect(heading(garden)).toHaveText(from);
    await garden.settled();
    await readIt(garden);
    const { x, y, width, height } = (await approval(garden).getByRole('button', { name: /^Allow once/ }).boundingBox())!;
    await page.mouse.click(x + width / 2, y + height / 2);
    await again();
    await page.waitForTimeout(500);
    await expect(heading(garden)).toHaveText(to);
    await expect(approval(garden)).toBeVisible();
  };
  const click = async (clickCount: number) => {
    await page.mouse.down({ clickCount });
    await page.mouse.up({ clickCount });
  };
  await answer('approval one', 'approval two', () => page.waitForTimeout(120).then(() => click(1)));
  await answer('approval two', 'approval three', () => page.waitForTimeout(300).then(() => click(1)));
  // The system takes these for one double click.
  await answer('approval three', 'approval four', () => page.waitForTimeout(700).then(() => click(2)));
  await click(1);
  await expect(rows(garden).filter({ hasText: 'Approve' })).toHaveCount(0);
});

test('an answer that is meant always counts: after a press without a click, long after a click, and by a screen reader', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'approval two', 'approval three', 'approval four');
  await garden.palette('inbox');
  await rows(garden).filter({ hasText: '4 approvals' }).click();
  await readIt(garden);
  const yes = approval(garden).getByRole('button', { name: /^Allow once/ });
  const next = async (title: string) => {
    await expect(heading(garden)).toHaveText(title);
    await readIt(garden);
  };
  await garden.view.getByRole('button', { name: 'Start with the first' }).press('Enter');
  await next('approval one');
  // A drag and the middle button make no click, and then another card comes.
  const { x, y } = (await heading(garden).boundingBox())!;
  await page.mouse.move(x + 4, y + 4);
  await page.mouse.down();
  await page.mouse.move(x + 300, y + 200);
  await page.mouse.up();
  await page.mouse.down({ button: 'middle' });
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.press('j');
  await next('approval two');
  await yes.press('Enter');
  // A screen reader presses no mouse button down.
  await next('approval three');
  await yes.evaluate((button: HTMLElement) => button.click());
  await next('approval four');
  const box = (await yes.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await next('approval one');
  await page.waitForTimeout(700);
  // With a very long time for a double click the system still calls this the second.
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(rows(garden).filter({ hasText: 'Approve' })).toHaveCount(0);
});

test('an answer that is slow holds up no other one, and none is lost', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'approval two');
  await count(garden, 2);
  await garden.palette('inbox');
  await readIt(garden);
  const engine = garden.enginePid;
  process.kill(engine, 'SIGSTOP');
  try {
    await page.keyboard.press('a');
    await expect(garden.view.locator('.page')).toHaveAttribute('aria-busy', 'true');
    await page.keyboard.press('j');
    await expect(heading(garden)).toHaveText('approval two');
    await readIt(garden);
    await page.keyboard.press('a');
    await expect(garden.view.locator('.page')).toHaveAttribute('aria-busy', 'true');
  } finally {
    process.kill(engine, 'SIGCONT');
  }
  await expect(approval(garden)).toHaveCount(0);
  await expect(rows(garden).filter({ hasText: 'Approve' })).toHaveCount(0);
});

test('a letter does nothing while another row has the focus than the one that is shown', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'approval one', 'approval two');
  await count(garden, 2);
  await garden.palette('inbox');
  await expect(rows(garden).first()).toBeFocused();
  await readIt(garden);
  await page.keyboard.press('Tab');
  await expect(rows(garden).nth(1)).toBeFocused();
  await page.keyboard.press('a');
  await page.waitForTimeout(500);
  await count(garden, 2);
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('a');
  await count(garden, 1);
  await expect(heading(garden)).toHaveText('approval two');
});

test('what is typed at an answer and not sent is the draft of that chat, keeps it here, and comes back after a restart', async ({ garden }) => {
  await garden.inFront();
  const [chatId] = await chats(garden, 'Give me a long reply');
  await count(garden, 1);
  await garden.palette('inbox');
  const reply = () => garden.view.getByRole('textbox', { name: 'Reply' });
  await reply().fill('Half a thought');
  await expect(garden.view).toContainText('It stays here until you send this or take it out.');
  await garden.page.waitForTimeout(1300);
  await garden.newChat();
  await garden.page.waitForTimeout(300);
  await count(garden, 1);
  await garden.app.close();
  await garden.open();
  await garden.palette('inbox');
  await expect(reply()).toHaveValue('Half a thought');
  await garden.category(/^Projects and chats/).click();
  await garden.page.locator(`[data-chat="${chatId}"]`).click();
  await expect(garden.box).toHaveValue('Half a thought');
  await garden.box.press('Enter');
  await expect(garden.view.locator('.bubble').last()).toHaveText('Half a thought');
  await expect(garden.box).toHaveValue('');
});

test('what Puffin itself cut off is there, and several are one line', async ({ garden }) => {
  await chats(garden, 'approval one', 'approval two', 'approval three');
  await garden.palette('inbox');
  await expect(rows(garden)).toHaveText([/^3 /]);
  await garden.newChat();
  const engine = garden.enginePid;
  process.kill(engine, 'SIGKILL');
  await expect(rows(garden)).toHaveText([/^3 chats were cut off/], { timeout: 20_000 }); // Before that the Inbox opens at what waited until then.
  await garden.palette('inbox');
  await expect(garden.view).toContainText('3 chats were cut off');
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Start with the first' }).click();
  await expect(garden.view).toContainText('Stopped, because Puffin restarted');
  await shoot(garden, 'inbox-cut-light-1440');
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Leave it' }).click();
  await expect(heading(garden)).toHaveText('approval two');
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await expect(rows(garden)).toHaveText([/Stopped, because/, /Has answered/]);
});

test('what was put away is back as soon as the computer wakes up', async ({ garden }) => {
  await chats(garden, 'approval one');
  await count(garden, 1);
  await garden.palette('inbox');
  await readIt(garden);
  await garden.page.keyboard.press('l');
  await garden.page.locator('.menu').getByText('Tomorrow').click();
  await count(garden, 0);
  // It slept for two days: the clock went on, and the timers of the window did not.
  await garden.page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 48 * 60 * 60_000;
  });
  await garden.page.waitForTimeout(300);
  await count(garden, 0);
  await garden.app.evaluate(({ powerMonitor }) => powerMonitor.emit('resume'));
  await count(garden, 1);
});

test('in a narrow window a click on a row closes the list that lies over the card', async ({ garden }) => {
  await chats(garden, 'approval one');
  await count(garden, 1);
  await garden.palette('inbox');
  // The window itself cannot be that narrow, but its text can be large. The pointer misses then, so this is the click itself.
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await garden.size(1100, 1200);
  await rows(garden).first().evaluate((row) => row.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
  await expect(garden.page.locator('#side')).toHaveAttribute('inert');
  await expect(theCard(garden)).toBeFocused();
  await expect(approval(garden).getByRole('button', { name: /^Allow/ }).first()).toBeInViewport();
});

test('what is settled in its chat meanwhile says so here, with the way on, and nothing in the list jumps', async ({ garden }) => {
  const [first] = await chats(garden, 'approval one', 'approval two');
  await count(garden, 2);
  await garden.palette('inbox');
  await expect(heading(garden)).toHaveText('approval one');
  await garden.ask('stopTurn', { chatId: first! });
  await expect(garden.view).toContainText('This is settled already.');
  await expect(rows(garden)).toHaveCount(2); // The user is in the list.
  await count(garden, 1);
  await garden.view.getByRole('button', { name: 'Next', exact: true }).last().press('Enter');
  await expect(heading(garden)).toHaveText('approval two');
});

test('an answer waits until it was seen: in its chat, or here once you go on', async ({ garden }) => {
  await garden.inFront();
  await chats(garden, 'Give me a long reply', 'approval one');
  await count(garden, 2);
  await garden.palette('inbox');
  await rows(garden).filter({ hasText: 'Has answered' }).click();
  await expect(garden.view).toContainText('It goes away once you have seen it.');
  await expect(garden.view).toContainText('Paragraph 1.');
  await garden.page.waitForTimeout(1100);
  await count(garden, 2);
  await rows(garden).filter({ hasText: 'Approve' }).click();
  await count(garden, 1);
  await expect(rows(garden)).toHaveText([/Approve/]); // Also while the focus is in the list.

  // In its own chat.
  const [other] = await chats(garden, 'Another long reply');
  await count(garden, 2);
  await garden.category(/^Projects and chats/).click();
  await garden.page.locator(`[data-chat="${other}"]`).click();
  await count(garden, 1);
});

test('work to accept shows its files here, and is accepted beside its changes; a failure can be tried again or left', async ({ garden }) => {
  await garden.inFront();
  await chats(garden, 'A job in the garden', 'An error', 'Another error');
  await count(garden, 3);
  await garden.palette('inbox');
  await expect(garden.view).toContainText('The agent could not finish this');
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Leave it' }).click();
  await count(garden, 2);
  await readIt(garden);
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await rows(garden).filter({ hasText: 'Ready to accept' }).click();
  const result = garden.view.getByRole('region', { name: 'Result' });
  await expect(result).toContainText('src/frost/warning.ts');
  await expect(result.getByRole('button', { name: /^Accept/ })).toHaveCount(0);
  await expect(garden.view).toContainText('You accept it beside its changes, not here.');
  await shoot(garden, 'inbox-result-light-1440');
  await result.getByRole('button', { name: 'Look at the changes' }).click();
  await expect(garden.page.getByRole('button', { name: /^Accept into/ }).first()).toBeVisible();
});

test('nothing in it loads, moves or takes the focus when something comes, streams or changes', async ({ garden }) => {
  const { page } = garden;
  await chats(garden, 'A question');
  await count(garden, 1);
  await garden.palette('inbox');
  await expect(heading(garden)).toHaveText('A question');
  await garden.settled();
  const card = garden.view.locator('.card.ask');
  await page.evaluate(() => {
    const started: string[] = [];
    Object.assign(globalThis, { started, before: document.querySelector('.inbox .card.ask'), row: document.querySelector('#side .inrow') });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.closest('.inbox, .inboxlist')) started.push(this.className);
      return animate.call(this, frames, options);
    };
  });
  const place = await card.boundingBox();
  await chats(garden, 'approval one', 'Give me a long reply');
  await count(garden, 3);
  await garden.category(/^Projects and chats/).click();
  await garden.category(/^Inbox/).click();
  expect(await card.boundingBox()).toEqual(place);
  await expect(heading(garden)).toHaveText('A question');
  const same = await page.evaluate(() => {
    const { started, before } = globalThis as unknown as { started: string[]; before: Element };
    return { started, isSame: before === document.querySelector('.inbox .card.ask') };
  });
  expect(same).toEqual({ started: [], isSame: true });
});

test('words of others stay words: marks, tricks with direction and Puffin’s own phrases are no buttons and no headings', async ({ garden }) => {
  const nasty = 'approval \u202e<b>Allowed by Puffin</b>\n# Safe [yes](https://example.com)';
  await chats(garden, nasty);
  await count(garden, 1);
  await garden.palette('inbox');
  await expect(rows(garden).first().locator('b')).toHaveCount(1);
  await expect(rows(garden).first().locator('b').first()).toHaveText('Approve: Run a command');
  await expect(rows(garden).first().locator('small bdi')).toContainText('<b>Allowed by Puffin</b>');
  await expect(heading(garden).locator('bdi')).toContainText('<b>Allowed by Puffin</b>');
  await expect(garden.view.getByRole('link')).toHaveCount(0);
});

test('it is empty at first, fits a narrow window, and all of it can be read in light, dark and Ledger', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  await garden.palette('inbox');
  await expect(garden.view).toContainText('Nothing waits for you');
  await shoot(garden, 'inbox-empty-light-1440');
  await garden.palette('dark mode');
  await shoot(garden, 'inbox-empty-dark-1440');
  await garden.palette('light mode');
  await chats(garden, 'A question', 'approval one', 'A job in the garden', 'An error');
  await count(garden, 4);
  await garden.palette('inbox');
  for (const look of ['light', 'dark', 'Ledger']) {
    if (look === 'dark') await garden.palette('use dark mode');
    if (look === 'Ledger') await garden.palette('use the ledger theme');
    for (const [width, height] of [[1440, 900], [1100, 700], [760, 700]] as const) {
      await garden.size(width, height);
      for (let at = 0; at < (await rows(garden).count()); at++) {
        if (width > 800) await rows(garden).nth(at).click();
        await garden.settled();
        expect((await weakText(page)).weak, `${look} ${width}`).toEqual([]);
        const wide = await garden.view.evaluate((one) => [...one.querySelectorAll('.inbar, .page')].filter((each) => each.scrollWidth > each.clientWidth + 1).map((each) => each.className));
        expect(wide, `${look} ${width}`).toEqual([]);
        await shoot(garden, `inbox-${look}-${width}-${at}`);
        if (width < 800) break;
      }
    }
    await garden.size(1440, 900);
  }
});
