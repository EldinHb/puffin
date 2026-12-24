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

test('tabs whose names start alike show where they differ, and a name that is cut off has a tip', async ({ garden }) => {
  const { page } = garden;
  for (const text of ['Topic about roses', 'Topic about beans', 'Topic about leeks']) {
    await garden.say(text);
    await garden.newChat();
  }
  await garden.paneKey('|');
  await garden.size(1100, 700);
  const row = page.locator('.pane:not(.focus)');
  // The part that differs has all its room before the rest gets any.
  for (const word of ['roses', 'beans', 'leeks']) {
    const own = row.locator('.name > span:last-child', { hasText: word });
    await expect(own).toHaveText(word);
    expect(await own.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
  }
  const tip = page.locator('.tip');
  const beans = row.getByRole('tab', { name: 'Topic about beans' });
  // Tabs glide to a new size, and then another one can come under a pointer that stands still.
  let last = '';
  await expect.poll(async () => last === (last = JSON.stringify(await beans.boundingBox())), { intervals: [100] }).toBe(true);
  await beans.hover();
  await expect(tip).toHaveText('Topic about beans');
  await page.mouse.move(600, 500);
  await expect(tip).toHaveCount(0);
  // By keyboard too.
  await garden.tab('Topic about roses').click();
  await garden.tab('Topic about roses').press('ArrowRight');
  await expect(garden.tab('Topic about beans')).toBeFocused();
  await expect(tip).toHaveText('Topic about beans');
  // The row scrolls below the pointer: the tip is about what is there now.
  await page.mouse.move(600, 500);
  await garden.tab('Topic about beans').hover();
  await page.getByRole('tablist').filter({ has: garden.tab('Topic about beans') }).evaluate(async (list) => {
    list.dispatchEvent(new Event('scroll'));
    await new Promise((done) => setTimeout(done, 100));
    list.dispatchEvent(new Event('scroll'));
  });
  await expect(tip).toHaveText('Topic about beans');
  // Where all of the name is there, a tip would only repeat it.
  await page.mouse.move(600, 500);
  await garden.tab('New chat').hover();
  await page.waitForTimeout(700);
  await expect(tip).toHaveCount(0);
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

test('a tip comes and stays while a chat streams in another pane', async ({ garden }) => {
  const { page, view } = garden;
  await garden.paneKey('|');
  await garden.send('Give me a long reply');
  await expect.poll(() => view.locator('.scroll').evaluate((one) => one.scrollTop)).toBeGreaterThan(0);
  await page.locator('.pane:not(.focus)').getByRole('button', { name: 'Zoom this pane' }).hover();
  const tip = page.locator('.tip');
  await expect(tip).toBeVisible({ timeout: 2000 });
  await page.waitForTimeout(500);
  await expect(tip).toBeVisible();
  await expect(view.getByRole('button', { name: 'Stop' })).toBeVisible(); // It did stream all that time.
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

test('mode, model and effort can be chosen in a pane of any width, and their names are never cut off', async ({ garden }) => {
  const { page } = garden;
  /** The names that are cut off, or parts that stick out. */
  const cutOff = () =>
    garden.view.locator('.composer').evaluate((box) => {
      const edge = box.getBoundingClientRect();
      const parts = [...box.querySelectorAll<HTMLElement>('.chips > *, .send, .chip > span')].filter((one) => one.offsetWidth > 0);
      return parts
        .filter((one) => one.scrollWidth > one.clientWidth + 1 || one.getBoundingClientRect().right > edge.right || one.getBoundingClientRect().left < edge.left)
        .map((one) => `${one.textContent}, in a pane of ${box.closest('.content')!.clientWidth}`);
    });
  const fits = () => expect.poll(cutOff).toEqual([]);
  const width = () => garden.view.evaluate((one) => one.clientWidth);
  /** The panes follow the window a moment later, and later still on a busy computer. */
  const isLaidOut = () =>
    page.evaluate(() => {
      const right = (one: Element) => one.getBoundingClientRect().right;
      const panes = [...document.querySelectorAll('.pane:not(.away)')].map(right);
      return Math.abs(Math.max(...panes) - right(document.querySelector('#work')!)) < 1;
    });
  /** From a wide pane to the smallest one there can be. */
  const sweep = async (check: () => Promise<void>) => {
    const seen: number[] = [];
    for (const size of [1200, 1000, 900, 850, 760, 720]) {
      await garden.size(size, 600);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(size);
      await expect.poll(isLaidOut).toBe(true);
      await check();
      seen.push(await width());
    }
    return seen;
  };
  const model = garden.view.getByRole('button', { name: /^Model:/ });

  await sweep(async () => {
    await fits();
    await expect(garden.view.getByRole('button', { name: 'Effort: Medium' })).toBeVisible();
  });
  await garden.say('Hello');
  // A name as long as the real ones get, and a cost to match.
  const real = () =>
    garden.view.evaluate((view) => {
      view.querySelector('.composer .model > span')!.firstChild!.nodeValue = 'Sonnet 5.6';
      view.querySelector('.composer .effort')!.lastChild!.nodeValue = 'Extra high';
      view.querySelector('.composer .use')!.firstChild!.nodeValue = 'about $12.34';
    });
  const check = async () => {
    await real();
    await fits();
    await expect(model).toBeVisible();
    await expect(garden.view.getByRole('button', { name: /^Mode:/ })).toBeVisible();
  };
  await sweep(check);
  await garden.size(1440, 900);
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1440);
  await garden.paneKey('|');
  await expect(page.locator('.pane')).toHaveCount(2);
  await garden.tab('Hello').click();
  // Below 850 there is room for one pane only, so the narrowest is not the last.
  const narrow = await sweep(check);
  expect(Math.min(...narrow)).toBeLessThan(300);

  await garden.size(850, 600);
  await expect.poll(width).toBeLessThan(300);
  // The box of a new chat puts them below each other.
  await garden.tab('New chat').click();
  await expect.poll(isLaidOut).toBe(true);
  expect(await width()).toBeLessThan(300);
  await fits();
  await garden.tab('Hello').click();

  // By keyboard, in the narrowest pane and while the agent works.
  await garden.send('long');
  await garden.box.fill('more');
  await expect(garden.view.getByRole('button', { name: 'Stop' })).toBeVisible();
  await fits();
  await model.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitemradio', { name: 'High' }).press('Enter');
  await expect(model).toHaveAccessibleName('Model: Fake Large, High');
  await expect(model).toBeFocused();

  // And at 200%.
  await garden.size(1440, 900);
  for (let step = 0; step < 8; step++) await page.keyboard.press('Meta+=');
  await expect(model).toBeVisible();
  await fits();
  await model.click();
  await page.getByRole('menuitemradio', { name: 'Low' }).click();
  await expect(model).toHaveAccessibleName('Model: Fake Large, Low');
});
