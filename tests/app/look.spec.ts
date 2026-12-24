import type { Page } from '@playwright/test';
import { expect, test } from './driver.ts';

/** All text on the page with less contrast than 4.5 to what is really behind it. */
const weakText = (page: Page) =>
  page.evaluate(() => {
    const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    type Rgba = [number, number, number, number];
    const read = (colour: string): Rgba => {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = colour;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const over = (top: Rgba, below: Rgba): Rgba => [0, 1, 2].map((at) => top[at]! * top[3] + below[at]! * (1 - top[3])).concat(1) as Rgba;
    const light = (colour: Rgba) => {
      const [r, g, b] = [0, 1, 2].map((at) => {
        const part = colour[at]! / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const weak: string[] = [];
    let count = 0;
    let lowest = 99;
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const text = node.textContent!.trim();
      const element = node.parentElement!;
      if (!text || element.closest('.sr, script, style') || !element.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getClientRects()[0];
      if (!box?.width) continue;
      // Panes and what is in them are not inside each other, so this looks at the screen and not at parents.
      const stack = document.elementsFromPoint(box.left + Math.min(box.width / 2, 40), box.top + box.height / 2);
      const at = stack.indexOf(element);
      if (at === -1) continue; // Scrolled away, or below something else.
      let ground: Rgba = [255, 255, 255, 1];
      for (const one of stack.slice(at).reverse()) ground = over(read(getComputedStyle(one).backgroundColor), ground);
      const ink = read(getComputedStyle(element).color);
      for (let one: Element | null = element; one; one = one.parentElement) ink[3] *= Number(getComputedStyle(one).opacity);
      const [high, low] = [light(over(ink, ground)), light(ground)].sort((a, b) => b - a) as [number, number];
      const contrast = (high + 0.05) / (low + 0.05);
      count++;
      lowest = Math.min(lowest, contrast);
      if (contrast < 4.5) weak.push(`${contrast.toFixed(2)} “${text.slice(0, 40)}” in ${element.tagName.toLowerCase()}.${element.className}`);
    }
    return { count, lowest: Number(lowest.toFixed(2)), weak: [...new Set(weak)] };
  });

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
