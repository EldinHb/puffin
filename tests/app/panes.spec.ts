import type { Locator, Page } from '@playwright/test';
import { expect, test, type Puffin } from './driver.ts';

/** Where the panes are, from left to right and top to bottom, once they stopped moving. */
async function panes(page: Page) {
  await expect(page.locator('#work > .spring')).toHaveCount(0);
  return page.locator('.pane').evaluateAll((all) =>
    all
      .map((pane) => {
        const { left, top, width, height } = pane.getBoundingClientRect();
        const tabs = [...pane.querySelectorAll('.tab .name')].map((tab) => tab.textContent);
        return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height), tabs, isFocused: pane.classList.contains('focus') };
      })
      .sort((a, b) => a.left - b.left || a.top - b.top),
  );
}

const center = async (element: Locator) => {
  const { x, y, width, height } = (await element.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
};

async function openSettings(puffin: Puffin) {
  for (const page of ['Appearance', 'Keyboard']) {
    await puffin.palette(page);
    await expect(puffin.view.getByRole('heading', { name: page })).toBeVisible();
  }
}

test('all pane keys', async ({ garden }) => {
  const { page } = garden;
  await garden.box.fill('keep this chat');
  await openSettings(garden);
  expect((await panes(page))[0]!.tabs).toEqual(['New chat', 'Appearance', 'Keyboard']);

  await garden.paneKey('[');
  await expect(garden.tab('Appearance')).toHaveAttribute('aria-selected', 'true');
  await garden.paneKey(']');
  await expect(garden.tab('Keyboard')).toHaveAttribute('aria-selected', 'true');
  await garden.paneKey('|');
  await garden.paneKey('ArrowLeft', '-');
  let now = await panes(page);
  expect(now.map(({ tabs }) => tabs[0])).toEqual(['New chat', 'Appearance', 'Keyboard']);
  expect(now[1]!.isFocused).toBe(true);
  expect(now[0]!.width).toBe(now[2]!.width);
  const { width, height } = now[1]!;

  await garden.paneKey('Alt+ArrowRight', 'Alt+ArrowUp');
  now = await panes(page);
  expect(now[1]!.width).toBeGreaterThan(width + 20);
  expect(now[1]!.height).toBeGreaterThan(height + 10);
  await garden.paneKey('=');
  now = await panes(page);
  expect(now[1]).toMatchObject({ width, height });

  await garden.paneKey('z');
  const work = (await page.locator('#work').boundingBox())!;
  await expect.poll(async () => (await page.locator('.pane.zoomed').boundingBox())!.width).toBe(work.width);
  await garden.paneKey('z', 'Shift+ArrowRight');
  now = await panes(page);
  expect(now.map(({ tabs }) => tabs)).toEqual([['New chat'], ['Keyboard', 'Appearance']]);
  await garden.paneKey('x');
  await expect(garden.tab('Appearance')).toHaveCount(0);
  await garden.paneKey('s');
  await expect(page.locator('#side')).not.toHaveAttribute('inert');
  await page.keyboard.press('Control+b');
  await expect(page.locator('.keystrip')).toContainText('Push tab');
  await page.keyboard.press('Escape');
  await expect(page.locator('.keystrip')).toHaveCount(0);
});

test('drag a tab: a preview shows where it lands, Escape stops, and dividers resize', async ({ garden }) => {
  const { page } = garden;
  await garden.box.fill('keep this chat');
  await openSettings(garden);
  const work = (await page.locator('#work').boundingBox())!;
  const at = (x: number, y: number) => [work.x + work.width * x, work.y + work.height * y] as const;
  const pick = async (name: string) => {
    await garden.settled();
    const { x, y } = await center(garden.tab(name));
    await page.mouse.move(x, y);
    await page.mouse.down();
  };
  const zone = page.locator('.zone');
  const settled = async () => {
    await garden.settled();
    const { x, y, width, height } = (await zone.boundingBox())!;
    return { x: (x - work.x) / work.width, y: (y - work.y) / work.height, w: width / work.width, h: height / work.height };
  };

  await pick('Keyboard');
  await page.mouse.move(...at(0.9, 0.5), { steps: 4 });
  await expect(zone).toHaveText('Split here');
  let preview = await settled();
  expect(preview.x).toBeCloseTo(0.5, 1);
  expect(preview.w).toBeCloseTo(0.5, 1);
  await page.keyboard.press('Escape');
  await expect(zone).toHaveCount(0);
  await page.mouse.up();
  expect(await panes(page)).toHaveLength(1);

  await pick('Keyboard');
  await page.mouse.move(...at(0.9, 0.5), { steps: 4 });
  await page.mouse.up();
  expect((await panes(page)).map(({ tabs }) => tabs)).toEqual([['New chat', 'Appearance'], ['Keyboard']]);

  // The rim of the whole area makes a row below both.
  await pick('Appearance');
  await page.mouse.move(...at(0.3, 0.995), { steps: 4 });
  preview = await settled();
  expect(preview.w).toBeCloseTo(1, 1);
  await page.mouse.up();
  let now = await panes(page);
  expect(now.map(({ tabs }) => tabs[0])).toEqual(['New chat', 'Appearance', 'Keyboard']);
  expect(now[1]!.width).toBe(Math.round(work.width));

  // Back into the row of another pane, before its first tab.
  await pick('Appearance');
  const target = (await garden.tab('Keyboard').boundingBox())!;
  await page.mouse.move(target.x + 4, target.y + 10, { steps: 4 });
  await expect(zone).toHaveClass(/thin/);
  await page.mouse.up();
  now = await panes(page);
  expect(now.map(({ tabs }) => tabs)).toEqual([['New chat'], ['Appearance', 'Keyboard']]);

  const divider = page.getByRole('separator');
  await garden.settled();
  const { x, y } = await center(divider);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 200, y, { steps: 4 });
  await page.mouse.up();
  expect((await panes(page))[0]!.width).toBe(now[0]!.width - 200);
  await divider.focus();
  await page.keyboard.press('ArrowRight');
  expect((await panes(page))[0]!.width).toBe(now[0]!.width - 168);
  await divider.dblclick();
  expect((await panes(page))[0]!.width).toBe(now[0]!.width);
});

test('panes, tabs, sizes, drafts and the look are back after a restart', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await garden.box.fill('half a thought');
  await openSettings(garden);
  await garden.paneKey('|');
  await garden.newChat();
  await garden.box.fill('a chat that has not started');
  await garden.palette('dark mode');
  await garden.paneKey('-', 'Alt+ArrowUp', 's');
  const before = await panes(page);
  expect(before).toHaveLength(3);
  // At once, without waiting: closing the window saves what was not saved yet.
  await garden.app.close();
  await garden.open();
  await expect.poll(() => panes(garden.page)).toEqual(before); // The window gets its size back first.
  await expect(garden.box).toHaveValue('a chat that has not started');
  await expect(garden.page.locator('html')).toHaveCSS('color-scheme', 'dark');
  await garden.tab('Hello').click();
  await expect(garden.box).toHaveValue('half a thought');
  await expect(garden.view).toContainText('You asked: “Hello”');
});

test('the window itself never scrolls, whatever has to come in view', async ({ garden }) => {
  await garden.palette('keyboard');
  expect(await garden.page.evaluate(() => {
    const top = document.documentElement;
    const room = [top.scrollHeight - top.clientHeight, top.scrollWidth - top.clientWidth];
    for (const one of document.querySelectorAll('.sr')) one.scrollIntoView();
    top.scrollTop = document.body.scrollTop = 50;
    return [...room, top.scrollTop, document.body.scrollTop, document.body.getBoundingClientRect().top];
  })).toEqual([0, 0, 0, 0, 0]);
});

test('a small window: panes that do not fit are not offered', async ({ garden }) => {
  await garden.size(900, 600);
  await garden.box.fill('x');
  await garden.paneKey('|');
  expect(await panes(garden.page)).toHaveLength(2);
  await garden.palette('split right');
  await garden.page.keyboard.press('Escape');
  const now = await panes(garden.page);
  for (const { width } of now) expect(width).toBeGreaterThanOrEqual(260);
});
