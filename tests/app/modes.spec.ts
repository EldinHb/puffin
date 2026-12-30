import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, type Puffin, test } from './driver.ts';

const chip = ({ view }: Puffin) => view.getByRole('button', { name: /^Mode:/ });
const pick = async (puffin: Puffin, name: string) => {
  await chip(puffin).click();
  await puffin.page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await expect(chip(puffin)).toHaveAccessibleName(`Mode: ${name}`);
};
const plan = ({ view }: Puffin) => view.getByRole('region', { name: 'Plan' });

test('the mode is chosen before the first message, explained in the menu, and changed while the agent works', async ({ puffin: garden }) => {
  const { page, view } = garden;
  execFileSync('git', ['init', '--quiet', join(garden.home, 'garden-planner')]);
  await garden.chooseFolder();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Accept edits');
  await expect(view).toContainText('Accept edits: Changes project files without asking if you can get them back.');
  await expect(view).not.toContainText('without your yes');
  await chip(garden).press('Enter');
  const items = page.getByRole('menu', { name: 'Mode' }).getByRole('menuitemradio');
  await expect(items).toHaveText([/^Ask.+unless they only read or a rule allows them/, /^Accept edits.+if you can get them back/, /^Plan.+until you agree/, /^Auto.+safe/, /^Full access.+push/]);
  await expect(items.nth(1)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');

  await pick(garden, 'Ask');
  await garden.send('Fix the warning');
  await expect(view.getByRole('region', { name: 'Approval' })).toBeVisible();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Ask');
  await pick(garden, 'Full access'); // At once, and without a dialog.
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The choice was for that chat only.
  await garden.newChat();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Accept edits');
});

test('Shift and Tab goes round the modes but not to full access, and nobody is stuck in the box', async ({ garden }) => {
  const { page } = garden;
  const isInBox = () => garden.box.evaluate((box) => box === document.activeElement);
  await garden.box.focus();
  for (const name of ['Plan', 'Auto', 'Ask', 'Accept edits']) {
    await page.keyboard.press('Shift+Tab');
    await expect(chip(garden)).toHaveAccessibleName(`Mode: ${name}`);
    expect(await isInBox()).toBe(true);
  }
  await page.keyboard.press('Tab');
  expect(await isInBox()).toBe(false);
  await garden.box.focus();
  await page.keyboard.press('F6');
  expect(await isInBox()).toBe(false);

  await garden.say('Hello');
  await garden.box.press('Shift+Tab');
  await expect(chip(garden)).toHaveAccessibleName('Mode: Plan');
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('mode full');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(chip(garden)).toHaveAccessibleName('Mode: Full access');
});

test('a mode that the model does not have says why and cannot be chosen', async ({ garden }) => {
  const { page, view } = garden;
  await pick(garden, 'Auto');
  await view.getByRole('button', { name: /^Model:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Fake Small' }).click();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Ask');
  await chip(garden).click();
  // It has Puffin’s safeguards instead, by their own name.
  await expect(page.getByRole('menuitemradio', { name: /^Auto with Puffin’s safeguards/ })).toContainText('No model judges here');
  const auto = page.getByRole('menuitemradio', { name: /^Auto(?! with)/ });
  await expect(auto).toContainText('Fake Small cannot judge by itself what is safe.');
  await expect(auto).toHaveAttribute('aria-disabled', 'true');
  await auto.click({ force: true });
  await expect(chip(garden)).toHaveAccessibleName('Mode: Ask');
  await page.keyboard.press('Escape');
});

test('a mode that an agent only takes between two turns says so while it works', async ({ garden }) => {
  const { page, view } = garden;
  await view.getByRole('button', { name: /^Agent:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Fake Antigravity' }).click();
  await pick(garden, 'Ask');
  await garden.send('Fix the warning');
  await expect(view.getByRole('region', { name: 'Approval' })).toBeVisible();
  const auto = page.getByRole('menuitemradio', { name: /^Auto/ });
  await chip(garden).click();
  await expect(auto).toContainText('Only between two turns. Stop it or wait until it is done.');
  await expect(auto).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await view.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(view.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await pick(garden, 'Auto');
});

test('a plan waits, also over a restart, can be changed, and goes on in a chosen mode', async ({ garden }) => {
  await pick(garden, 'Plan');
  await garden.send('Fix the warning');
  await expect(plan(garden)).toContainText('Use the time zone of the garden');
  await garden.waits('A plan is ready');
  await plan(garden).getByRole('textbox').fill('Leave the tests out');
  await garden.asked();
  await plan(garden).getByRole('button', { name: 'Change the plan' }).press('Enter');
  await expect(garden.view.getByRole('button', { name: /^Go on in/ })).toHaveCount(1);
  await expect(garden.view).toContainText('Leave the tests out');
  await expect(chip(garden)).toHaveAccessibleName('Mode: Plan');

  await garden.asked();
  await garden.view.getByRole('button', { name: 'Another mode' }).press('Enter');
  const menu = garden.page.getByRole('menu').getByRole('menuitemradio').or(garden.page.getByRole('menu').getByRole('menuitem'));
  await expect(menu.filter({ hasText: /^Plan/ })).toHaveCount(0);
  await menu.filter({ hasText: /^Auto/ }).click();
  await garden.finished();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Auto');
  await expect(garden.view).toContainText('It went on in Auto.');
});

test('a turn names the model that worked when it was not the chosen one, and a sum without all prices says so', async ({ garden }) => {
  const { page, view } = garden;
  const cost = view.locator('.composer .use');
  const model = async (name: string) => {
    await view.getByRole('button', { name: /^Model:/ }).click();
    await page.getByRole('menuitemradio', { name }).click();
  };
  await garden.send('Fix the warning');
  await garden.finished();
  await expect(cost).toHaveText(/^(about|under) \$\S+$/);
  await expect(view.getByText('Fake Large', { exact: false }).filter({ hasText: /used|with/i })).toHaveCount(0);

  await model('Fake Small');
  await pick(garden, 'Plan');
  await garden.send('Fix it once more');
  await garden.asked();
  await view.getByRole('button', { name: /^Go on in/ }).press('Enter');
  await garden.finished();
  await expect(view.getByText('Planned with Fake Large')).toHaveCount(1);
  await expect(cost).toHaveText(/^at least \$/);
  await cost.hover();
  await expect(page.locator('.tip')).toContainText('The price of a part is not known.');

  await model('Fake Large'); // What was chosen later says nothing about an earlier turn.
  await expect(view.getByText('Planned with Fake Large')).toHaveCount(1);
});

test('settings: the mode of new chats, and a sandbox per project that is off at first', async ({ garden }) => {
  const { page, view } = garden;
  await garden.palette('settings new chats');
  const option = view.getByRole('region', { name: 'Fake agent' }).getByRole('button', { name: /^Ask/ });
  await option.press('Enter');
  await expect(option).toHaveAttribute('aria-pressed', 'true');
  await garden.newChat();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Ask');

  await garden.palette('settings projects');
  const sandbox = view.getByRole('switch', { name: 'Run commands in a sandbox, in garden-planner' });
  await expect(sandbox).toHaveAttribute('aria-checked', 'false');
  await expect(view).toContainText('Without the sandbox, a command can do what you can do in a terminal.');
  await sandbox.press('Space');
  await expect(sandbox).toHaveAttribute('aria-checked', 'true');
  await page.reload();
  await expect(sandbox).toHaveAttribute('aria-checked', 'true');
});

test('full access is seen at a glance: both themes, light and dark, both sizes, at 200%', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  const look = async (where: string) => {
    await page.waitForTimeout(300); // Colours glide.
    expect.soft((await weakText(page)).weak, where).toEqual([]);
    const seen = await chip(garden).evaluate((one) => {
      const ground = getComputedStyle(one).backgroundColor;
      const { left, right, width, height } = one.getBoundingClientRect();
      const box = one.closest('.composer')!;
      const edge = box.getBoundingClientRect();
      return { hasOwnColour: ground !== 'rgba(0, 0, 0, 0)' && ground !== getComputedStyle(box).backgroundColor, isInside: left >= edge.left && right <= edge.right, isShown: width > 20 && height > 20 };
    });
    expect.soft(seen, where).toEqual({ hasOwnColour: true, isInside: true, isShown: true });
  };
  await garden.turnOnSandbox(); // One line more in the menu.
  await pick(garden, 'Plan');
  await garden.send('Fix the warning');
  await expect(plan(garden)).toBeVisible();
  await pick(garden, 'Full access');
  await garden.paneKey('|');
  await garden.palette('Appearance');
  for (const theme of ['Puffin', 'Ledger']) {
    await page.locator('.theme').filter({ hasText: theme }).click();
    for (const scheme of ['Light', 'Dark']) {
      await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: scheme }).click();
      await garden.tab('Fix the warning').click();
      for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
        await garden.size(width, height);
        await look(`${theme}, ${scheme}, ${width}`);
      }
    }
  }
  await garden.palette('actual size');
  for (let at = 0; at < 12; at++) await garden.palette('zoom in');
  await look('at 200%');
  await chip(garden).press('Enter'); // Playwright's mouse does not know about zoom.
  const menu = page.getByRole('menu', { name: 'Mode' });
  await expect(menu).toBeVisible();
  const inside = await menu.evaluate((one) => {
    const { left, right, top, bottom } = one.getBoundingClientRect();
    return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight && one.scrollHeight <= one.clientHeight;
  });
  expect(inside).toBe(true); // All of it, without scrolling.
});

test('no quick Enter gives full access, whatever is typed, was used lately, or opens', async ({ garden }) => {
  const { page, view } = garden;
  const row = page.getByRole('option', { name: /Mode: Full access/ });
  const now = (name: string) => expect(chip(garden)).toHaveAccessibleName(`Mode: ${name}`);
  await garden.say('Hello');
  for (const query of ['acc', 'access', 'accses', 'mfa', 'full', 'full access', 'mode full']) {
    await garden.palette(query);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    await now('Accept edits');
  }
  // The mode of now is there, and says so.
  await page.keyboard.press('Meta+k');
  await page.keyboard.type('acc');
  await expect(page.getByRole('option').first()).toHaveText(/Mode: Accept edits.*Now/);
  await expect(row).toHaveCount(0);
  await page.keyboard.press('Meta+a');
  await page.keyboard.type('full');
  await expect(row).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('ArrowDown');
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await now('Full access');

  // Used lately, and still not at the top of an empty palette.
  await pick(garden, 'Plan');
  await page.keyboard.press('Meta+k');
  await expect(page.getByRole('option').first()).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The menus open on the mode of now, or on the most careful one.
  await chip(garden).press('Enter');
  await expect(page.getByRole('menuitemradio', { name: /^Plan/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await garden.send('Fix the warning');
  await garden.asked();
  await view.getByRole('button', { name: 'Another mode' }).press('Enter');
  await expect(page.getByRole('menu').getByRole('button').or(page.getByRole('menuitem')).or(page.getByRole('menuitemradio')).first()).toBeFocused();
  await expect(page.locator('.menu button:focus')).toHaveText(/^Ask/);
});

test('with the sandbox on, the mode menu and its tip say so in one line; without it there is nothing', async ({ garden }) => {
  const { page } = garden;
  const line = 'The sandbox is on for this project.';
  const look = async (isOn: boolean) => {
    await page.mouse.move(5, 5);
    await chip(garden).hover();
    await expect(page.locator('.tip')).toContainText('Accept edits.');
    await expect(page.locator('.tip').getByText(line)).toHaveCount(isOn ? 1 : 0);
    await chip(garden).click();
    await expect(page.getByRole('menu', { name: 'Mode' }).getByText(line)).toHaveCount(isOn ? 1 : 0);
    await page.keyboard.press('Escape');
  };
  await look(false);
  await garden.turnOnSandbox();
  await look(true);
  await garden.say('Hello');
  await look(true);
});

test('a question can be answered with a yes that also puts the chat in Auto, and then a push is not asked either', async ({ puffin: garden }) => {
  const { page, view } = garden;
  await garden.chooseFolder();
  await garden.send('I need an approval');
  const ask = view.getByRole('region', { name: 'Approval' });
  const toAuto = ask.getByRole('button', { name: 'Allow, and switch this chat to Auto' });
  await expect(toAuto).toBeVisible();
  // At the left for the eye, and last for Tab.
  const places = await ask.locator('.answers button').evaluateAll((all) => all.map((one) => [one.textContent, one.getBoundingClientRect().left] as const));
  expect(places.at(-1)![0]).toBe('Allow, and switch this chat to Auto');
  expect(Math.min(...places.map(([, left]) => left))).toBe(places.at(-1)![1]);
  for (const mode of ['light', 'dark', 'Ledger']) {
    await garden.palette(mode === 'Ledger' ? 'Use the Ledger theme' : `Use ${mode} mode`);
    await garden.settled();
    expect.soft((await weakText(page)).weak, mode).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/auto-asks-${mode}.png` });
  }
  await ask.getByRole('button', { name: 'Don’t allow' }).focus();
  for (let count = 0; count < 3; count++) await page.keyboard.press('Tab');
  await expect(toAuto).toBeFocused();
  await page.keyboard.press('Enter');
  const said = view.getByText('You switched this chat to Auto. The agent judges by itself what is safe, and Puffin adds no questions about commands or files.');
  await expect(said).toBeVisible();
  await expect(chip(garden)).toHaveAccessibleName('Mode: Auto');
  await garden.wrote('Installed.');
  await garden.settled();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/auto-said-Ledger.png` });

  // The next ones are no questions any more, also not a push.
  await garden.say('Another approval');
  await expect(said).toHaveCount(1);
  await garden.say('push it');
  await expect(view.getByText('Pushed.')).toBeVisible();
  await expect(ask).toHaveCount(0);
});

test('with Puffin’s safeguards a push says who asks and why, can be allowed for the chat, and that is taken back in the settings', async ({ garden }) => {
  const { page, view } = garden;
  const ask = view.getByRole('region', { name: 'Approval' });
  // Only a model without an Auto of its own has them.
  await view.getByRole('button', { name: /^Model:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Fake Small' }).click();
  await pick(garden, 'Auto with Puffin’s safeguards');
  await garden.send('push it');
  await expect(ask).toContainText('Puffin asks this, because it pushes to a remote.');
  const forChat = ask.getByRole('button', { name: 'Allow pushes to acme/garden in this chat' });
  await expect(forChat).toHaveCount(0); // It goes to main.
  await garden.asked();
  await ask.getByRole('button', { name: 'Don’t allow' }).click();
  await garden.finished();

  await garden.send('push the own branch');
  await expect(forChat).toBeVisible();
  await expect(ask).toContainText('Puffin does not ask for those while the chat is in Auto with Puffin’s safeguards, and nobody else looks at them.');
  await expect(ask.getByRole('button')).toHaveText(['Don’t allow', 'Allow once', 'Allow pushes to acme/garden in this chat']);
  for (const [mode, width] of [['light', 1200], ['dark', 1200], ['dark', 560]] as const) {
    await garden.size(width, 800);
    if (width > 600) await garden.palette(`Use ${mode} mode`);
    await garden.settled();
    expect.soft((await weakText(page)).weak, mode).toEqual([]);
    expect(await ask.evaluate((card) => card.scrollWidth <= card.clientWidth)).toBe(true);
    if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/for-chat-${mode}-${width}.png` });
  }
  await garden.size(1200, 800);
  await garden.asked();
  await forChat.press('Enter');
  await expect(view).toContainText('You allowed pushes to acme/garden in this chat: Run a command');
  await garden.finished();
  await garden.send('push the own branch once more');
  await expect(view.getByText('Pushed.')).toHaveCount(2);
  await expect(ask).toHaveCount(0);

  await garden.palette('settings projects');
  const project = view.getByRole('region', { name: 'garden-planner' });
  await expect(project).toContainText(/pushes to acme\/garden, only in the chat “.+” while it is in Auto with Puffin’s safeguards/);
  await project.getByRole('button', { name: /^Take back pushes to acme/ }).press('Enter');
  await expect(project).not.toContainText('acme/garden');
});
