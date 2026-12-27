import type { Program } from '../../src/protocol/index.ts';
import { weakText } from './contrast.ts';
import { expect, test, type Puffin } from './driver.ts';
import { hook, tell } from './engine-words.ts';

// What agents left running, above the message box and in the list of chats. What the engine says is played here.

const shots = process.env.PUFFIN_SHOTS;
const box = (garden: Puffin) => garden.page.getByRole('region', { name: 'Running programs' });

test('what an agent left running is above the message box, with its page and Stop, and a sign in the list', async ({ garden }) => {
  const { app, page, view } = garden;
  await garden.say('Give me a long reply');
  await hook(garden);
  const row = page.locator('[data-chat]').first();
  await expect(row).toBeVisible();
  const chatId = (await row.getAttribute('data-chat'))!;
  const started = new Date().setHours(9, 5, 0, 0);
  const web: Program = { id: 'web', chatId, command: 'npm run dev', startedAt: started, ports: [5173] };
  const api: Program = { id: 'api', chatId, command: 'node server/index.js --watch --port 8080 --inspect 9229', startedAt: started + 60_000, ports: [8080, 9229] };
  const watch: Program = { id: 'watch', chatId, command: 'tsc --watch', startedAt: started + 120_000, ports: [] };
  const run = (...programs: Program[]) => tell(garden, { type: 'programs', chatId, programs });
  const picture = async (name: string) => {
    for (const mode of ['light', 'dark']) {
      await garden.palette(`${mode} mode`);
      await garden.settled();
      expect.soft((await weakText(page)).weak, `${name}, ${mode}`).toEqual([]);
      if (shots) await page.screenshot({ path: `${shots}/${name}-${mode}.png` });
    }
  };

  await expect(box(garden)).toHaveCount(0);
  const message = view.locator('[data-first]');
  await message.fill('Half a message');
  await run(web);
  await expect(box(garden)).toContainText('npm run dev');
  await expect(box(garden)).toContainText('since 09:05');
  await expect(row).toHaveAccessibleDescription('A program is running');
  await expect(message).toBeFocused();
  await expect(message).toHaveValue('Half a message');
  await expect(box(garden)).toBeInViewport(); // The chat above it is long.
  await picture('programs-one');

  await run(web, api, watch);
  await expect(row).toHaveAccessibleDescription('3 programs are running');
  const fold = box(garden).getByRole('button', { name: '3 programs are running' });
  await expect(box(garden).getByRole('link')).toHaveText(['localhost:5173', 'localhost:8080', 'localhost:9229']);
  await expect(box(garden).getByRole('listitem')).toHaveCount(0);
  await picture('programs-folded');
  await fold.press('Enter');
  const items = box(garden).getByRole('listitem');
  await expect(items).toHaveCount(3);
  await expect(items.nth(1).getByRole('link')).toHaveText(['localhost:8080', 'localhost:9229']);
  await expect(items.nth(2).getByRole('link')).toHaveCount(0);
  await picture('programs-open');
  const wholeLinks = () => box(garden).evaluate((one) => [...one.querySelectorAll('a')].every((link) => link.getBoundingClientRect().right <= link.closest('.ports')!.getBoundingClientRect().right + 1 && link.closest('.ports')!.getBoundingClientRect().right <= one.getBoundingClientRect().right));
  expect(await wholeLinks(), 'no port is cut off').toBe(true);
  for (const [width, name] of [[1100, 'programs-1100'], [720, 'programs-720']] as const) {
    await garden.size(width, 700);
    await garden.settled();
    if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
    expect(await box(garden).evaluate((one) => one.scrollWidth <= one.clientWidth), `${width}`).toBe(true);
    expect(await wholeLinks(), `${width}`).toBe(true);
    for (const stop of await items.getByRole('button').all()) await expect(stop).toBeInViewport({ ratio: 0.99 });
  }
  await garden.size(1440, 900);

  // One that ends by itself keeps its place while the pointer is there, so that Stop never hits the next one.
  const stopWatch = items.nth(2).getByRole('button');
  await stopWatch.hover();
  const before = (await stopWatch.boundingBox())!.y;
  await run(api, watch);
  await expect(items.first()).toContainText('Ended');
  expect((await stopWatch.boundingBox())!.y).toBe(before);
  await page.mouse.move(800, 5);
  await expect(items).toHaveCount(2);

  // Its page opens beside the chat.
  await items.first().getByRole('link', { name: 'localhost:8080' }).click();
  await expect(page.locator('.pane')).toHaveCount(2);
  await expect(page.getByRole('tab', { name: /localhost:8080/ })).toHaveAttribute('aria-selected', 'true');

  // Stop asks the engine for this one, and Stop all for the chat.
  await app.evaluate(({ ipcMain }) => {
    const asked = ((globalThis as unknown as { asked: unknown[] }).asked = []) as unknown[];
    ipcMain.on('engine:send', (_, __, message: { method?: string; params?: unknown }) => message.method?.startsWith('stopProgram') && asked.push([message.method, message.params]));
  });
  const asked = () => app.evaluate(() => (globalThis as unknown as { asked: unknown[] }).asked);
  await items.first().getByRole('button', { name: /^Stop node/ }).press('Enter');
  await expect.poll(asked).toEqual([['stopProgram', { chatId, programId: 'api' }]]);
  await box(garden).getByRole('button', { name: 'Stop all' }).press('Enter');
  await expect.poll(async () => (await asked()).at(-1)).toEqual(['stopPrograms', { chatId }]);
  await run();
  await message.focus();
  await expect(box(garden)).toHaveCount(0);
  await expect(row).not.toHaveAccessibleDescription(/running/);
  await expect(message).toHaveValue('Half a message');
});

test('a real server that the agent leaves running shows its page beside the chat, stops with Stop, and the chat says when quitting ended it', async ({ garden }) => {
  await garden.say('leave running');
  const link = box(garden).getByRole('link');
  await expect(link).toHaveText([/^localhost:\d+$/]);
  const address = (await link.getAttribute('href'))!;
  const answer = async () => (await fetch(address)).text();
  expect(await answer()).toBe('Hello garden');
  await box(garden).getByRole('button', { name: /^Stop / }).click();
  await expect(box(garden)).toHaveCount(0);
  await expect(answer()).rejects.toThrow();
  await expect(garden.view.locator('[data-first]')).toBeFocused();

  await garden.say('leave running');
  const second = (await link.getAttribute('href'))!;
  expect(await (await fetch(second)).text()).toBe('Hello garden');
  // Without a window it goes on, and with the engine it ends.
  const engine = garden.enginePid;
  await garden.app.close();
  await garden.open();
  expect(garden.enginePid).toBe(engine);
  await expect(box(garden).getByRole('link')).toHaveAttribute('href', second);
  await garden.app.close();
  garden.endEngine();
  await expect(async () => expect(fetch(second)).rejects.toThrow()).toPass();
  await garden.open();
  await expect(garden.view).toContainText('Puffin stopped this when it quit.');
  await expect(box(garden)).toHaveCount(0);
  await garden.settled();
  if (shots) await garden.page.screenshot({ path: `${shots}/programs-after-quit.png` });
});

test('removing a chat says what it stops, and each button beside the message says what it does', async ({ garden }) => {
  const { page } = garden;
  await garden.say('Hello');
  await hook(garden);
  const row = page.locator('[data-chat]').first();
  const chatId = (await row.getAttribute('data-chat'))!;
  const program = (id: string): Program => ({ id, chatId, command: 'npm run dev', startedAt: Date.now(), ports: [] });
  const remove = async (programs: Program[], says: string) => {
    await tell(garden, { type: 'programs', chatId, programs });
    await expect(row).toHaveAccessibleDescription(programs.length === 1 ? 'A program is running' : `${programs.length} programs are running`);
    await garden.palette('remove this chat');
    await expect(page.locator('.snack')).toContainText(`“Hello” is removed. ${says} Your files stay as they are.`);
    await page.locator('.snack').getByRole('button', { name: 'Undo' }).click();
    await expect(garden.box).toBeVisible();
  };
  await remove([program('one')], 'Its running program was stopped.');
  await remove([program('one'), program('two')], 'Its running programs were stopped.');

  const silent = () => garden.view.locator('.composer button').evaluateAll((all) => all.filter((one) => !one.textContent.trim() && !(one as HTMLElement).dataset.tip).map((one) => one.getAttribute('aria-label')));
  expect(await silent()).toEqual([]);
  garden.holdAfter('I will look');
  await garden.send('Once more');
  await expect(garden.view.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await garden.box.fill('And this');
  await expect(garden.view.getByRole('button', { name: 'Send' })).toHaveAttribute('data-tip', 'Send');
  expect(await silent()).toEqual([]);
  await tell(garden, { type: 'programs', chatId, programs: [program('one')] });
  await expect(row).toHaveAccessibleDescription(/program is running/);
  await garden.palette('remove this chat');
  await expect(page.locator('.snack')).toContainText('Its agent and running program were stopped.');
  garden.goOn();
});
