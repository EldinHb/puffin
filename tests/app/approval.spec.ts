import { weakText } from './contrast.ts';
import { expect, test } from './driver.ts';

test('an approval looks the same in every theme, and its text can be read in light and dark', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('This needs approval');
  await expect(view.getByRole('region', { name: 'Approval' })).toBeVisible();
  await garden.palette('light mode');

  /** Everything about how the card and all that is in it looks, except the tokens it inherits and does not use. */
  const looks = () =>
    page.evaluate(() => {
      const card = document.querySelector('.approval')!;
      return [card, ...card.querySelectorAll('*')].map((element) => {
        const style = getComputedStyle(element);
        const own = [...style].filter((name) => !name.startsWith('--')).map((name) => [name, style.getPropertyValue(name)] as const);
        return Object.fromEntries([['element', element.tagName + (element.getAttribute('d') ?? '')], ...own]);
      });
    });
  // The chat may be wider or narrower in another theme, so the card gets one width.
  await page.locator('.approval').evaluate((card) => ((card as HTMLElement).style.width = '600px'));
  await page.waitForTimeout(700);
  const before = await looks();
  for (const name of ['colour rose', 'ledger']) {
    await garden.palette(name);
    await page.waitForTimeout(700);
    const now = await looks();
    const different = now.flatMap((look, index) => Object.keys(look).filter((key) => look[key] !== before[index]![key]).map((key) => `${look.element}: ${key} ${before[index]![key]} → ${look[key]}`));
    expect(different, name).toEqual([]);
  }
  for (const mode of ['dark mode', 'light mode']) {
    await garden.palette(mode);
    await page.waitForTimeout(400);
    expect((await weakText(page)).weak, mode).toEqual([]);
  }
});

test('a long command is complete, says that there is more, and hides no character', async ({ garden }) => {
  const { page, view } = garden;
  await garden.send('A long approval');
  const card = view.getByRole('region', { name: 'Approval' });
  const more = card.getByText('There is more below. Scroll to read all of it.');
  await expect(more).toBeVisible();
  await expect(card.locator('pre')).toContainText('open reportU+202Efdp.sh');
  await expect(card.locator('mark')).toHaveText('U+202E');
  await card.getByRole('group', { name: 'What will happen' }).focus();
  await page.keyboard.press('End');
  await expect(more).toHaveCount(0);
  await expect(card.locator('mark')).toBeInViewport();
});

test('a push names the address, the branch and the commits, and the words of the agent are marked as such', async ({ garden }) => {
  const { view } = garden;
  await garden.send('Now push it');
  const card = view.getByRole('region', { name: 'Approval' });
  await expect(card.getByRole('heading')).toHaveText('Push 2 commits');
  for (const part of ['https://example.com/garden-planner.git', 'Branch: main', '9fa0b1c']) await expect(card.locator('pre')).toContainText(part);
  await card.getByRole('button', { name: 'Don’t allow' }).click();
  await expect(view).toContainText('Then I leave the commits here.');
  await garden.send('Something with an approval');
  await expect(card).toContainText('The agent says: “I need this to compare dates.”');
});
