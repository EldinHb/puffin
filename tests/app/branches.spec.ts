import type { Bridge } from '../../src/protocol/index.ts';
import type { Puffin } from './driver.ts';
import { weakText } from './contrast.ts';
import { expect, test } from './driver.ts';

// The branches of a chat: at the message box, in the list of chats, and in the panel beside it.

const chip = (garden: Puffin) => garden.page.locator('.branchchip');
const list = (garden: Puffin) => garden.page.getByRole('dialog', { name: 'Your next message goes on with' });
const pick = (garden: Puffin, name: string) => list(garden).locator('.pick', { hasText: name });
const panel = (garden: Puffin) => garden.page.getByRole('region', { name: 'Branches of this chat' });
const card = (garden: Puffin, name: string) => panel(garden).getByRole('region', { name, exact: true });
const side = (garden: Puffin) => garden.page.locator('#side');
const snack = (garden: Puffin) => garden.page.locator('.snack');

const shoot = async (garden: Puffin, name: string) => {
  if (!process.env.PUFFIN_SHOTS) return;
  for (const mode of ['dark mode', 'light mode']) {
    await garden.palette(mode);
    await garden.settled();
    await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches ${name} ${mode.split(' ')[0]}.png` });
  }
};

/** Each Accept into a new branch, of which the second is separate from main. */
async function accept(garden: Puffin, branch: string) {
  const box = garden.view.getByRole('textbox', { name: 'New branch' });
  await expect(box).toHaveValue(/./);
  await box.fill(branch);
  await box.press('Enter');
  await expect(garden.view.locator('.accepted').last()).toContainText(`Accepted into the new branch ${branch}`);
}
async function withTwo(garden: Puffin, title = 'A job: warn for frost') {
  await garden.say(title);
  await accept(garden, 'fix/frost-warning-time');
  await chip(garden).click();
  await pick(garden, 'Start something separate').click();
  await garden.say('Now a map');
  await accept(garden, 'try/frost-map');
}
/** The played repository goes by the title. */
async function retitle(garden: Puffin, title: string) {
  await side(garden).locator('[data-chat]').first().press('F2');
  await garden.page.getByRole('textbox', { name: 'Title of this chat' }).fill(title);
  await garden.page.keyboard.press('Enter');
  await expect(side(garden).locator('[data-chat]').first()).toContainText(title);
}
async function openPull(garden: Puffin) {
  await garden.view.getByRole('button', { name: 'Make a pull request' }).last().click();
  await garden.view.locator('.proposal').getByRole('button', { name: 'Look at it' }).click();
  await garden.view.getByRole('button', { name: 'Open pull request' }).press('Enter');
  await expect(garden.view.getByText('The pull request is open')).toBeVisible();
  await side(garden).locator('[data-chat]').first().click();
}

/** What sticks out of the message box, or is cut where it may not be. */
const wrongIn = (garden: Puffin) =>
  garden.view.locator('.composer').evaluate((box) => {
    const { left, right } = box.getBoundingClientRect();
    const out = [...box.querySelectorAll<HTMLElement>('.chips > *, .send, .about li, .about button')].filter((one) => one.offsetWidth > 0 && (one.getBoundingClientRect().left < left || one.getBoundingClientRect().right > right)).map((one) => one.textContent);
    const name = box.querySelector<HTMLElement>('.branchchip .bname')!;
    const isCut = name.offsetWidth > 0 && name.querySelector('.mid > :last-child')!.getBoundingClientRect().right > name.getBoundingClientRect().right + 1;
    return [...out, ...(isCut ? ['the end of the name'] : [])];
  });

test('the message box says where the next message goes, and its list changes that, by keyboard, with Undo', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job: warn for frost');
  await expect(chip(garden)).toHaveCount(0); // No branch yet.
  await accept(garden, 'fix/frost-warning-time');
  await expect(chip(garden)).toHaveAccessibleName('Your next message goes on with fix/frost-warning-time. No pull request yet');
  await garden.box.fill('half a thought');
  await garden.paneKey('g');
  await expect(pick(garden, 'fix/frost-warning-time')).toBeFocused();
  await page.keyboard.press('Enter'); // The current one only closes it.
  await expect(list(garden)).toHaveCount(0);
  await expect(chip(garden)).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(pick(garden, 'Start something separate')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(chip(garden)).toHaveText('New branch, from main');
  await expect(chip(garden)).toBeFocused();
  await expect(snack(garden)).toContainText('Your next message starts from main');
  await expect(garden.box).toHaveValue('half a thought');
  await snack(garden).getByRole('button', { name: 'Undo' }).click();
  await expect(chip(garden)).toContainText('fix/frost-warning-time');
  await garden.paneKey('g');
  await page.keyboard.press('Escape');
  await expect(list(garden)).toHaveCount(0);
  await expect(chip(garden)).toBeFocused();
  // A click beside it closes it too, and Tab out of it.
  await chip(garden).click();
  await garden.box.click();
  await expect(list(garden)).toHaveCount(0);
});

test('two branches: the list, the chats and the panel say the same, and only the message box and a button switch', async ({ garden }) => {
  const { page } = garden;
  await withTwo(garden);
  await expect(chip(garden)).toContainText('try/frost-map');
  await openPull(garden);
  await expect(chip(garden)).toContainText('#50 open');
  // After the next message there is nothing to undo.
  await expect(snack(garden).getByRole('button', { name: 'Undo' })).toHaveCount(0);

  await chip(garden).click();
  await expect(list(garden).locator('.pick')).toHaveText([/try\/frost-map.*Goes on here/, /fix\/frost-warning-time.*No pull request yet/, /Start something separate/, /Branches of this chat/]);
  await expect(list(garden).getByRole('button', { name: 'Open pull request 50, open' })).toBeVisible();
  await garden.settled();
  expect((await weakText(page)).weak).toEqual([]);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches list light.png` });
  await page.keyboard.press('Escape');

  const below = side(garden).getByRole('group', { name: 'Branches of A job: warn for frost' });
  await expect(below.getByRole('button')).toHaveText([/try\/frost-map.*Goes on here.*#50 open/, /fix\/frost-warning-time.*No pull request yet/]);
  const chat = await garden.view.locator('.chat').elementHandle();
  await below.getByRole('button', { name: /^fix/ }).click();
  await expect(card(garden, 'fix/frost-warning-time')).toBeFocused();
  await expect(chip(garden)).toContainText('try/frost-map'); // Looking changes nothing.
  expect(await chat.evaluate((one) => one.isConnected)).toBe(true);
  await expect(card(garden, 'try/frost-map')).toContainText('Pull request 50 is open');
  await expect(card(garden, 'try/frost-map').getByRole('button')).toHaveText(['Pull request 50', 'What changed']);
  await expect(card(garden, 'fix/frost-warning-time').getByRole('button')).toHaveText(['Go on with this', 'Make a pull request', 'What changed']);
  expect((await weakText(page)).weak).toEqual([]);
  await shoot(garden, 'panel');
  for (const look of ['dark mode', 'Ledger', 'light mode']) {
    await garden.palette(look);
    await garden.settled();
    expect((await weakText(page)).weak, look).toEqual([]);
    if (look === 'Ledger' && process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches panel ledger.png` });
  }
  await garden.palette('use the puffin theme');
  await card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Go on with this' }).click();
  await expect(chip(garden)).toContainText('fix/frost-warning-time');
  await expect(card(garden, 'fix/frost-warning-time')).toBeFocused();
  await expect(card(garden, 'fix/frost-warning-time')).toContainText('Goes on here');

  // One choice for all chats: folded, and it stays.
  await side(garden).getByRole('button', { name: 'Hide the branches of A job: warn for frost' }).click();
  await expect(below).toHaveCount(0);
  await expect(side(garden).locator('[data-chat]').first()).toContainText('2 branches');
  await expect(side(garden).locator('[data-chat]').first()).toContainText('#50 open');
  await side(garden).locator('[data-chat]').first().click();
  await page.keyboard.press('ArrowRight');
  await expect(below).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(below).toHaveCount(0);
  await page.reload();
  await expect(side(garden).locator('[data-chat]').first()).toContainText('2 branches');
});

test('who types while the branch changes keeps the focus', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/one');
  await chip(garden).click();
  // The row goes when the chat stands there, before the engine has answered.
  await page.evaluate(() => {
    const box = document.querySelector<HTMLTextAreaElement>('.content[data-focus] .composer textarea')!;
    new MutationObserver((_, watch) => {
      if (document.activeElement !== document.body) return;
      watch.disconnect();
      box.focus();
    }).observe(document.querySelector('.branchpop')!, { childList: true, subtree: true });
  });
  await pick(garden, 'Start something separate').click();
  await expect(chip(garden)).toHaveText('New branch, from main');
  await expect(list(garden)).toHaveCount(0);
  await expect(garden.box).toBeFocused();
});

test('what changed on a branch shows all of it, and a refusal in words', async ({ garden }) => {
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/one');
  await garden.palette('Branches of this chat');
  await expect(panel(garden).getByRole('heading', { name: 'Branches of this chat' })).toBeFocused();
  await card(garden, 'fix/one').getByRole('button', { name: 'What changed' }).click();
  const changes = garden.page.getByRole('region', { name: 'What changed in fix/one' });
  await expect(changes).toContainText('3 files changed');
  await expect(changes).toContainText('in fix/one, compared with main');
  await expect(changes.locator('section').first()).toContainText('warning.ts');
  await shoot(garden, 'changes');
  await retitle(garden, 'With the branch gone');
  await garden.page.reload();
  await expect(garden.page.getByRole('alert')).toContainText('Puffin cannot show what fix/one changes.');
});

test('a branch that GitHub has more of gets it with one button, also from the panel, and can go on then', async ({ garden }) => {
  await garden.say('A job whose remote moved');
  await accept(garden, 'fix/one');
  await garden.palette('Branches of this chat');
  await expect(card(garden, 'fix/one')).toContainText('GitHub has newer commits. Accept waits until you have them');
  await expect(chip(garden).locator('.trouble')).toBeVisible();
  await expect(side(garden).locator('[data-chat]').first()).toBeVisible();
  await shoot(garden, 'newer');
  await card(garden, 'fix/one').getByRole('button', { name: 'Get the newer commits' }).click();
  await expect(snack(garden)).toContainText('fix/one has the newer commits now');
  await expect(card(garden, 'fix/one')).not.toContainText('newer');
  await expect(chip(garden).locator('.trouble')).toHaveCount(0);
  await expect(card(garden, 'fix/one')).toBeFocused();
});

test('what is not pushed yet is there to read before one button sends it', async ({ garden }) => {
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await openPull(garden);
  await retitle(garden, 'A job to push');
  await garden.say('More');
  await garden.view.getByRole('button', { name: 'Accept into fix/one' }).click();
  await expect(garden.view.locator('.accepted').last()).toContainText('Accepted into fix/one');
  await garden.palette('Branches of this chat');
  await expect(card(garden, 'fix/one')).toContainText('1 commit not pushed yet');
  await expect(card(garden, 'fix/one').getByRole('list', { name: 'Not pushed yet' }).getByRole('listitem')).toHaveCount(1);
  await expect(chip(garden)).toHaveAccessibleName(/not pushed yet/);
  await shoot(garden, 'to push');
  await card(garden, 'fix/one').getByRole('button', { name: 'Push it to pull request 50' }).click();
  await expect(garden.page.getByText('Pushed to pull request 50', { exact: true })).toHaveCount(1);
});

test('commits that this chat did not make can go along too, and the card says so first', async ({ garden }) => {
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await openPull(garden);
  await garden.palette('Branches of this chat');
  await expect(card(garden, 'fix/one')).toContainText('Pull request 50 is open');
  await retitle(garden, 'A job to push of others');
  const push = card(garden, 'fix/one').getByRole('button', { name: 'Push them to pull request 50' });
  // The button comes under the pointer, and is pressed in that same moment.
  const pressed = garden.page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const watcher = new MutationObserver(() => {
          const button = [...document.querySelectorAll<HTMLElement>('.bcard button')].find((one) => one.textContent.startsWith('Push them'));
          if (!button) return;
          watcher.disconnect();
          let isHeard = false;
          button.addEventListener('click', () => (isHeard = true), { once: true });
          button.click();
          resolve(isHeard);
        });
        watcher.observe(document.body, { childList: true, subtree: true });
      }),
  );
  await chip(garden).click(); // It looks again.
  expect(await pressed).toBe(false);
  await expect(card(garden, 'fix/one').getByRole('list', { name: 'Not pushed yet' }).getByRole('listitem')).toHaveText(['Water before nine', 'Name the beds']);
  await expect(card(garden, 'fix/one')).toContainText('Not all of these commits were made in this chat.');
  await expect(garden.page.getByText('does not have this.')).toHaveCount(0); // The result in the chat was not about these.
  await garden.page.keyboard.press('Escape');
  await shoot(garden, 'to push of others');
  expect((await weakText(garden.page)).weak).toEqual([]);
  await garden.page.waitForTimeout(450);
  await push.click();
  await expect(garden.page.getByText('Pushed to pull request 50', { exact: true })).toHaveCount(1);
});

test('while the agent works another branch cannot be chosen, and looking can', async ({ garden }) => {
  await withTwo(garden);
  garden.holdAfter('I will look');
  await garden.send('Go on');
  await expect(garden.view.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await chip(garden).click();
  await expect(list(garden)).toContainText('The agent is working. You can choose another branch when it is done.');
  await expect(pick(garden, 'fix/frost-warning-time')).toHaveAttribute('aria-disabled', 'true');
  await pick(garden, 'fix/frost-warning-time').click({ force: true });
  await expect(chip(garden)).toContainText('try/frost-map');
  await garden.settled();
  expect((await weakText(garden.page)).weak).toEqual([]);
  await pick(garden, 'Branches of this chat').click();
  await expect(card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Go on with this' })).toHaveAttribute('aria-disabled', 'true');
  await expect(card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Make a pull request' })).toHaveAttribute('aria-disabled', 'true');
  await expect(card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'What changed' })).not.toHaveAttribute('aria-disabled');
  await shoot(garden, 'working');
  garden.goOn();
  await expect(card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Go on with this' })).not.toHaveAttribute('aria-disabled');
});

test('work that needs its branch says so where you clicked, and can go into a new one from there', async ({ garden }) => {
  await garden.say('A job that builds on the first');
  await accept(garden, 'fix/one');
  await garden.say('More');
  await chip(garden).click();
  await expect(list(garden)).toContainText('The result that you have not accepted yet goes along, and its tests run again.');
  await pick(garden, 'Start something separate').click();
  const says = garden.page.locator('.asksep');
  await expect(says).toContainText('This work needs fix/one');
  await expect(says).toBeFocused();
  await expect(chip(garden)).toContainText('fix/one');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches needs light.png` });
  await says.getByRole('button', { name: 'Leave it here' }).click();
  await expect(pick(garden, 'fix/one')).toBeFocused();
  await pick(garden, 'Start something separate').click();
  await says.getByRole('button', { name: 'Accept it into a new branch' }).click();
  await expect(garden.view.getByRole('textbox', { name: 'New branch' })).toBeFocused();
  await expect(garden.view.getByText('It has the commits of fix/one too.')).toBeVisible();
});

test('without a connection it says how old it is, and the branches stay usable', async ({ garden }) => {
  await withTwo(garden, 'A job with no connection');
  await garden.palette('Branches of this chat');
  await expect(panel(garden)).toContainText('GitHub did not answer in time. Puffin looks again by itself.');
  await expect(card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Make a pull request' })).toHaveAttribute('aria-disabled', 'true');
  await card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Go on with this' }).click();
  await expect(chip(garden)).toContainText('fix/frost-warning-time');
  await expect(panel(garden)).toContainText('GitHub did not answer in time.'); // Also after an answer that asked nobody.
});

test('two repositories: one row for a name, and the panel has them apart', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both');
  await accept(garden, 'fix/frost');
  await chip(garden).click();
  await expect(pick(garden, 'fix/frost')).toHaveCount(1);
  await expect(pick(garden, 'fix/frost')).toContainText('In both repositories');
  await pick(garden, 'Branches of this chat').click();
  await expect(panel(garden).getByRole('region', { name: 'greenhouse-api' }).getByRole('region', { name: 'fix/frost' })).toBeVisible();
  await expect(card(garden, 'fix/frost')).toHaveCount(2);
  await shoot(garden, 'two repositories');
});

test('nothing is cut off or moves away in small windows, and the sidebar stands over the work there', async ({ garden }) => {
  const { page } = garden;
  await withTwo(garden);
  // The window goes to 720, and zoomed there is less room in it.
  await garden.size(720, 900);
  await page.evaluate(() => (window as unknown as { puffin: Bridge }).puffin.zoom(720 / 560));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(560);
  const height = await page.evaluate(() => innerHeight);
  const place = async (what: string) => (await page.locator(what).boundingBox())!;
  if (await page.evaluate(() => document.body.classList.contains('noside'))) await garden.paneKey('s');
  await garden.settled();
  const [rail, top, open] = [await place('#rail'), await place('#top'), await place('#side')];
  expect(open.x).toBeCloseTo(rail.x + rail.width, 0);
  expect(open.y).toBeCloseTo(top.y + top.height, 0);
  expect(open.y + open.height).toBeCloseTo(height, 0);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches narrow side.png` });
  await garden.paneKey('s');
  await garden.settled();
  await chip(garden).click();
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches narrow list.png` });
  const box = (await list(garden).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(560);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches narrow list.png` });
});

test('the message box shows at least the end of the branch in a pane of any width, and nothing sticks out', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both');
  await accept(garden, 'fix/frost-warning-time');
  const tab = garden.tab('A job for both');
  const seen: number[] = [];
  const sweep = async () => {
    for (const size of [1440, 1200, 1100, 1000, 900, 850, 720]) {
      await garden.size(size, 700);
      await garden.settled();
      await expect.poll(() => wrongIn(garden), String(size)).toEqual([]);
      seen.push(await garden.view.evaluate((one) => one.clientWidth));
    }
  };
  await sweep();
  await garden.size(1440, 900);
  await garden.paneKey('|');
  await tab.click();
  await sweep();
  expect(Math.min(...seen)).toBeLessThan(300);
});

test('four links and a long branch name fit in the message box together, wide and narrow', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/frost-warning-shows-the-wrong-day-after-midnight');
  await garden.view.getByRole('button', { name: 'Add files or links' }).click();
  await page.getByRole('menuitem', { name: 'Issue or pull request…' }).click();
  const all = page.getByRole('dialog', { name: 'Add issues or pull requests' }).getByRole('checkbox');
  await expect(all.nth(3)).toBeVisible();
  for (let at = 0; at < 4; at += 1) await all.nth(at).check();
  await page.keyboard.press('Enter');
  await expect(garden.view.getByRole('list', { name: 'What this message is about' }).getByRole('listitem')).toHaveCount(4);
  await garden.view.getByRole('textbox', { name: 'Message' }).fill('Look at all of these');
  for (const width of [1440, 1100, 720]) {
    await garden.size(width, 800);
    await garden.settled();
    await expect.poll(() => wrongIn(garden), String(width)).toEqual([]);
    await shoot(garden, `with links ${width}`);
  }
  await garden.view.getByRole('button', { name: 'Add files or links' }).click();
  await garden.settled();
  const menu = (await page.getByRole('menu', { name: 'Add to your message' }).boundingBox())!;
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(720);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches with links menu light.png` });
});
