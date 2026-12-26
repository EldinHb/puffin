import { existsSync } from 'node:fs';
import { join } from 'node:path';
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

test('a window that crashes twice while it opens goes without added plugins, and Shift does the same', async ({ garden }) => {
  await garden.ask('installPlugin', { proposalId: (await garden.ask('lookAtPlugin', { from: 'https://example.com/moss' })).proposal.id });
  await garden.ask('installPlugin', { proposalId: (await garden.ask('lookAtPlugin', { from: 'https://example.com/garden-notes' })).proposal.id });
  await garden.palette('appearance');
  await garden.page.locator('.theme').filter({ hasText: 'Moss' }).click();
  /** Its corners, which are 10 with the theme, and why the window goes without it. */
  const look = () => ask(garden, `[getComputedStyle(document.documentElement).getPropertyValue('--r-l'), puffin.bare, !!document.querySelector('.pane')]`).catch(() => null);
  await expect.poll(look).toEqual(['10px', null, true]);
  await garden.page.waitForTimeout(500); // It is saved a moment later.

  // The end of a start that went well does not count for the next one.
  const again = async (env: Record<string, string> = {}) => {
    await garden.app.close().catch(() => {});
    Object.assign(process.env, env);
    try {
      await garden.launch();
    } finally {
      for (const name of Object.keys(env)) Reflect.deleteProperty(process.env, name);
    }
  };
  for (let time = 0; time < 3; time++) await again();
  await expect.poll(look, { timeout: 15_000 }).toEqual(['10px', null, true]);

  await lose(garden);
  await expect.poll(look, { timeout: 15_000 }).toEqual(['10px', null, true]);
  await lose(garden);
  await expect.poll(async () => (await look() as unknown[] | null)?.slice(1), { timeout: 15_000 }).toEqual(['crashed', true]);
  expect((await look() as string[])[0]).not.toBe('10px');
  expect(await ask(garden, 'document.body.innerText')).toContain('The window crashed twice');

  // The next one has it again, because this one went well.
  await again();
  await expect.poll(look, { timeout: 15_000 }).toEqual(['10px', null, true]);
  expect(existsSync(join(garden.home, 'starting'))).toBe(true);
  const toolsOfAgent = async () => {
    await garden.newChat();
    await garden.say('plugin: ?');
    return garden.view.innerText();
  };
  expect(await toolsOfAgent()).toContain('plugin_garden_notes_find');
  await again({ PUFFIN_TEST_SHIFT: '1' });
  await expect.poll(async () => (await look() as unknown[] | null)?.slice(1), { timeout: 15_000 }).toEqual(['asked', true]);
  expect(await toolsOfAgent()).toContain('There is no tool of a plugin here.');
  await garden.palette('plugins');
  await expect(garden.page.getByRole('button', { name: 'Moss Does not run' })).toBeVisible();
});
