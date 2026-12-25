import { expect, test, type Browsing } from './browsing.ts';

// Where a real page lies in the window: exactly in its tab, and never over something of Puffin.

/** The page that is shown, if there is one. The view of the window itself comes first. */
const views = (web: Browsing) =>
  web.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const factor = window.webContents.getZoomFactor();
    return window.contentView.children
      .filter((one) => (one as Electron.WebContentsView).webContents !== window.webContents && one.getVisible())
      .map((one) => Object.values(one.getBounds()).map((value) => Math.round(value / factor)));
  });
const place = (web: Browsing) =>
  web.window.locator('.content[data-focus] .webbody').evaluate((one) => {
    const { x, y, width, height } = one.getBoundingClientRect();
    return [x, y, width, height].map(Math.round);
  });
const isInPlace = (web: Browsing) =>
  expect
    .poll(async () => {
      const [[shown], wanted] = [await views(web), await place(web)];
      return shown ? Math.max(...shown.map((value, at) => Math.abs(value - wanted[at]!))) : 'hidden';
    })
    .toBeLessThanOrEqual(1);
const isAway = (web: Browsing) => expect.poll(() => views(web)).toEqual([]);

async function command(web: Browsing, text: string) {
  await web.window.keyboard.press('Meta+k');
  await web.window.keyboard.type(text);
  await web.window.keyboard.press('Enter');
}

test('a real page lies exactly in its tab, and makes way for everything that floats or moves', async ({ web }) => {
  const { window } = web;
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1440, 900));
  await command(web, 'open a browser');
  await window.getByRole('textbox', { name: 'Address' }).fill(web.near("/run?document.title='Garden';document.body.style.background='green'"));
  await window.keyboard.press('Enter');
  await expect(window.getByRole('tab', { name: 'Garden' })).toBeVisible();
  await isInPlace(web);

  // The palette, with a picture of the page beneath it.
  await window.keyboard.press('Meta+k');
  await isAway(web);
  await expect(window.locator('.webbody .still')).toHaveAttribute('src', /^data:image\/jpeg/);
  await window.keyboard.press('Escape');
  await isInPlace(web);

  // What does not touch it leaves it alone.
  await window.locator('.webbar').getByRole('button', { name: 'Load again' }).hover();
  await expect(window.locator('.tip')).toBeVisible();
  await isInPlace(web);

  for (const text of ['zoom in', 'zoom in', 'actual size', 'sidebar', 'sidebar']) {
    await command(web, text);
    await isInPlace(web);
  }

  for (let turn = 0; turn < 2; turn++) {
    for (const key of ['Control+b', 'z', 'Escape']) await window.keyboard.press(key);
    await isInPlace(web);
  }

  // Behind another tab.
  await command(web, 'appearance');
  await isAway(web);
  await window.getByRole('tab', { name: 'Garden' }).click();
  await isInPlace(web);

  // In a narrow window the sidebar lies over the panes.
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(700, 700));
  const isOpen = () => window.evaluate(() => !document.body.classList.contains('noside'));
  if (await isOpen()) await command(web, 'sidebar');
  await isInPlace(web);
  await command(web, 'sidebar');
  await isAway(web);
  await command(web, 'sidebar');
  await isInPlace(web);

  await window.getByRole('tab', { name: 'Garden' }).press('Delete');
  await isAway(web);
});
