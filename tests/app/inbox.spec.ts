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
/** A letter does nothing to a card that has only just come. */
const readIt = (garden: Puffin) => garden.page.waitForTimeout(450);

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
  await garden.view.getByRole('button', { name: 'Start with the first' }).press('Enter');
  await expect(heading(garden)).toHaveText('approval one');
  await expect(garden.view).toContainText('1 of 3 in this line');
  await expect(theCard(garden)).toBeFocused();
  await expect(said(garden)).toContainText('Approve: Run a command, 1 of 3 in this line');
  await garden.view.getByRole('button', { name: 'Back to the line' }).press('Enter');
  await expect(theCard(garden)).toBeFocused();
  await expect(said(garden)).toContainText('3 approvals, 2 of 2');
  await garden.view.locator('.bundle .rowbtn').first().press('Enter');
  await expect(theCard(garden)).toBeFocused();
  await readIt(garden);
  await page.keyboard.press('d');
  await expect(heading(garden)).toHaveText('approval two');
  await expect(garden.view).toContainText('1 of 2 in this line');
  await count(garden, 2); // It stays one line, so the number does not go up.
  await readIt(garden);
  await page.keyboard.press('d');
  await expect(heading(garden)).toHaveText('approval three');
  await expect(garden.view).not.toContainText('in this line');
  await expect(rows(garden)).toHaveText([/Which days/, /Approve/]);
  await count(garden, 2);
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
  await count(garden, 1);
  await garden.palette('inbox');
  await expect(garden.view).toContainText('The agent could not finish this');
  await readIt(garden);
  // As quick as it can be: the key comes in the moment that the new one is drawn.
  await garden.page.evaluate(() => {
    const before = document.querySelector('.inbox .card.ask');
    const watcher = new MutationObserver(() => {
      const now = document.querySelector('.inbox .card.ask');
      if (!now || now === before || !document.querySelector('.inbar [data-letter=L]')) return;
      watcher.disconnect();
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      document.body.dataset.pressed = String(document.querySelector('.menu') !== null);
    });
    watcher.observe(document.body, { childList: true, subtree: true });
  });
  await garden.ask('continueChat', { chatId: chatId! });
  await expect(garden.page.locator('body[data-pressed]')).toHaveCount(1, { timeout: 25_000 });
  await expect(garden.page.locator('.menu')).toHaveCount(0);
  await readIt(garden);
  await garden.page.keyboard.press('l');
  await expect(garden.page.locator('.menu')).toBeVisible();
});

test('in a narrow window a click on a row closes the list that lies over the card', async ({ garden }) => {
  await chats(garden, 'approval one');
  await count(garden, 1);
  await garden.palette('inbox');
  await garden.size(560, 700);
  await rows(garden).first().click();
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
