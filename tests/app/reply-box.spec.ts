import type { Locator } from '@playwright/test';
import { expect, test, type Puffin } from './driver.ts';

// The reply box of a chat: a text that needs it has the full width, with the chips and buttons below it.

const LONG = 'Look at the frost warning again, because the gardeners in Tokyo still get it a day late, and tell me first which of the two places where the date is made is the right one to change.';
const shoot = async ({ page }: Puffin, name: string) => {
  if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/reply ${name}.png` });
};

/** How much of the width of the box is not for the text, and whether the row is below it. */
const measure = (box: Locator) =>
  box.evaluate((area: HTMLTextAreaElement) => {
    const form = area.form!;
    const row = form.lastElementChild!.getBoundingClientRect();
    const text = area.getBoundingClientRect();
    const { paddingLeft, paddingRight } = getComputedStyle(form);
    return { left: Math.round(form.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - text.width), isBelow: row.top >= text.bottom, height: Math.round(text.height) };
  });
const isFull = (box: Locator) => expect.poll(() => measure(box)).toMatchObject({ left: 0, isBelow: true });

for (const width of [720, 1100, 1440, 2000]) {
  test(`a long message has the whole width of the box at ${width} px`, async ({ garden }) => {
    await garden.size(width, 900);
    await garden.say('Hello');
    await garden.box.fill('Short');
    const isNarrow = (await measure(garden.box)).isBelow;
    if (width >= 1100) expect(isNarrow).toBe(false);
    for (const text of [LONG, 'Two\nlines']) {
      await garden.box.fill(text);
      await isFull(garden.box);
    }
    await garden.box.fill(LONG);
    for (const mode of ['dark', 'light']) {
      await garden.palette(`${mode} mode`);
      await garden.settled();
      await shoot(garden, `${width} ${mode}`);
    }
    await garden.box.fill('');
    await expect.poll(async () => (await measure(garden.box)).isBelow).toBe(isNarrow);
  });
}

test('while typing it changes once, before the line is full, and nothing of the box is lost', async ({ garden }) => {
  const { page, box } = garden;
  await garden.say('Hello');
  await box.evaluate((area: HTMLTextAreaElement) => {
    const seen: string[] = [];
    Object.assign(window, { seen, area });
    // As it is drawn: more than one line beside the row must never be there, not for one frame.
    const look = () => {
      const isBelow = area.form!.lastElementChild!.getBoundingClientRect().top >= area.getBoundingClientRect().bottom;
      const now = isBelow ? 'below' : area.clientHeight > 40 ? 'cut' : 'beside';
      if (seen.at(-1) !== now) seen.push(now);
      requestAnimationFrame(look);
    };
    look();
  });
  await box.pressSequentially(LONG, { delay: 5 });
  await isFull(box);
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(await seen()).toEqual(['beside', 'below']);
  expect(await box.evaluate((area: HTMLTextAreaElement) => [area === (window as unknown as { area: HTMLElement }).area, document.activeElement === area, area.selectionStart])).toEqual([true, true, LONG.length]);

  // In the middle of the text the caret stays, and at the edge one letter more or less moves nothing.
  await box.press('Home');
  await box.press('ArrowRight');
  await box.pressSequentially('xy');
  expect(await box.evaluate((area: HTMLTextAreaElement) => area.selectionStart === area.value.indexOf('xy') + 2)).toBe(true);
  await box.press('Meta+z');
  await expect(box).not.toHaveValue(/xy/);
  await box.press('Meta+Shift+z');
  await expect(box).toHaveValue(/xy/);

  await box.fill('');
  await expect.poll(async () => (await measure(box)).isBelow).toBe(false);
  await page.evaluate(() => ((window as unknown as { seen: string[] }).seen.length = 0));
  let count = 0;
  while (!(await measure(box)).isBelow) {
    await box.pressSequentially('a');
    if (++count > 200) break;
  }
  expect(count).toBeGreaterThan(10);
  for (let times = 0; times < 4; times++) {
    await box.press('Backspace');
    await box.pressSequentially('a');
  }
  await page.waitForTimeout(100);
  expect(await seen()).toEqual(['beside', 'below']);
  // Far enough back it stands beside the row again.
  for (let left = 0; left < 12; left++) await box.press('Backspace');
  expect(await measure(box)).toMatchObject({ isBelow: false });
});

test('a paste, a draft after a restart, another size and a narrow pane', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await garden.box.evaluate((area: HTMLTextAreaElement, text) => {
    area.focus();
    document.execCommand('insertText', false, text);
  }, LONG);
  await isFull(garden.box);
  await page.reload();
  await expect(garden.box).toHaveValue(LONG);
  await isFull(garden.box);
  // A text that fits beside the row in a wide window, and not in a smaller one.
  await garden.box.fill('Look again');
  await expect.poll(async () => (await measure(garden.box)).isBelow).toBe(false);
  await garden.size(760, 700);
  await isFull(garden.box);
  await garden.size(1440, 900);
  await expect.poll(async () => (await measure(garden.box)).isBelow).toBe(false);
  await garden.box.fill(LONG);
  await garden.paneKey('|');
  await garden.paneKey('ArrowLeft');
  await expect(garden.box).toHaveValue(LONG);
  await isFull(garden.box);
  await shoot(garden, 'narrow pane');
});
