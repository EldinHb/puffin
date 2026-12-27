import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { weakText } from './contrast.ts';
import { expect, makeHome, Puffin, removeHome, test } from './driver.ts';

// The key of a service on the page of a plugin. The Keychain is a played one, and no request leaves this computer.

const KEY = 'sk-very-own-key-1';
const HOST = 'api.weather.example.com';
const PLUGIN = { id: 'sky', name: 'Sky', description: 'The weather.', version: '1.0', api: 1, needs: '1.1', permissions: [{ right: 'network', hosts: [HOST] }], keys: [{ id: 'main', host: HOST, header: 'Authorization', prefix: 'Bearer ' }] };
let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'puffin-sky-'));
  writeFileSync(join(folder, 'plugin.json'), JSON.stringify(PLUGIN));
});
test.afterEach(() => rmSync(folder, { recursive: true, force: true }));

const part = (garden: Puffin) => garden.view.getByRole('region', { name: `Key for ${HOST}` });
const box = (garden: Puffin) => part(garden).locator('input[type=password]');
const button = (garden: Puffin, name: string) => part(garden).getByRole('button', { name, exact: true });
const row = (garden: Puffin) => garden.page.locator('#side .item').filter({ has: garden.page.getByText('Sky', { exact: true }) });

async function add(garden: Puffin) {
  await garden.palette('add a plugin');
  await garden.view.getByRole('textbox', { name: 'Address of the plugin' }).fill(folder);
  await garden.page.keyboard.press('Enter');
  const asks = garden.page.getByRole('dialog', { name: 'Add “Sky”?' });
  await expect(asks).toBeVisible();
  return asks;
}
const canBeRead = async (garden: Puffin, name: string) => {
  for (const mode of ['light', 'dark'] as const) {
    await garden.page.emulateMedia({ colorScheme: mode });
    await expect.poll(() => garden.page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(mode === 'dark');
    await garden.settled();
    expect.soft((await weakText(garden.page)).weak, `${name} ${mode}`).toEqual([]);
    if (process.env.PUFFIN_SHOTS) await garden.page.screenshot({ path: `${process.env.PUFFIN_SHOTS}/key-${name}-${mode}.png` });
  }
};

test('a key is asked for, saved, kept through a restart, replaced and removed, and nobody sees it again', async ({ garden }) => {
  const { page } = garden;
  const asks = await add(garden);
  await expect(asks.locator('.marked').first()).toContainText('With your key it can do what you can do there');
  await expect(asks).toContainText(`It can ask ${HOST} anything that your key allows, also when that costs money or changes something.`);
  await expect(asks).toContainText('Use your key for this site, and never see it');
  await canBeRead(garden, 'rights');
  await asks.getByRole('button', { name: 'Add' }).click();

  await garden.palette('plugins');
  await expect(row(garden)).toContainText('Needs a key');
  await expect(part(garden)).toContainText('It needs a key of this service. You get one in your account there.');
  await expect(box(garden)).toHaveAttribute('type', 'password');
  await canBeRead(garden, 'none');
  await box(garden).fill('short');
  await page.keyboard.press('Enter');
  await expect(part(garden)).toContainText('A key has 8 characters at least, and no spaces.');
  await box(garden).fill(` ${KEY}\t`);
  await button(garden, 'Save').click();
  await expect(part(garden)).toContainText(/A key is saved Since \d+ \w+\. Not used yet\./);
  await expect(box(garden)).toHaveCount(0);
  await expect(row(garden)).not.toContainText('Needs a key');
  await canBeRead(garden, 'saved');
  expect(await page.content()).not.toContain(KEY);
  const files = readdirSync(garden.home, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  expect(files.some((one) => one.endsWith('/plugin-keys.json'))).toBe(true);
  expect(files.filter((one) => readFileSync(one).includes(KEY))).toEqual([]);

  // Another engine and another app: the Keychain opens it again. The last answer was a no.
  await garden.close();
  const place = join(garden.home, 'plugin-keys.json');
  const [kept] = JSON.parse(readFileSync(place, 'utf8')) as object[];
  writeFileSync(place, JSON.stringify([{ ...kept, isRefused: true, usedAt: Date.now() }]));
  await garden.open();
  await expect.poll(async () => (await garden.ask('closedPluginKeys', {})).keys).toEqual([]);
  await expect(part(garden)).toContainText(`${HOST} did not take this key.`);
  await expect(part(garden)).toContainText(/Last used today, \d\d:\d\d\./);
  await canBeRead(garden, 'refused');

  await button(garden, 'Replace').click();
  await expect(box(garden)).toBeFocused();
  await button(garden, 'Cancel').click();
  await expect(box(garden)).toHaveCount(0);
  await button(garden, 'Replace').click();
  await box(garden).fill('sk-another-key');
  await garden.page.keyboard.press('Enter');
  await expect(part(garden)).not.toContainText('did not take this key');
  await button(garden, 'Remove').click();
  await expect(box(garden)).toBeVisible();
  await expect(row(garden)).toContainText('Needs a key');
  expect(JSON.parse(readFileSync(place, 'utf8'))).toEqual([]);
});

test('a Keychain that does not open says so, and keeps nothing', async ({ garden }) => {
  await (await add(garden)).getByRole('button', { name: 'Add' }).click();
  await garden.app.evaluate(({ safeStorage }) => { safeStorage.encryptStringAsync = () => Promise.reject(new Error('locked')); });
  await box(garden).fill(KEY);
  await button(garden, 'Save').click();
  await expect(part(garden)).toContainText('The keychain of this Mac did not open. Nothing was saved.');
  await expect(box(garden)).toHaveValue(KEY); // To try it again.
  expect(readdirSync(garden.home)).not.toContain('plugin-keys.json');
});

/** Only a yes or no, because the environment itself can have tokens, and a failing test prints what it compares. */
const hasInEnvironment = (pid: number, name: string) => execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).includes(` ${name}=`);

test('no other program can open the debugger of the engine, and it does not write what it sends', async ({ garden }) => {
  await garden.close();
  process.env.NODE_DEBUG = 'http,https';
  try {
    await garden.open();
  } finally {
    delete process.env.NODE_DEBUG;
  }
  const pid = garden.enginePid;
  expect(hasInEnvironment(pid, 'NODE_DEBUG')).toBe(false);
  process.kill(pid, 'SIGUSR1');
  await garden.page.waitForTimeout(1000);
  expect((await garden.ask('closedPluginKeys', {})).keys).toEqual([]); // It still runs.
  expect(readFileSync(join(garden.home, 'engine.log'), 'utf8')).not.toContain('Debugger listening');
});

test('a debugger that the environment of the user asks for is open in neither the app nor the engine', async () => {
  // Not through Playwright, which itself opens the app with a debugger.
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const puffin = new Puffin(makeHome());
  const { home } = puffin;
  const app = spawn(electron, ['.'], { env: { ...process.env, PUFFIN_HOME: home, PUFFIN_HIDDEN: '1', NODE_OPTIONS: '--inspect=127.0.0.1:0' }, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    let said = '';
    app.stderr.setEncoding('utf8').on('data', (text: string) => (said += text));
    const address = () => /ws:\/\/(127\.0\.0\.1:\d+)/.exec(said)?.[1];
    await expect.poll(address, { timeout: 20_000 }).toBeTruthy(); // Node opens it before any code of ours runs.
    await expect.poll(() => existsSync(join(home, 'engine.sock')), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => fetch(`http://${address()!}/json/list`).then(() => 'open', () => 'closed')).toBe('closed');
    expect(hasInEnvironment(puffin.enginePid, 'PUFFIN_HOME')).toBe(true);
    expect(hasInEnvironment(puffin.enginePid, 'NODE_OPTIONS')).toBe(false);
    expect(readFileSync(join(home, 'engine.log'), 'utf8')).not.toContain('Debugger listening');
  } finally {
    app.kill();
    await expect.poll(() => app.exitCode !== null || app.signalCode !== null).toBe(true);
    puffin.endEngine();
    removeHome(home);
  }
});
