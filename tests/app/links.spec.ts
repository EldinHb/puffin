import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';

// Several issues and pull requests with one message. GitHub is played here.

const box = (garden: Puffin) => garden.view.getByRole('textbox', { name: 'Message' });
const about = (garden: Puffin) => garden.view.getByRole('list', { name: 'What this message is about' });
const picker = ({ page }: Puffin) => page.getByRole('dialog', { name: 'Add issues or pull requests' });
const pick = (garden: Puffin, name: string) => picker(garden).getByRole('checkbox', { name });
const undo = ({ page }: Puffin) => page.locator('.snack').getByRole('button', { name: /^Undo/ });

async function openPicker(garden: Puffin) {
  await garden.view.getByRole('button', { name: 'Add files or links' }).click();
  await garden.page.getByRole('menuitem', { name: 'Issue or pull request…' }).click();
  await expect(picker(garden).getByRole('checkbox').first()).toBeVisible();
}

const paste = (page: Page, text: string) =>
  page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    if (document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))) document.execCommand('insertText', false, text);
  }, text);

test('several are ticked in one go, stay with the draft, and go with the first message and with a later one', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await openPicker(garden);
  await pick(garden, 'The frost warning').check();
  // What is ticked stays while the user looks for more.
  await page.keyboard.press('Shift+Tab');
  await picker(garden).getByRole('textbox').fill('41');
  await expect(picker(garden).getByRole('checkbox')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(pick(garden, 'Use the time zone')).toBeChecked();
  await expect(picker(garden).getByRole('status')).toHaveText('Chosen: issue 12 and pull request 41');
  await expect(picker(garden).getByRole('button', { name: 'Add 2 links' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(picker(garden)).toHaveCount(0);
  await expect(box(garden)).toBeFocused();
  await expect(about(garden).getByRole('listitem')).toHaveCount(2);

  // With only links nothing goes, and it says why.
  await page.keyboard.press('Enter');
  await expect(garden.view).toContainText('Say what the agent should do with these links.');
  await page.reload();
  await expect(about(garden).getByRole('listitem')).toHaveCount(2);

  await garden.send('A job: compare them');
  const said = garden.view.locator('.msg.user');
  await expect(said.first().locator('.sourcelink')).toHaveText([/^Issue 12: The frost/, /^Pull request 41: Use the time zone/]);
  await expect(about(garden)).toHaveCount(0);
  await garden.finished();

  // In a running chat too. What is there already cannot be chosen twice.
  await openPicker(garden);
  await pick(garden, 'Show the lowest').check();
  await picker(garden).getByRole('button', { name: 'Add link' }).click();
  await openPicker(garden);
  await expect(pick(garden, 'Show the lowest')).toBeDisabled();
  await page.keyboard.press('Escape');
  await garden.send('And this one');
  await expect(said).toHaveCount(2);
  await expect(said.last().locator('.sourcelink')).toHaveText(/^Issue 9: /);
  await expect(about(garden)).toHaveCount(0);

  // Back to before that message, its link is in the box again. The undo takes it out.
  await garden.finished();
  await said.last().hover();
  await said.last().getByRole('button', { name: 'Rewind to before this message' }).click();
  await expect(about(garden)).toContainText('Issue 9');
  await garden.view.getByRole('button', { name: 'Undo the rewind' }).click();
  await expect(about(garden)).toHaveCount(0);
});

test('a pasted address becomes a link in a running chat, and one undo gives the text back', async ({ garden }) => {
  const { page } = garden;
  const address = 'https://example.com/garden/greenhouse/issues/9';
  await garden.newChat();
  await garden.say('Hello');
  await box(garden).fill('Fix ');
  await paste(page, address);
  await expect(about(garden)).toContainText('Issue 9: Show the lowest temperature');
  await expect(box(garden)).toHaveValue('Fix ');
  await page.keyboard.press('Meta+z');
  await expect(about(garden)).toHaveCount(0);
  await expect(box(garden)).toHaveValue(`Fix ${address}`);

  // The button does the same, also after more was typed.
  await box(garden).fill('Fix ');
  await paste(page, address);
  await expect(about(garden)).toHaveCount(1);
  await box(garden).fill('Fix now');
  await undo(garden).click();
  await expect(about(garden)).toHaveCount(0);
  await expect(box(garden)).toHaveValue(`Fix now ${address}`);

  // Of a repository that is not in the project it stays text.
  await box(garden).fill('');
  await paste(page, 'https://example.com/other/house/issues/9');
  await page.waitForTimeout(500);
  await expect(about(garden)).toHaveCount(0);
  await expect(box(garden)).toHaveValue('https://example.com/other/house/issues/9');
});

const cursor = (garden: Puffin) => box(garden).evaluate((one: HTMLTextAreaElement) => [one.selectionStart, one.selectionEnd]);

test('a pasted address neither glues words together nor moves the cursor, also when the user types on meanwhile', async ({ garden }) => {
  const { page } = garden;
  const address = 'https://example.com/garden/greenhouse/issues/9';
  await garden.newChat();
  await page.keyboard.type('Fix ');
  await paste(page, address);
  await expect(about(garden)).toHaveCount(1);
  await page.keyboard.type('today please');
  await expect(box(garden)).toHaveValue('Fix today please');
  await expect(box(garden)).toBeFocused();
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/pasted link light.png` });

  // In the middle of a sentence.
  await about(garden).getByRole('button', { name: /^Leave out/ }).click();
  await box(garden).fill('Fix today please');
  await box(garden).evaluate((one: HTMLTextAreaElement) => one.setSelectionRange(4, 4));
  await paste(page, address);
  await expect(about(garden)).toHaveCount(1);
  await expect(box(garden)).toHaveValue('Fix today please');
  expect(await cursor(garden)).toEqual([4, 4]);
  await page.keyboard.press('Meta+z');
  await expect(box(garden)).toHaveValue(`Fix ${address}today please`);
  expect(await cursor(garden)).toEqual([4 + address.length, 4 + address.length]);

  // Typed before Puffin knows what it is: both in one go, so that the answer can only come after it.
  await box(garden).fill('Fix ');
  await page.evaluate((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    document.execCommand('insertText', false, text);
    document.execCommand('insertText', false, ' today please');
    (document.activeElement as HTMLTextAreaElement).setSelectionRange(4 + text.length + 6, 4 + text.length + 6);
  }, address);
  await expect(about(garden)).toHaveCount(1);
  await expect(box(garden)).toHaveValue('Fix today please');
  expect(await cursor(garden)).toEqual([9, 9]);
});

test('an issue is added to the chat that is open, and a new chat about another one says what it left out', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await garden.say('Hello');
  const git = page.locator('#rail').getByRole('button', { name: 'Git', exact: true });
  await git.click();
  const issues = page.locator('#side').getByRole('region', { name: 'Issues', exact: true });
  await issues.getByRole('button', { name: 'Issues', exact: true }).click();
  await issues.locator('.item').first().hover();
  await issues.getByRole('button', { name: 'Add issue 12 to the chat' }).click();
  await expect(box(garden)).toBeFocused();
  await expect(about(garden)).toContainText('Issue 12');

  await issues.locator('.item').last().click();
  await expect(garden.view.getByRole('button', { name: 'Add to the chat' })).toHaveAttribute('data-tip', 'It goes with your next message in “Hello”');
  await garden.view.getByRole('button', { name: 'Add to the chat' }).click();
  await expect(about(garden).getByRole('listitem')).toHaveCount(2);
  await box(garden).fill('');

  // Words that Puffin wrote keep up with the links.
  await issues.locator('.item').first().click();
  await garden.view.getByRole('button', { name: 'Start a chat about this' }).click();
  await expect(box(garden)).toHaveValue('Solve this issue.');
  await openPicker(garden);
  await pick(garden, 'Show the lowest').check();
  await page.keyboard.press('Enter');
  await expect(box(garden)).toHaveValue('Solve these issues.');
  await garden.view.getByRole('button', { name: 'Leave out issue 12' }).click();
  await expect(box(garden)).toHaveValue('Solve this issue.');
  await issues.locator('.item').first().click();
  await garden.view.getByRole('button', { name: 'Start a chat about this' }).click();
  await expect(about(garden).getByRole('listitem')).toHaveText(/Issue 12/);
  await expect(page.locator('.snack')).toContainText('This chat is about issue 12 now, and not about issue 9.');
  await undo(garden).click();
  await expect(about(garden).getByRole('listitem')).toHaveCount(2);
});

test('a link of an earlier version is still there', async ({ garden }) => {
  const { page } = garden;
  await garden.newChat();
  await box(garden).fill('Solve it');
  await page.waitForTimeout(400); // It is saved a moment later.
  const source = { kind: 'issue', repository: 'garden/greenhouse', number: 12, title: 'The frost warning shows the wrong day', url: 'https://example.com/garden/greenhouse/issues/12' };
  await page.evaluate((source) => {
    const all = JSON.parse(localStorage.getItem('choices') ?? '{}') as Record<string, object>;
    const [id] = Object.keys(JSON.parse(localStorage.getItem('drafts')!) as object);
    const none = { projectId: null, agentId: null, modelId: null, effortId: null, modeId: null, repositories: null, stop: null, studio: null };
    const kept = JSON.stringify({ ...all, [id!]: { ...none, ...all[id!], source } });
    addEventListener('pagehide', () => {
      localStorage.setItem('choices', kept);
      localStorage.removeItem('links');
    });
  }, source);
  await page.reload();
  await expect(about(garden)).toContainText('Issue 12: The frost warning');
  await expect(box(garden)).toHaveValue('Solve it');
  await page.reload();
  await expect(about(garden).getByRole('listitem')).toHaveCount(1);
});

test('all of it can be read, and nothing is cut off: light, dark, wide and narrow', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  const shots = process.env.PUFFIN_SHOTS;
  await garden.newChat();
  await openPicker(garden);
  const all = picker(garden).getByRole('checkbox');
  for (let at = 0; at < 10; at += 1) await all.nth(at).check();
  await expect(picker(garden).getByRole('status')).toHaveText('A message can have 10 links.');
  await expect(all.nth(10)).toBeDisabled();
  const picture = async (name: string) => {
    for (const mode of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: mode as 'light' });
      for (const width of [1200, 560]) {
        await page.setViewportSize({ width, height: 800 });
        await garden.settled();
        expect.soft((await weakText(page)).weak, `${name}, ${mode}, ${width}`).toEqual([]);
        expect.soft(await page.evaluate(() => [...document.querySelectorAll('.composer, .linkpicker, .linkfoot, .sentlinks')].filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.className)), `${name}, ${width}`).toEqual([]);
        if (shots) await page.screenshot({ path: `${shots}/${name}-${mode}-${width}.png` });
      }
    }
    await page.setViewportSize({ width: 1200, height: 800 });
  };
  await picture('links-picker');
  for (let at = 4; at < 10; at += 1) await all.nth(at).uncheck();
  await page.keyboard.press('Enter');
  await expect(about(garden).getByRole('listitem')).toHaveCount(4);
  await box(garden).fill('Look at all of these');
  await picture('links-draft');
  await garden.view.getByRole('button', { name: 'Add files or links' }).click();
  await picture('links-menu');
  await page.keyboard.press('Escape');
  writeFileSync(join(garden.home, 'github-slow'), '');
  await box(garden).press('Enter');
  await expect(garden.view).toContainText('Reading the links first');
  await expect(garden.view.locator('.sentlinks .sourcelink')).toHaveCount(4);
  await garden.finished();
  const sent = garden.view.locator('.sentlinks');
  for (const mode of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: mode as 'light' });
    for (const width of [1200, 560]) {
      await page.setViewportSize({ width, height: 800 });
      await sent.scrollIntoViewIfNeeded();
      await garden.settled();
      expect.soft(await sent.evaluate((one) => one.scrollWidth <= one.clientWidth + 1), `${mode}, ${width}`).toBe(true);
      expect.soft((await weakText(page)).weak, `sent, ${mode}, ${width}`).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/links-sent-${mode}-${width}.png` });
    }
  }
});
