import { expect, test, type Puffin } from './driver.ts';

// The process of the page can be lost. It should not happen, and when it does nothing is lost with it.

test('ten chats, and something that reads every style and the accessibility tree, such as a screen reader', async ({ garden }) => {
  const { page } = garden;
  let isLost = false;
  page.on('crash', () => (isLost = true));
  await garden.app.evaluate(({ app }) => app.setAccessibilitySupportEnabled(true));
  for (let number = 0; number < 11; number++) {
    await garden.newChat();
    await garden.send(`topic ${number} of the work`);
    await expect(garden.view.locator('.bubble')).toHaveCount(1);
  }
  await garden.paneKey('|');
  await page
    .evaluate(() => {
      for (let time = 0; time < 20; time++) for (const one of document.querySelectorAll('*')) void getComputedStyle(one).visibility;
    })
    .catch(() => {});
  expect(isLost).toBe(false);
  await expect(page.getByRole('button', { name: /^New/ }).first()).toBeVisible();
  for (let time = 0; time < 6; time++) {
    await garden.paneKey(']');
    expect(await page.locator('body').ariaSnapshot()).toContain('tablist');
  }
  expect(isLost).toBe(false);
});

/** Playwright cannot follow a page that was lost, so these ask the window itself. */
const ask = (garden: Puffin, code: string) => garden.app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(js) as Promise<unknown>, code);
const lose = (garden: Puffin) => garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.forcefullyCrashRenderer());
const shown = (garden: Puffin) => ask(garden, `[document.querySelectorAll('.pane').length, document.querySelector('.content[data-focus] textarea')?.value ?? null]`).catch(() => null);

test('a lost page comes back with its panes and drafts, but not for ever', async ({ garden }) => {
  await garden.say('Hello');
  await garden.paneKey('|');
  await garden.box.fill('half a thought');
  await garden.page.waitForTimeout(500); // Drafts are saved a moment after typing.
  await garden.app.evaluate(({ dialog }) => {
    const all = globalThis as unknown as { told: string[] };
    all.told = [];
    dialog.showMessageBox = ((_: unknown, { message }: { message: string }) => {
      all.told.push(message);
      return Promise.resolve({ response: 1, checkboxChecked: false });
    }) as never;
  });
  const told = () => garden.app.evaluate(() => (globalThis as unknown as { told: string[] }).told);

  for (let time = 0; time < 3; time++) {
    await lose(garden);
    await expect.poll(() => shown(garden), { timeout: 15_000 }).toEqual([2, 'half a thought']);
  }
  expect(await told()).toEqual([]);
  await lose(garden);
  await expect.poll(told).toEqual(['The window of Puffin keeps failing.']);
  // The answer here was to try once more.
  await expect.poll(() => shown(garden), { timeout: 15_000 }).toEqual([2, 'half a thought']);
});
