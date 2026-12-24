import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from './driver.ts';

// The app, its engine and the line between them.

test('quit during a turn, reopen, and the complete answer is there', async ({ garden }) => {
  await garden.send('Give me a long reply');
  await expect(garden.view).toContainText('Paragraph 1.');
  const engine = garden.enginePid;
  await garden.app.close();

  await garden.open();
  expect(garden.enginePid).toBe(engine);
  await expect(garden.view.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(garden.view).toContainText('Paragraph 1.');
  await garden.finished();
  const text = await garden.view.innerText();
  for (let number = 1; number <= 20; number++) expect(text.split(`Paragraph ${number}.`)).toHaveLength(2);
  expect(text).toContain('This is the end of the long reply.');
});

test('when the engine is killed, the app starts another one and the chat can continue', async ({ garden }) => {
  await garden.send('Give me a long reply');
  await expect(garden.view).toContainText('Paragraph 1.');
  await garden.box.fill('typed meanwhile');
  const engine = garden.enginePid;
  process.kill(engine, 'SIGKILL');
  await expect(garden.view).toContainText('Puffin’s engine stopped while the agent was working.');
  await expect.poll(() => garden.enginePid).not.toBe(engine);
  await expect(garden.view).toContainText('Paragraph 1.');
  await expect(garden.box).toHaveValue('typed meanwhile');
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await expect(garden.view).toContainText('Everything is finished now.');
});

test('a lost connection is said calmly, and what you do meanwhile is not lost', async ({ garden }) => {
  await garden.say('Hello');
  const { page } = garden;
  const socket = join(garden.home, 'engine.sock');
  process.kill(garden.enginePid, 'SIGKILL');
  rmSync(socket, { force: true });
  mkdirSync(socket); // Nothing can listen here now, so no new engine can start.
  const notice = page.locator('.connection');
  await expect(notice).toContainText(/Puffin keeps trying|Puffin restores it/, { timeout: 10_000 });
  await garden.send('Are you there?');
  await expect(garden.view.getByRole('alert')).toBeVisible();
  await expect(garden.box).toHaveValue('Are you there?');
  await expect(garden.view).toContainText('Hello');

  rmSync(socket, { recursive: true, force: true });
  await expect(notice).toHaveCount(0, { timeout: 20_000 });
  await garden.box.press('Enter');
  await expect(garden.view.locator('.bubble').last()).toHaveText('Are you there?');
  garden.errors.length = 0;
});

test('an agent without a sign-in says what to do, and works as soon as you did it', async ({ garden }) => {
  await garden.app.close();
  process.kill(garden.enginePid, 'SIGTERM');
  writeFileSync(join(garden.home, 'signed-out'), '');
  await garden.open();
  const notice = garden.view.getByRole('alert');
  await expect(notice).toHaveText(/Nobody is signed in to the fake agent\. Sign in in a terminal\./);
  rmSync(join(garden.home, 'signed-out'));
  await expect(notice).toHaveCount(0, { timeout: 8000 });
  await garden.say('Hello');
});

test('when the folder of a chat is gone, it says so and can go on once it is back', async ({ garden }) => {
  await garden.say('Hello');
  const folder = join(garden.home, 'garden-planner');
  renameSync(folder, `${folder}-away`);
  await garden.send('Again');
  await expect(garden.view.getByRole('alert')).toContainText('garden-planner is gone. Put it back, then choose Continue.');
  renameSync(`${folder}-away`, folder);
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await expect(garden.view).toContainText('Everything is finished now.');
});

test('the window is sandboxed, never shown, and never leaves its page', async ({ garden }) => {
  const { app, page } = garden;
  const reach = await page.evaluate(() => {
    const all = globalThis as unknown as Record<string, unknown>;
    return { node: typeof all.require + typeof all.process, bridge: Object.keys(all.puffin as object).sort() };
  });
  expect(reach).toEqual({ node: 'undefinedundefined', bridge: ['chooseFolder', 'listen', 'openLink', 'request'] });
  const window = await app.evaluate(({ app, BrowserWindow }) => ({
    visible: BrowserWindow.getAllWindows().map((one) => one.isVisible()),
    data: app.getPath('userData'),
  }));
  expect(window).toEqual({ visible: [false], data: garden.home });

  const address = page.url();
  await page.evaluate(`location.href = 'https://example.com/'`);
  await page.evaluate(`window.open('https://example.com/') === null`);
  await page.evaluate('location.reload()');
  await expect(garden.box).toBeVisible();
  expect(page.url()).toBe(address);
  expect(app.windows()).toHaveLength(1);
});

test('the engine stops by itself after the app quits', async ({ garden }) => {
  const engine = garden.enginePid;
  const isAlive = () => {
    try {
      return process.kill(engine, 0);
    } catch {
      return false;
    }
  };
  await garden.app.close();
  expect(isAlive()).toBe(true);
  await expect.poll(isAlive, { timeout: 15_000 }).toBe(false);
});

test('a second engine cannot take over the data of the first', async ({ puffin }) => {
  const folder = join(puffin.home, 'two');
  mkdirSync(folder);
  const electron = createRequire(import.meta.url)('electron') as string;
  // Collecting garbage all the time: the lock was once lost that way.
  const args = ['--gc-interval=200', 'out/main/engine.js', folder, join(folder, 'engine.sock'), 'fake'];
  const start = () => spawn(electron, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore' });
  const first = start();
  await expect.poll(() => existsSync(join(folder, 'engine.pid'))).toBe(true);
  const second = start();
  const [code] = (await once(second, 'exit')) as [number];
  expect(code).toBe(1);
  expect(first.exitCode).toBeNull();
  expect(readFileSync(join(folder, 'engine.pid'), 'utf8')).toBe(String(first.pid));
  first.kill();
});
