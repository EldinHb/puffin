import type { Page } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Texts to use again, what agents can do by name, and what is used of a subscription.

const box = (garden: Puffin) => garden.view.getByRole('textbox', { name: 'Message' });
const results = (page: Page) => page.getByRole('option');

async function find(page: Page, words: string) {
  await page.keyboard.press('Meta+K');
  await page.getByRole('combobox', { name: 'Find a chat or command' }).fill(words);
}

/** With the keyboard alone, from the focus on "New prompt". */
async function makePrompt(garden: Puffin, name: string, text: string) {
  const { page } = garden;
  await garden.palette('Prompts');
  await page.getByRole('button', { name: 'New prompt' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
  await page.keyboard.type(name);
  await page.keyboard.press('Tab');
  await page.keyboard.type(text);
  await page.getByRole('button', { name: 'Save' }).press('Enter');
  await expect(page.getByRole('button', { name: 'New prompt' })).toBeFocused();
}

test('a prompt is made, changed, removed and brought back', async ({ garden }) => {
  const { page } = garden;
  await garden.palette('Prompts');
  await page.getByRole('button', { name: 'New prompt' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(garden.view).toContainText('The prompt has no name yet.');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await makePrompt(garden, 'Look for old words', 'Look for words that a visitor would not know.');
  const row = garden.view.getByRole('listitem', { name: 'Look for old words' });
  await expect(row).toContainText('Look for words that a visitor would not know.');

  await row.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Text' }).fill('Look for hard words.');
  await page.keyboard.press('Escape'); // It keeps what was typed.
  await expect(page.getByRole('textbox', { name: 'Text' })).toHaveValue('Look for hard words.');
  await page.getByRole('button', { name: 'Offered in: All projects' }).click();
  await page.getByRole('menuitemradio', { name: 'garden' }).first().click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(row.getByRole('button', { name: 'Edit' })).toBeFocused();
  await expect(row).toContainText('Look for hard words.');
  await expect(row).toContainText('Only in garden');

  await row.getByRole('button', { name: 'Remove' }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row).toContainText('Only in garden');
});

test('a prompt goes in the reply box after what is there, and is not sent', async ({ garden }) => {
  const { page } = garden;
  await makePrompt(garden, 'Look for old words', 'Look for hard words.');
  await garden.newChat();
  await box(garden).fill('In the banner.');
  await find(page, 'old words');
  await expect(results(page).first()).toContainText('Look for old words');
  await expect(results(page).first()).toContainText('Prompt');
  await page.keyboard.press('Enter');
  await expect(box(garden)).toHaveValue('In the banner.\n\nLook for hard words.');
  await expect(box(garden)).toBeFocused();
  await page.keyboard.type(' Thanks.');
  await expect(box(garden)).toHaveValue('In the banner.\n\nLook for hard words. Thanks.');
  await expect(garden.view.locator('.user')).toHaveCount(0);

  // From something that is not a chat, it goes in the new chat that is open.
  await garden.palette('Appearance');
  await find(page, 'old words');
  await page.keyboard.press('Enter');
  await expect(box(garden)).toHaveValue(/Thanks\.\n\nLook for hard words\.$/);
});

test('what an agent can do by name is in the palette, with the agent beside it, and starts the message', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await box(garden).fill('Only the banner.');
  await find(page, 'frost-notes');
  const command = results(page).filter({ hasText: '/frost-notes' });
  await expect(command).toContainText('Fake agent');
  await expect(command).toContainText('Writes notes for the next release.');
  await command.click();
  await expect(box(garden)).toHaveValue('/frost-notes Only the banner.');
  await expect(box(garden)).toBeFocused();

  // Another agent has its own, or none.
  await garden.view.getByRole('button', { name: 'Agent: Fake agent' }).click();
  await page.getByRole('menuitemradio', { name: 'Fake Antigravity' }).click();
  await find(page, '/frost-notes');
  await expect(results(page).filter({ hasText: 'Writes notes' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});

test('the Agent menu says what is used of a subscription, only for agents that report it', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await garden.view.getByRole('button', { name: /^Agent: / }).click();
  const menu = page.getByRole('menu', { name: 'Agent' });
  const claude = menu.getByRole('menuitemradio', { name: 'Fake agent' });
  await expect(claude).toContainText('Fake agent, Max');
  await expect(claude).toContainText(/5 hours: 38% used, starts again (at|on \w+ at) \d\d:\d\d/);
  await expect(claude).toContainText(/Week: 91% used, starts again on \w+ at \d\d:\d\d/);
  await expect(menu.getByRole('menuitemradio', { name: 'Fake Codex' })).toContainText('Week: 12% used');
  await expect(menu.getByRole('menuitemradio', { name: 'Fake Antigravity' })).not.toContainText('used');
  const bar = await claude.locator('.used').first().evaluate((one) => one.querySelector('i i')!.getBoundingClientRect().width / one.querySelector('i')!.getBoundingClientRect().width);
  expect(bar).toBeCloseTo(0.38, 1);
});

test('all of it can be read, and nothing is cut off: light, dark and Ledger, both sizes, and at 200%', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  await makePrompt(garden, 'Look for old words', 'Look for words that a visitor would not know, and say per word what would be better in one line each.');
  await garden.newChat();
  await garden.palette('Prompts');
  await garden.view.getByRole('button', { name: 'New prompt' }).click();
  await garden.view.getByRole('button', { name: 'Save' }).click();
  await expect(garden.view).toContainText('The prompt has no name yet.');
  const shots = process.env.PUFFIN_SHOTS;
  const cut = () => page.evaluate(() => [...document.querySelectorAll('.content[data-focus] .scroll, .promptform, .menu, .pal-list')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className));
  const look = async (name: string) => {
    await garden.settled();
    expect.soft((await weakText(page)).weak, name).toEqual([]);
    expect.soft(await cut(), name).toEqual([]);
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
  };
  const all = async (name: string) => {
    await garden.palette('Prompts');
    await look(`${name} page`);
    await find(page, 'look');
    await expect(results(page).first()).toBeVisible();
    await look(`${name} palette`);
    await page.keyboard.press('Escape');
    await garden.tab('New chat').click();
    await garden.view.getByRole('button', { name: /^Agent: / }).click();
    await look(`${name} menu`);
    await page.keyboard.press('Escape');
  };
  for (const theme of ['light mode', 'dark mode', 'ledger']) {
    await garden.palette(theme);
    for (const [width, height] of [[1440, 900], [1100, 700]] as const) {
      await garden.size(width, height);
      await all(`${theme} ${width}`);
    }
  }
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(700);
  await all('200%');
});
