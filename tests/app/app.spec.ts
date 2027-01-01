import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { expect, test } from './driver.ts';

// The app, its engine and the line between them.

test('quit during a turn, reopen, and the complete answer is there', async ({ garden }) => {
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  const engine = garden.enginePid;
  await garden.app.close();
  garden.holdAfter('Paragraph 9.'); // It writes on while there is no window.

  await garden.open();
  expect(garden.enginePid).toBe(engine);
  await garden.wrote('Paragraph 9.');
  await expect(garden.view.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  garden.goOn();
  await garden.finished();
  const text = await garden.view.innerText();
  for (let number = 1; number <= 20; number++) expect(text.split(`Paragraph ${number}.`)).toHaveLength(2);
  expect(text).toContain('This is the end of the long reply.');
});

test('what was typed in the first tab of a first launch is there after a restart', async ({ garden }) => {
  await garden.box.fill('Not sent yet');
  await garden.app.close();
  await garden.open();
  await expect(garden.box).toHaveValue('Not sent yet');
});

test('when the engine is killed, the app starts another one and the chat can continue', async ({ garden }) => {
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  await garden.box.fill('typed meanwhile');
  const engine = garden.enginePid;
  process.kill(engine, 'SIGKILL');
  await expect(garden.view).toContainText('Puffin’s engine stopped while the agent was working.');
  await expect.poll(() => garden.enginePid).not.toBe(engine);
  await garden.wrote('Paragraph 1.');
  await expect(garden.box).toHaveValue('typed meanwhile');
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await garden.wrote('Everything is finished now.');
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
  garden.endEngine();
  writeFileSync(join(garden.home, 'signed-out'), '');
  await garden.open();
  await garden.send('Hello');
  const notice = garden.view.getByRole('alert');
  await expect(notice).toHaveText(/Nobody is signed in to the fake agent\. Sign in in a terminal\. Then choose Continue\./, { timeout: 15_000 });
  rmSync(join(garden.home, 'signed-out'));
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await garden.finished();
  await expect(garden.view.locator('.bubble')).toHaveText('Hello');
});

test('an agent that wrongly says that nobody is signed in works all the same', async ({ garden }) => {
  await garden.app.close();
  garden.endEngine();
  writeFileSync(join(garden.home, 'says-signed-out'), '');
  await garden.open();
  await expect(garden.view).toContainText('Fake agent says that nobody is signed in.', { timeout: 20_000 });
  await expect(garden.view.getByRole('alert')).toHaveCount(0);
  await garden.say('Hello');
});

test('when the folder of a chat is gone, it says so and can go on once it is back', async ({ garden }) => {
  await garden.say('Hello');
  const folder = join(garden.home, 'garden-planner');
  renameSync(folder, `${folder}-away`);
  await garden.send('Again');
  await expect(garden.view.getByRole('alert')).toContainText(/The folder of this project is not there: .*garden-planner\. Put it back, then choose Continue\./);
  renameSync(`${folder}-away`, folder);
  await garden.view.getByRole('button', { name: 'Continue' }).click();
  await garden.wrote('You asked: “Again”.');
});

test('the window is sandboxed, never shown, and never leaves its page', async ({ garden }) => {
  const { app, page } = garden;
  const reach = await page.evaluate(() => {
    const all = globalThis as unknown as Record<string, unknown>;
    return { node: typeof all.require + typeof all.process, bridge: Object.keys(all.puffin as object).sort() };
  });
  expect(reach).toEqual({
    node: 'undefinedundefined',
    bridge: ['addOther', 'afar', 'bare', 'browse', 'cancelSignIn', 'chooseFiles', 'chooseFolder', 'forgetOther', 'here', 'listen', 'notify', 'onBrowser', 'onMenu', 'onPanel', 'onSystem', 'openLink', 'openOther', 'opensAtLogin', 'others', 'panel', 'pathOf', 'previewFile', 'renameOther', 'request', 'restartEngine', 'setOpensAtLogin', 'setPluginKey', 'showInFinder', 'signIn', 'signInWith', 'startFresh', 'stillsOf', 'zoom'],
  });
  const window = await app.evaluate(({ app, BrowserWindow }) => ({
    visible: BrowserWindow.getAllWindows().map((one) => one.isVisible()),
    data: app.getPath('userData'),
  }));
  expect(window).toEqual({ visible: [false], data: garden.home });

  const address = page.url();
  await page.evaluate('globalThis.stays = true');
  for (const attempt of [
    `location.href = 'https://example.com/'`,
    `location.href = location.href.replace('index.html', 'other.html')`,
    `location.reload()`,
    `window.open('https://example.com/') === null`,
    `document.body.append(Object.assign(document.createElement('iframe'), { src: 'https://example.com/' }))`,
  ]) {
    await page.evaluate(attempt);
  }
  await page.waitForTimeout(300);
  expect(page.url()).toBe(address);
  expect(await page.evaluate('globalThis.stays')).toBe(true);
  expect(app.windows()).toHaveLength(1);
  expect(page.frames().map((frame) => frame.url())).not.toContain('https://example.com/');

  // Another address in the same window, even one that did not load anything, gets no answers.
  await page.evaluate(`location.hash = 'elsewhere'`);
  expect(await page.evaluate('puffin.chooseFolder()')).toBeNull();
  await app.evaluate(({ shell }) => {
    shell.openExternal = () => Promise.reject(new Error('opened'));
  });
  await page.evaluate(`puffin.openLink('https://example.com/')`);
  await page.evaluate(`history.back()`);
  await expect.poll(() => page.url()).toBe(address);
  expect(await page.evaluate('puffin.chooseFolder()')).toBe(join(garden.home, 'garden-planner'));

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await expect(garden.box).toBeVisible();
  await garden.say('Hello');
  garden.errors.length = 0; // The page says that the frame was refused.
});

test('the engine lets the agent finish after the app quits, and then stops by itself', async ({ garden }) => {
  const engine = garden.enginePid;
  garden.holdAfter('Paragraph 1.');
  await garden.send('Give me a long reply');
  await garden.wrote('Paragraph 1.');
  const isAlive = () => {
    try {
      return process.kill(engine, 0);
    } catch {
      return false;
    }
  };
  await garden.app.close();
  expect(isAlive()).toBe(true);
  garden.goOn();
  await expect.poll(isAlive, { timeout: 25_000 }).toBe(false);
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

test('messages that make no sense do not crash the app or the engine', async ({ garden }) => {
  const { app, page } = garden;
  const engine = garden.enginePid;
  await page.evaluate(`puffin.request('stopTurn', { chatId: 10n }).catch(() => {})`);
  await page.evaluate(`puffin.request('stopTurn', 'x'.repeat(17 * 1024 * 1024)).then(() => {})`);
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    const { webContents } = BrowserWindow.getAllWindows()[0]!;
    ipcMain.emit('engine:send', { senderFrame: webContents.mainFrame, sender: webContents }, 'no connection', null);
  });
  // The connection may just be coming back. Until then the message stays in the box.
  await garden.box.fill('Hello');
  await expect(async () => {
    await garden.box.press('Enter');
    await expect(garden.view.locator('.bubble')).toHaveText('Hello', { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await garden.finished();
  expect(garden.enginePid).toBe(engine);
});

test('something that is not an engine cannot take its place unnoticed or crash the app', async ({ garden }) => {
  // An old socket that talks nonsense: the app goes on trying, and works when it is gone.
  await garden.app.close();
  garden.endEngine();
  const socket = join(garden.home, 'engine.sock');
  await expect.poll(() => existsSync(socket)).toBe(false);
  const fake = createServer((client) => {
    client.on('error', () => {}).resume();
    client.write('nonsense\n{"type":"welcome"}\n');
  });
  await new Promise<void>((resolve) => fake.listen(socket, resolve));
  await garden.launch();
  await expect(garden.page.getByRole('status')).toContainText('Starting');
  await expect(garden.box).toHaveCount(0);
  await new Promise((resolve) => fake.close(resolve));
  await expect(garden.box).toBeVisible({ timeout: 15_000 });
  await garden.say('Hello');
});
