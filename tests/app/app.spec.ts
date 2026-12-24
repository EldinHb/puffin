import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Drives the real app and the real engine with the fake agent. Every test has its own data folder.

let home: string;
let app: ElectronApplication;
let page: Page;

async function openApp() {
  app = await _electron.launch({ args: ['.'], env: { ...process.env, PUFFIN_HOME: home, PUFFIN_HIDDEN: '1' } });
  page = await app.firstWindow();
  await expect(page.getByTestId('connection')).toHaveText('online');
}

const enginePid = () => Number(readFileSync(join(home, 'engine.pid'), 'utf8'));

async function send(text: string) {
  await page.getByLabel('Message').fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
}

const status = () => page.getByTestId('status');
const chat = () => page.getByRole('region', { name: 'Chat' });

test.beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'puffin-app-'));
  mkdirSync(join(home, 'garden-planner'));
  await openApp();
  // The system's folder dialog cannot be driven, so it is answered here.
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, join(home, 'garden-planner'));
  await page.getByRole('button', { name: 'Open folder' }).click();
  await expect(page.getByRole('navigation')).toContainText('garden-planner');
  await page.getByRole('button', { name: 'Trust' }).click();
  await expect(page.getByRole('button', { name: 'Trust' })).toHaveCount(0);
});

test.afterEach(async () => {
  await app.close();
  try {
    process.kill(enginePid(), 'SIGTERM');
  } catch {
    // It stopped by itself already.
  }
  rmSync(home, { recursive: true, force: true, maxRetries: 10 });
});

test('a message streams a reply, and an approval lets the agent go on', async () => {
  await send('This needs approval');
  await expect(status()).toHaveText('Asks for approval');
  await expect(chat()).toContainText('npm install date-fns');
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(status()).toHaveText('Working');
  await expect(status()).toHaveText('Done');
  await expect(chat()).toContainText('Installed. You can use it now.');
});

test('quit during a turn, reopen, and the complete answer is there', async () => {
  await send('Give me a long reply');
  await expect(chat()).toContainText('Paragraph 1.');
  const engine = enginePid();
  await app.close();

  await openApp();
  expect(enginePid()).toBe(engine);
  await page.getByRole('button', { name: 'Give me a long reply' }).click();
  await expect(status()).toHaveText('Working');
  await expect(chat()).toContainText('Paragraph 1.');
  await expect(status()).toHaveText('Done', { timeout: 20_000 });
  const text = await chat().innerText();
  for (let number = 1; number <= 20; number++) expect(text.split(`Paragraph ${number}.`)).toHaveLength(2);
  expect(text).toContain('This is the end of the long reply.');
});

test('when the engine is killed, the app starts another one and the chat can continue', async () => {
  await send('Give me a long reply');
  await expect(chat()).toContainText('Paragraph 1.');
  const engine = enginePid();
  process.kill(engine, 'SIGKILL');
  await expect(status()).toHaveText('Stopped');
  await expect(page.getByTestId('connection')).toHaveText('online');
  await expect.poll(enginePid).not.toBe(engine);
  await expect(chat()).toContainText('Paragraph 1.');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(chat()).toContainText('Everything is finished now.');
});

test('the window is sandboxed and never shown', async () => {
  const reach = await page.evaluate(() => ({
    node: typeof (globalThis as Record<string, unknown>).require + typeof (globalThis as Record<string, unknown>).process,
    bridge: Object.keys((globalThis as unknown as { puffin: object }).puffin).sort(),
  }));
  expect(reach).toEqual({ node: 'undefinedundefined', bridge: ['chooseFolder', 'listen', 'request'] });
  const window = await app.evaluate(({ app, BrowserWindow }) => ({
    visible: BrowserWindow.getAllWindows().map((one) => one.isVisible()),
    data: app.getPath('userData'),
  }));
  expect(window).toEqual({ visible: [false], data: home });

  const address = page.url();
  await page.evaluate(`location.href = 'https://example.com/'`);
  await page.evaluate(`window.open('https://example.com/') === null`);
  await page.evaluate('location.reload()');
  await expect(page.getByTestId('connection')).toHaveText('online');
  expect(page.url()).toBe(address);
  expect(app.windows()).toHaveLength(1);
  await page.screenshot({ path: test.info().outputPath('page.png') });
});

test('the engine stops by itself after the app quits', async () => {
  const engine = enginePid();
  const isAlive = () => {
    try {
      return process.kill(engine, 0);
    } catch {
      return false;
    }
  };
  await app.close();
  expect(isAlive()).toBe(true);
  await expect.poll(isAlive, { timeout: 15_000 }).toBe(false);
});

test('a second engine cannot take over the data of the first', async () => {
  const folder = join(home, 'two');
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
