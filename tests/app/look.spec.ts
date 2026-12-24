import { weakText } from './contrast.ts';
import { expect, test } from './driver.ts';

test('all text can be read: light, dark and Ledger', async ({ garden }) => {
  test.setTimeout(60_000);
  const { page } = garden;
  await garden.say('Fix the warning');
  await garden.view.getByRole('button', { name: /^Worked for/ }).click();
  await garden.newChat();
  await garden.say('Give me a long reply');
  await garden.view.locator('.scroll').evaluate((element) => (element.scrollTop = 0));
  await garden.paneKey('|');
  await garden.newChat();
  await garden.send('Now a question');
  await expect(garden.view.getByRole('region', { name: 'Question' })).toBeVisible();
  await garden.paneKey('-');
  await garden.newChat();
  await garden.palette('Appearance');
  await garden.paneKey('Shift+ArrowUp', 'z', 'z');

  let lowest = 99;
  let count = 0;
  const look = async (where: string) => {
    const found = await weakText(page);
    expect.soft(found.weak, where).toEqual([]);
    expect(found.count, where).toBeGreaterThan(20);
    lowest = Math.min(lowest, found.lowest);
    count += found.count;
  };
  for (const theme of ['Puffin', 'Ledger']) {
    await page.locator('.theme').filter({ hasText: theme }).click();
    for (const mode of ['Light', 'Dark']) {
      await page.getByRole('group', { name: 'Mode' }).getByRole('button', { name: mode }).click();
      for (const colour of ['Beak', 'Sea']) {
        await page.getByRole('button', { name: colour, exact: true }).click();
        await page.waitForTimeout(300); // Colours glide.
        await look(`${theme}, ${mode}, ${colour}`);
      }
      await page.keyboard.press('Meta+k');
      await page.waitForTimeout(300);
      await look(`${theme}, ${mode}, palette`);
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog')).toHaveCount(0);
    }
  }
  console.log(`contrast: ${count} pieces of text, lowest ${lowest}`);
});

test('a theme changes shape and type too, a colour can come from a picture, and system follows the system', async ({ garden }) => {
  const { page } = garden;
  await garden.palette('Appearance');
  const token = (name: string) => page.evaluate((one) => document.documentElement.style.getPropertyValue(one), name);
  const round = [await token('--r-pane'), await token('--font-display')];
  await page.locator('.theme').filter({ hasText: 'Ledger' }).click();
  expect(await token('--r-pane')).not.toBe(round[0]);
  expect(await token('--font-display')).not.toBe(round[1]);

  const before = await token('--primary');
  const red = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(40, 40);
    const pen = canvas.getContext('2d')!;
    pen.fillStyle = '#d02020';
    pen.fillRect(0, 0, 40, 40);
    return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())];
  });
  const file = page.locator('input[type=file]');
  await file.setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: Buffer.from(red) });
  await expect.poll(() => token('--primary')).not.toBe(before);
  const fromPicture = await token('--primary');
  await file.setInputFiles({ name: 'not.png', mimeType: 'image/png', buffer: Buffer.from('nothing') });
  await expect(page.getByText('That file is not a picture this app can read.')).toBeVisible();
  expect(await token('--primary')).toBe(fromPicture);
  await page.getByRole('slider', { name: 'Any colour' }).fill('200');
  expect(await token('--primary')).not.toBe(fromPicture);

  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme);
  }
});

test('with reduced motion nothing slides, springs or turns', async ({ garden }) => {
  const { page } = garden;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await garden.say('Hello');
  const moving = () => page.evaluate(() => document.getAnimations().filter((one) => one.playState === 'running' && Number(one.effect?.getTiming().duration) > 1).length);
  await garden.send('Give me a long reply');
  await expect(garden.view.locator('.busy')).toBeVisible();
  await garden.palette('Appearance');
  await page.keyboard.press('Control+b');
  for (const key of ['|', 'ArrowLeft', 's']) {
    await page.keyboard.press(key);
    expect(await moving(), key).toBe(0);
  }
});
