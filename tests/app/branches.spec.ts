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
  await garden.settled();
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

test('a message that is sent while the chat goes to another branch goes after that, and not when it cannot go there', async ({ garden }) => {
  const box = garden.view.getByRole('textbox', { name: 'Message' });
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/one');
  await retitle(garden, 'A job on a slow branch');
  await chip(garden).click();
  await pick(garden, 'Start something separate').click();
  await expect(chip(garden)).toContainText('New branch, from main');
  await garden.send('Now a map');
  await expect(garden.view.locator('.bubble')).toHaveText(['A job: warn for frost', 'Now a map']);
  await expect(garden.view.locator('.notice')).toHaveCount(0);
  await accept(garden, 'try/map');

  // The user went on typing, so the list is gone when the answer comes.
  await retitle(garden, 'A job on a slow branch that builds on it');
  await chip(garden).click();
  await pick(garden, 'fix/one').click();
  await garden.send('Only for fix/one');
  await expect(garden.view).toContainText('needs try/map, so this chat goes on there. Your message was not sent.');
  await expect(box).toHaveValue('Only for fix/one');
  await expect(garden.view.locator('.bubble')).toHaveCount(2);
  await expect(chip(garden)).toContainText('try/map');
  // It is only in the box now, so what the user does with it there counts, also after a restart.
  await box.fill('');
  await garden.page.reload();
  await expect(chip(garden)).toContainText('try/map');
  await garden.settled();
  await expect(garden.view.locator('.bubble')).toHaveCount(2);
  await expect(box).toHaveValue('');
});

test('what changed on a branch shows all of it, and a refusal in words', async ({ garden }) => {
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/one');
  await garden.palette('Branches of this chat');
  await expect(panel(garden).getByRole('heading', { name: 'Branches of this chat' })).toBeFocused();
  expect(await card(garden, 'fix/one').page().evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('none');
  const panes = await garden.page.locator('.pane').count();
  await card(garden, 'fix/one').getByRole('button', { name: 'What changed' }).click();
  const changes = garden.page.getByRole('region', { name: 'What changed in fix/one' });
  await expect(changes).toContainText('3 files changed');
  await expect(changes).toContainText('in fix/one, compared with main');
  await expect(changes.locator('section').first()).toContainText('warning.ts');
  expect(await garden.page.locator('.pane').count()).toBe(panes); // A tab beside the branches.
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
  await garden.page.waitForTimeout(450); // What it sends can be read first.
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
  await garden.settled();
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

test('a branch that nothing more can go into warns where the next message goes, at every width', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await openPull(garden);
  for (const [title, says] of [['A closed pull', 'Closed. Start something separate, or open it again on GitHub'], ['A merged pull', 'Merged. A new message starts a new branch']] as const) {
    await retitle(garden, title);
    await garden.palette('Branches of this chat');
    await chip(garden).click(); // It looks again.
    await expect(pick(garden, 'fix/one')).toContainText(`Goes on here · ${says}`);
    await expect(card(garden, 'fix/one')).toContainText(says);
    await expect(chip(garden)).toHaveAccessibleName(`Your next message goes on with fix/one. ${says}`);
    await garden.settled();
    expect((await weakText(page)).weak).toEqual([]);
    await page.keyboard.press('Escape');
    for (const width of [1440, 900, 720]) {
      await garden.size(width, 800);
      await expect(chip(garden).locator('.trouble')).toBeVisible();
    }
    await garden.size(1440, 900);
    await expect(side(garden).locator('.trouble')).toHaveCount(0); // There every finished chat would have it.
    await shoot(garden, title.toLowerCase().slice(2));
  }
});

test('a push that comes too late says so, is not offered again, and a fast-forward has its button', async ({ garden }) => {
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await openPull(garden);
  await garden.palette('Branches of this chat');
  await expect(card(garden, 'fix/one')).toContainText('Pull request 50 is open');
  await retitle(garden, 'A job to push of others, push refused');
  await chip(garden).click(); // It looks again.
  await garden.page.keyboard.press('Escape');
  const push = card(garden, 'fix/one').getByRole('button', { name: 'Push them to pull request 50' });
  await expect(push).toBeVisible();
  await garden.page.waitForTimeout(450);
  await push.click();
  await expect(card(garden, 'fix/one')).toContainText('Somebody pushed to pull request 50 since. Nothing was sent. Bring them together with git pull on this branch, then push again.');
  await expect(push).toHaveCount(0);
  await expect(card(garden, 'fix/one')).toContainText('Has other commits here than on GitHub');
  await expect(card(garden, 'fix/one')).toContainText('Somebody pushed to pull request 50 since.');
  await expect(card(garden, 'fix/one').getByText('git pull')).toHaveCount(1);
  await expect(card(garden, 'fix/one')).toBeFocused();
  await expect(side(garden).locator('.trouble')).toHaveCount(1);
  await shoot(garden, 'push refused');

  await retitle(garden, 'A job to push of others, push refused, remote moved');
  await chip(garden).click();
  await garden.page.keyboard.press('Escape');
  await expect(card(garden, 'fix/one')).toContainText('GitHub has newer commits');
  await expect(card(garden, 'fix/one')).not.toContainText('git pull');
  await garden.page.waitForTimeout(450);
  await card(garden, 'fix/one').getByRole('button', { name: 'Get the newer commits' }).click();
  await expect(card(garden, 'fix/one')).toContainText('Pull request 50 is open');
  await expect(card(garden, 'fix/one')).not.toContainText('Somebody pushed');
});

test('one line in the chat says where it goes on, until the next message', async ({ garden }) => {
  const told = garden.view.locator('.told');
  const chooses = async (name: string) => {
    await chip(garden).click();
    await pick(garden, name).click();
    await expect(list(garden)).toHaveCount(0);
  };
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/one');
  await chooses('Start something separate');
  await expect(told).toHaveText('Your next message starts from main.');
  await chooses('fix/one');
  await expect(told).toHaveText('Your next message goes on with fix/one.');
  await chooses('Start something separate');
  await expect(told).toHaveText('Your next message starts from main.');
  await shoot(garden, 'told');
  await garden.say('Now a map');
  await expect(garden.view.getByRole('textbox', { name: 'New branch' })).toHaveValue(/./);
  await chooses('fix/one');
  await expect(told).toHaveText(['Your next message starts from main.', 'Your next message goes on with fix/one. The result that you have not accepted yet came along.']);
});

test('who goes to the chat while the panel changes the branch stays there', async ({ garden }) => {
  await withTwo(garden, 'A job on a slow branch');
  await garden.palette('Branches of this chat');
  await card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Go on with this' }).click();
  const box = garden.page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await expect(card(garden, 'fix/frost-warning-time')).toContainText('Goes on here');
  await expect(snack(garden)).toContainText('Your next message goes on with fix/frost-warning-time');
  await garden.page.keyboard.type('Still here');
  await expect(box).toHaveValue('Still here');
});

test('a long name is cut in the middle, on the button and in the list of chats, where only then a tip has all of it', async ({ garden }) => {
  const { page } = garden;
  const long = 'fix/frost-warning-shows-the-wrong-day-after-midnight-in-tokyo';
  const tip = page.locator('.tip');
  await garden.say('A job whose remote moved');
  await accept(garden, 'fix/one');
  const row = side(garden).locator('[data-chat]').first();
  await expect(side(garden).locator('.trouble')).toHaveCount(1); // GitHub has newer commits.
  await side(garden).locator('.mid').first().hover();
  await page.waitForTimeout(600);
  await expect(tip).toHaveCount(0);

  await retitle(garden, 'A job: warn for frost');
  await chip(garden).click();
  await pick(garden, 'Start something separate').click();
  await garden.say('Now a map');
  await accept(garden, long);
  await garden.say('And more');
  const into = garden.view.getByRole('button', { name: `Accept into ${long}`, exact: true });
  const arrow = garden.view.getByRole('button', { name: 'Another way to accept' });
  for (const width of [1440, 900, 720]) {
    await garden.size(width, 800);
    await garden.settled();
    await expect(into).toBeVisible();
    const [a, b, card] = [(await into.boundingBox())!, (await arrow.boundingBox())!, (await garden.view.locator('.result').last().boundingBox())!];
    expect(b.y + b.height / 2, String(width)).toBeCloseTo(a.y + a.height / 2, 0);
    expect(b.x - a.x - a.width, String(width)).toBeLessThan(10);
    expect(b.x + b.width, String(width)).toBeLessThanOrEqual(card.x + card.width);
    expect(await into.locator('.mid > :last-child').evaluate((end) => end.getBoundingClientRect().right <= end.closest('button')!.getBoundingClientRect().right)).toBe(true);
    await shoot(garden, `long name ${width}`);
  }
  await garden.size(1440, 900);
  await row.scrollIntoViewIfNeeded();
  const name = side(garden).locator('.mid', { hasText: 'fix/frost' }).first();
  await name.hover();
  await expect(tip).toHaveText(long);
  const [at, box] = [(await tip.boundingBox())!, (await side(garden).boundingBox())!];
  expect(at.x).toBeGreaterThanOrEqual(box.x + box.width);
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches tip.png` });
});

test('with two repositories the cost and the word make room before the branch is cut', async ({ puffin: garden }) => {
  await garden.chooseTwo();
  await garden.say('A job for both');
  await accept(garden, 'fix/frost-warning-time');
  const seen: string[] = [];
  for (const size of [1440, 1200, 1100, 1000, 900, 800]) {
    await garden.size(size, 900);
    await garden.settled();
    seen.push(
      await garden.view.locator('.composer').evaluate((box, size) => {
        const shows = (what: string) => [...box.querySelectorAll<HTMLElement>(what)].some((one) => one.offsetWidth > 0);
        const name = box.querySelector('.branchchip .mid > :first-child')!;
        return JSON.stringify({ size, room: box.querySelector('.chips')!.clientWidth, cost: shows('.use'), word: shows('.unit, .unit-short'), cut: name.scrollWidth > name.clientWidth });
      }, size),
    );
  }
  for (const one of seen) {
    const { cost, word, cut } = JSON.parse(one) as { cost: boolean; word: boolean; cut: boolean };
    expect(cut && (cost || word), seen.join('\n')).toBe(false);
  }
  await garden.size(1440, 900);
  await shoot(garden, 'two repositories 1440');
  // A longer name needs the room of both, also in a wide window.
  await chip(garden).click();
  await pick(garden, 'Start something separate').click();
  await garden.say('Now a map');
  await accept(garden, 'fix/frost-warning-shows-the-wrong-day');
  await expect(garden.view.locator('.chips .use')).toBeHidden();
  await expect(garden.view.locator('.chips .repositories')).toBeVisible();
  await expect(garden.view.locator('.chips .unit')).toBeHidden();
});

const goHome = (garden: Puffin) => side(garden).locator('[data-chat]').first().click();
const pushDialog = (garden: Puffin) => garden.page.getByRole('dialog', { name: 'Push 1 commit to pull request 50?' });
async function pushes(garden: Puffin) {
  await garden.view.getByRole('button', { name: 'Push it to pull request 50' }).click();
  await expect(pushDialog(garden).getByRole('listitem')).toHaveCount(1);
  await expect(pushDialog(garden)).toContainText('This commit was not made in this chat.');
  await garden.asked(pushDialog(garden));
  await pushDialog(garden).getByRole('button', { name: 'Push', exact: true }).click();
  await expect(garden.view.getByRole('button', { name: 'Push it to pull request 50' })).toHaveCount(0);
}

test('a branch that the user merged without a pull request takes nothing more, and new work starts from main', async ({ garden }) => {
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await garden.palette('Branches of this chat');
  await retitle(garden, 'A job merged locally');
  await chip(garden).click(); // It looks again.
  await expect(pick(garden, 'fix/one')).toContainText('Goes on here · Merged. A new message starts a new branch');
  await garden.page.keyboard.press('Escape');
  await expect(chip(garden).locator('.trouble')).toBeVisible();
  await expect(card(garden, 'fix/one')).toContainText('Merged. A new message starts a new branch');
  await expect(card(garden, 'fix/one').getByRole('button', { name: 'Make a pull request' })).toHaveCount(0);
  await expect(card(garden, 'fix/one').getByRole('button', { name: 'What changed' })).toBeVisible();
  await expect(side(garden).locator('.trouble')).toHaveCount(0);
  await expect(side(garden).locator('.line .pl')).toHaveText(/merged$/);
  await goHome(garden);
  await expect(garden.view.getByRole('button', { name: 'Make a pull request' })).toHaveCount(0);
  // The message starts a new branch by itself, before the agent gets it.
  await garden.say('More');
  await expect(garden.view.getByRole('button', { name: /^Accept into a new branch/ })).toBeVisible();
  await expect(garden.view.getByRole('button', { name: 'Accept into fix/one' })).toHaveCount(0);
  await shoot(garden, 'merged locally');
  await garden.settled();
  expect((await weakText(garden.page)).weak).toEqual([]);
});

test('with a pull request that somebody opened by hand, the work goes to that one: from the result and from the panel', async ({ garden }) => {
  const { view, page } = garden;
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await retitle(garden, 'A job by hand');
  const make = view.getByRole('button', { name: 'Make a pull request' });
  await make.click();
  await expect(view.getByText('Pull request 50 of fix/one is open already. Push this work to that one.')).toBeVisible();
  await expect(make).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Push it to pull request 50' })).toHaveCount(1);
  await expect(view.locator('.proposal')).toHaveCount(0); // The agent wrote nothing.
  await shoot(garden, 'by hand');
  await garden.settled();
  expect((await weakText(page)).weak).toEqual([]);
  await pushes(garden);
  await expect(view.getByText('Pull request 50 of fix/one is open already. It has this work now.')).toBeVisible();

  await garden.palette('Branches of this chat');
  await expect(card(garden, 'fix/one').getByRole('button', { name: 'Push it to pull request 50' })).toBeVisible();
  await expect(card(garden, 'fix/one').getByRole('button', { name: 'Make a pull request' })).toHaveCount(0);
});

test('from the panel, a pull request that is there already gives the push in place of a new one', async ({ garden }) => {
  await garden.say('A job');
  await accept(garden, 'fix/one');
  await garden.palette('Branches of this chat');
  const make = card(garden, 'fix/one').getByRole('button', { name: 'Make a pull request' });
  await expect(make).toBeEnabled();
  await expect(panel(garden).getByText('Looking on GitHub')).toHaveCount(0);
  await retitle(garden, 'A job by hand');
  await make.click();
  await expect(card(garden, 'fix/one')).toContainText('Pull request 50 of fix/one is open already. Push this work to pull request 50.');
  await expect(make).toHaveCount(0);
  await expect(card(garden, 'fix/one')).toBeFocused();
  const push = card(garden, 'fix/one').getByRole('button', { name: 'Push it to pull request 50' });
  await garden.page.waitForTimeout(450);
  await push.click();
  await expect(garden.page.getByText('Pushed to pull request 50', { exact: true })).toHaveCount(1);
  await expect(card(garden, 'fix/one')).not.toContainText('is open already');
});

for (const hasIt of [false, true]) {
  test(`a pull request that somebody opened just before the click: nothing goes, and ${hasIt ? 'it has the work already' : 'the work can go to that one'}`, async ({ garden }) => {
    const { view, page } = garden;
    await garden.say('A job');
    await accept(garden, 'fix/one');
    await view.getByRole('button', { name: 'Make a pull request' }).click();
    await view.locator('.proposal').getByRole('button', { name: 'Look at it' }).click();
    await view.getByRole('textbox', { name: 'Title' }).fill('My own title');
    await retitle(garden, `A job opened meanwhile${hasIt ? '' : ' to push'}`);
    const open = view.getByRole('button', { name: 'Open pull request' });
    await open.click();
    const said = 'Pull request 50 of fix/one is open already. Nothing was sent, and it does not have the title and text from here.';
    const then = hasIt ? 'It has this work already. Change its title and text on GitHub.' : 'Push this work to that one.';
    await expect(view.getByText(`${said} ${then}`)).toBeVisible();
    await expect(open).toHaveCount(0);
    await expect(view.getByRole('textbox', { name: 'Title' })).toHaveValue('My own title'); // To copy.
    await expect(view.getByRole('button', { name: 'Put away' })).toBeVisible();
    await expect(view.getByRole('button', { name: 'Pull request 50', exact: true })).toBeVisible();
    const push = view.getByRole('button', { name: 'Push it to pull request 50' });
    await expect(push).toHaveCount(hasIt ? 0 : 1);
    await shoot(garden, `opened meanwhile${hasIt ? ', has it' : ''}`);
    await garden.settled();
    expect((await weakText(page)).weak).toEqual([]);
    await goHome(garden);
    const proposal = view.locator('.proposal');
    await expect(proposal).toContainText(then);
    await expect(view.getByRole('button', { name: 'Push it to pull request 50' })).toHaveCount(hasIt ? 0 : 1); // Once in the chat.
    await shoot(garden, `opened meanwhile card${hasIt ? ', has it' : ''}`);
    if (!hasIt) {
      await proposal.getByRole('button', { name: 'Push it to pull request 50' }).click();
      await garden.asked(pushDialog(garden));
      await pushDialog(garden).getByRole('button', { name: 'Push', exact: true }).click();
      await expect(proposal).toContainText('It has this work now.');
    }
    await proposal.getByRole('button', { name: 'Put away' }).click();
    await expect(proposal).toHaveCount(0);
  });
}

test('a character that turns a name around is written out, wherever a branch or a file is named', async ({ garden }) => {
  const { page, view } = garden;
  const [raw, name] = ['fix/one\u202Efdp', 'fix/one⟨U+202E⟩fdp'];
  await garden.say('A job with a hidden name');
  await garden.say('And more of the hidden name');
  await expect(view.locator('.result .path').filter({ hasText: 'notes⟨U+202E⟩exe.txt' }).first()).toBeVisible();
  const box = view.getByRole('textbox', { name: 'New branch' });
  await expect(box).toHaveValue(/./);
  await box.fill(raw);
  await box.press('Enter');
  await expect(view.locator('.accepted').last()).toContainText(`Accepted into the new branch ${name}`);
  await expect(chip(garden)).toHaveAccessibleName(`Your next message goes on with ${name}. No pull request yet`);
  await expect(chip(garden)).toHaveAttribute('data-tip', new RegExp('fix/one⟨U\\+202E⟩fdp'));
  await expect(side(garden).locator('.mid').first()).toHaveAttribute('data-tip', name);
  await chip(garden).click();
  await expect(pick(garden, name)).toBeVisible();
  await page.keyboard.press('Escape');
  await garden.palette('Branches of this chat');
  await card(garden, name).getByRole('button', { name: 'What changed' }).click();
  await expect(page.getByRole('region', { name: `What changed in ${name}` })).toContainText('notes⟨U+202E⟩exe.txt'); // The engine got the name as it is.
  await expect(page.getByRole('region', { name: 'src/frost/notes⟨U+202E⟩exe.txt' })).toBeVisible();
  await shoot(garden, 'hidden name');
  await goHome(garden);
  await view.getByRole('button', { name: 'Make a pull request' }).last().click();
  await expect(view.locator('.proposal')).toContainText(`${name} into main`);
  await view.locator('.proposal').getByRole('button', { name: 'Look at it' }).click();
  await expect(view.getByText(`${name} into main`)).toBeVisible();
  // Nowhere on the page, also not in a tip or in what a screen reader says. What the user typed or looks for is a key.
  const left = await page.evaluate(() => [...document.querySelectorAll('body *')].flatMap((one) => [
    ...[...one.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? ''),
    ...['aria-label', 'data-tip', 'title', 'aria-description'].map((key) => one.getAttribute(key) ?? ''),
  ]).filter((text) => text.includes('\u202e')));
  expect(left).toEqual([]);
});

test('old branches are cleaned up by keyboard, after a confirmation that says what goes', async ({ garden }) => {
  const { page } = garden;
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/frost-warning-time');
  await garden.palette('clean up branches');
  const part = panel(garden).getByRole('region', { name: 'Clean up branches' });
  const old = (name: string) => part.getByRole('group', { name, exact: true });
  const box = (name: string, where: string) => old(name).getByRole('checkbox', { name: where });
  await expect(part.getByRole('heading', { name: 'Clean up branches' })).toBeFocused();
  await expect(old('try/drip-lines')).toContainText('2 commits that main does not have');
  await expect(part.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(box('feature/zones', 'On origin')).toBeDisabled();
  await expect(box('feature/zones', 'On origin')).toHaveAccessibleDescription(/Pull request #52 is open/);
  const main = part.getByRole('button', { name: /^Remove/ });
  await expect(main).toHaveAttribute('aria-disabled', 'true');

  await page.keyboard.press('Tab'); // Close
  await page.keyboard.press('Tab'); // Look again
  await page.keyboard.press('Tab');
  await expect(part.getByRole('button', { name: 'Tick all of these' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(main).toHaveText('Remove 2 here and 2 on origin');
  await box('try/drip-lines', 'On this computer').focus();
  await page.keyboard.press('Space');
  await expect(main).toHaveText('Remove 3 here and 2 on origin');
  await main.focus();
  await page.keyboard.press('Enter');
  const ask = part.getByRole('group', { name: 'Remove these branches?' });
  await expect(ask).toBeFocused();
  await expect(ask).toContainText('On origin: fix/old-day and sam/seed-list');
  await expect(ask).toContainText('The default branch does not have all commits of try/drip-lines. Puffin keeps them');
  await expect(ask).toContainText('Others cannot use them on origin any more.');
  // Escape goes back, and nothing went.
  await page.keyboard.press('Escape');
  await expect(main).toBeFocused();
  await page.keyboard.press('Enter');
  await garden.settled();
  expect((await weakText(page)).weak).toEqual([]);
  await shoot(garden, 'clean up ask');
  await ask.focus(); // The palette, which the shots used, puts the focus at the tab.
  await page.waitForTimeout(450); // An earlier click would be meant for what stood there before.
  await page.keyboard.press('Tab');
  await expect(ask.getByRole('button', { name: 'Remove 3 here and 2 on origin' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(snack(garden)).toContainText('Removed 3 here and 2 on origin.');
  await expect(old('fix/old-day')).toHaveCount(0);
  await expect(old('try/drip-lines')).toHaveCount(1); // It is still on origin.
  await expect(part).toContainText('git branch try/drip-lines refs/puffin/removed/try/drip-lines');
  await expect(part.getByRole('heading', { name: 'Clean up branches' })).toBeFocused();

  // What the remote does not let go stays, with why at its row.
  await side(garden).locator('[data-chat]').first().click();
  await garden.say('removal refused');
  await box('try/drip-lines', 'On origin').check();
  await main.click();
  await page.waitForTimeout(450);
  await ask.getByRole('button', { name: 'Remove 1 on origin' }).press('Enter');
  await expect(old('try/drip-lines').getByRole('alert')).toContainText('protected branch hook declined');
  await expect(snack(garden)).toContainText('Nothing was removed.');
  await expect(box('try/drip-lines', 'On origin')).not.toBeChecked();

  // Without the remote there is still something to do here.
  await side(garden).locator('[data-chat]').first().click();
  await expect(part.getByRole('button', { name: 'Look again at garden-planner' })).toBeVisible(); // The list has come again.
  await garden.say('remote away');
  await part.getByRole('button', { name: 'Look again at garden-planner' }).press('Enter');
  await expect(part).toContainText('You can still clean up on this computer.');
  await expect(box('try/drip-lines', 'On origin')).toBeDisabled();
  await expect(box('wip/greenhouse', 'On this computer')).toBeDisabled();
  await expect(box('fix/frost-warning-time', 'On this computer')).toBeEnabled();
  for (const look of ['dark mode', 'Ledger', 'light mode']) {
    await garden.palette(look);
    await garden.settled();
    expect((await weakText(page)).weak, look).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/branches clean up ${look}.png` });
  }
  await garden.palette('use the puffin theme');
  await garden.size(760, 700);
  await garden.settled();
  expect(await panel(garden).evaluate((one) => one.scrollWidth - one.clientWidth)).toBe(0);
  await shoot(garden, 'clean up narrow');

  // It closes, and the focus goes to what opens it.
  await part.getByRole('button', { name: 'Close clean up' }).press('Enter');
  await expect(part).toHaveCount(0);
  await expect(panel(garden).getByRole('button', { name: 'Clean up branches' })).toBeFocused();
});

test('a finished branch has a button that opens the clean up with it ticked', async ({ garden }) => {
  await garden.say('A job: warn for frost');
  await accept(garden, 'fix/frost-warning-time');
  await openPull(garden);
  await retitle(garden, 'A merged pull');
  await chip(garden).click(); // It looks again.
  await list(garden).locator('.pick', { hasText: 'Branches of this chat' }).click();
  await card(garden, 'fix/frost-warning-time').getByRole('button', { name: 'Remove fix/frost-warning-time' }).press('Enter');
  const part = panel(garden).getByRole('region', { name: 'Clean up branches' });
  const box = part.getByRole('group', { name: 'fix/frost-warning-time', exact: true }).getByRole('checkbox', { name: 'On this computer' });
  await expect(box).toBeChecked();
  await expect(box).toBeFocused();
  await expect(part.getByRole('checkbox', { checked: true })).toHaveCount(1);
});
