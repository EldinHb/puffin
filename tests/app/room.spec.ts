import { expect, test, type Puffin } from './driver.ts';

// Little room: a small window, a large zoom, many tabs, and things that float.

const shown = (garden: Puffin) =>
  garden.page.locator('.pane:not([inert])').evaluateAll((all) =>
    all.map((one) => {
      const { width, height, left, top } = one.getBoundingClientRect();
      return { width, height, left, top };
    }),
  );

async function manyPanes(garden: Puffin) {
  await garden.box.fill('first');
  await garden.paneKey('|');
  await garden.box.fill('second');
  await garden.paneKey('|');
  await garden.box.fill('third');
  await garden.paneKey('-');
  await garden.box.fill('fourth');
  await expect.poll(() => garden.page.locator('.pane').count()).toBe(4);
  await garden.page.waitForTimeout(700);
}

test('a small window shows fewer panes of a useful size, and all of them again when there is room', async ({ garden }) => {
  await manyPanes(garden);
  const { page } = garden;
  const before = await shown(garden);
  await page.evaluate(() => document.querySelectorAll('.content').forEach((one, index) => ((one as HTMLElement & { mine?: number }).mine = index)));
  await garden.size(720, 480);
  await expect.poll(async () => (await shown(garden)).length).toBeLessThan(4);
  for (const { width, height } of await shown(garden)) {
    expect(width).toBeGreaterThanOrEqual(259);
    expect(height).toBeGreaterThanOrEqual(199);
  }
  await expect(garden.box).toHaveValue('fourth');

  // What is out of view can still be reached.
  await garden.page.locator('.pane.focus').getByRole('button', { name: 'All tabs' }).click();
  await expect(page.getByRole('menu')).toContainText('No room now');
  await page.keyboard.press('Escape');

  await garden.size(1440, 900);
  await expect.poll(() => shown(garden)).toEqual(before);
  const marks = await page.evaluate(() => [...document.querySelectorAll('.content')].map((one) => (one as HTMLElement & { mine?: number }).mine));
  expect(marks).toEqual([0, 1, 2, 3]);
  expect(await page.locator('.content textarea').evaluateAll((all) => all.map((one) => (one as HTMLTextAreaElement).value))).toEqual(['first', 'second', 'third', 'fourth']);
});

test('zoom from the menu, the keys and the palette, and it is still there after a restart', async ({ garden }) => {
  const { page, app } = garden;
  const zoom = () => garden.app.evaluate(({ BrowserWindow }) => Math.round(BrowserWindow.getAllWindows()[0]!.webContents.getZoomFactor() * 100));
  const items = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find(({ label }) => label === 'View')?.submenu?.items.map(({ label }) => label));
  expect(items?.slice(0, 3)).toEqual(['Zoom In', 'Zoom Out', 'Actual Size']);
  await app.evaluate(({ Menu }) => {
    (Menu.getApplicationMenu()!.getMenuItemById('zoom-in')!.click as () => void)();
  });
  await expect.poll(zoom).toBe(110);
  await page.keyboard.press('Meta+=');
  await expect.poll(zoom).toBe(125);
  await page.keyboard.press('Meta+-');
  await expect.poll(zoom).toBe(110);
  await garden.palette('zoom in');
  await garden.palette('actual size');
  await expect.poll(zoom).toBe(100);
  for (let step = 0; step < 12; step++) await page.keyboard.press('Meta+=');
  await expect.poll(zoom).toBe(200);

  // Everything still fits: nothing is wider than the window, and the box can be used.
  await garden.say('Hello');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const { width } of await shown(garden)) expect(width).toBeGreaterThan(259);
  await page.waitForTimeout(400);
  await garden.app.close();
  await garden.open();
  await expect.poll(zoom).toBe(200);
});

test('many tabs in a narrow pane keep their names, and a list has them all', async ({ garden }) => {
  const { page } = garden;
  for (const text of ['Apples', 'Pears', 'Plums', 'Cherries', 'Grapes']) {
    await garden.say(text);
    await garden.newChat();
  }
  await garden.paneKey('|');
  await garden.size(1100, 700);
  const names = page.locator('.pane:not(.focus) .tab .name');
  for (const width of await names.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width))) expect(width).toBeGreaterThan(30);
  await page.locator('.pane:not(.focus)').getByRole('button', { name: 'All tabs' }).click();
  await page.getByRole('menuitemradio', { name: 'Apples' }).click();
  await expect(garden.view).toContainText('You asked: “Apples”');
  await expect(garden.tab('Apples')).toBeInViewport({ ratio: 0.9 });
});

test('the strip with keys and the message with Undo cover nothing you type in', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await garden.newChat();
  await garden.box.fill('not sent');
  for (const [width, height] of [[1440, 900], [720, 480]] as const) {
    await garden.size(width, height);
    await page.keyboard.press('Control+b');
    const strip = (await page.locator('.keystrip').boundingBox())!;
    const work = (await page.locator('#work').boundingBox())!;
    expect(strip.y + strip.height).toBeLessThanOrEqual(work.y);
    await expect(page.locator('.keystrip')).toContainText('Done');
    await page.keyboard.press('Escape');
  }
  await garden.paneKey('x');
  const snack = page.locator('.snack.on');
  await expect(snack).toContainText('Undo');
  await page.waitForTimeout(600);
  const work = (await page.locator('#work').boundingBox())!;
  const place = (await snack.boundingBox())!;
  expect(place.y).toBeGreaterThanOrEqual(0);
  expect(place.y + place.height).toBeLessThanOrEqual(work.y);
});

test('splitting past the limit says why', async ({ garden }) => {
  await garden.size(720, 480);
  await garden.paneKey('|', '|');
  await expect(garden.page.locator('.snack.on')).toContainText('too small to split');
  await expect(garden.page.locator('.pane')).toHaveCount(2);
});

test('after scrolling up while text streams, a button goes to the newest', async ({ garden }) => {
  const { page } = garden;
  await garden.send('Give me a long reply');
  await expect(garden.view).toContainText('Paragraph 8.');
  const button = garden.view.getByRole('button', { name: 'To the newest' });
  await expect(button).toHaveCount(0);
  await garden.view.locator('.scroll').hover();
  await page.mouse.wheel(0, -400);
  await button.click();
  await expect(button).toHaveCount(0);
  await garden.finished();
  await expect(garden.view.getByText('This is the end of the long reply.')).toBeInViewport();
});
