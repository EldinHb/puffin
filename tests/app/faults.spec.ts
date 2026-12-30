import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, makeHome, Puffin, removeHome, test } from './driver.ts';

// When something outside Puffin is wrong, the app says so and offers what helps.

const electron = createRequire(import.meta.url)('electron') as unknown as string;

/** Starts the app and gives what it showed in the system's error dialog, and how it ended. */
function startWithDialog(home: string, scratch: string): Promise<{ shown: string; code: number | null }> {
  // The dialog itself waits for a click, so it is replaced before the app starts.
  const stand = join(scratch, 'dialog.cjs');
  writeFileSync(stand, `require('electron').dialog.showErrorBox = (title, text) => console.log(title + '\\n' + text);`);
  return new Promise((resolve) => {
    const app = execFile(electron, ['-r', stand, '.'], { env: { ...process.env, PUFFIN_HOME: home, PUFFIN_HIDDEN: '1' }, timeout: 15_000 }, (_, shown) => resolve({ shown, code: app.exitCode }));
  });
}

test('a data folder that cannot be used is told in a dialog, and the app ends', async () => {
  const scratch = makeHome();
  try {
    const home = makeHome();
    chmodSync(home, 0o500);
    const closed = await startWithDialog(home, scratch);
    chmodSync(home, 0o700);
    removeHome(home);
    expect(closed).toEqual({ code: 1, shown: expect.stringContaining('does not have permission') as unknown as string });
    expect(closed.shown).toContain(home.slice(home.indexOf('puffin-app-')));

    const long = await startWithDialog(join(scratch, 'x'.repeat(110)), scratch);
    expect(long).toEqual({ code: 1, shown: expect.stringContaining('too long') as unknown as string });
    expect(long.shown).toContain('PUFFIN_HOME');
  } finally {
    removeHome(scratch);
  }
});

test('a damaged database is told, and starting fresh keeps the file', async () => {
  const puffin = new Puffin(makeHome());
  writeFileSync(join(puffin.home, 'puffin.db'), 'not a database '.repeat(1000));
  await puffin.launch();
  await expect(puffin.page.getByRole('heading')).toHaveText('The database with your chats is damaged.', { timeout: 15_000 });
  const kept = () => readdirSync(puffin.home).filter((name) => name.startsWith('puffin-damaged-'));
  expect(kept()).toEqual([]);
  await puffin.page.getByRole('button', { name: 'Start fresh' }).click();
  await expect(puffin.page.locator('.composer')).toBeVisible({ timeout: 15_000 });
  const { page } = puffin;
  const note = page.locator('.connection');
  await expect(note).toContainText('0 chats saved, and some things could not be read. The damaged file is kept as puffin-damaged-');
  expect(kept()).toHaveLength(1);
  // The clipboard belongs to the user, so nothing really goes there.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: (text: string) => Promise.resolve(void (document.body.dataset.copied = text)) } }));
  await note.getByRole('button', { name: 'Copy the path' }).click();
  await expect(note).toContainText('Copied');
  expect(await page.evaluate(() => document.body.dataset.copied)).toMatch(new RegExp(`^/.*/${kept()[0]}$`));
  await puffin.chooseFolder();
  await puffin.say('Hello');
  // It stays, also over a restart and after another message, until the user closes it.
  await puffin.palette('remove this chat');
  await expect(page.locator('.snack')).toContainText('is removed');
  await expect(note).toBeHidden();
  await expect(note).toBeVisible({ timeout: 10_000 });
  await puffin.app.close();
  await puffin.open();
  await expect(puffin.page.locator('.connection')).toContainText('The damaged file is kept');
  await puffin.page.keyboard.press('F6');
  await expect(puffin.page.getByRole('button', { name: 'Copy the path' })).toBeFocused();
  await puffin.page.keyboard.press('Tab');
  await expect(puffin.page.getByRole('button', { name: 'Close this message' })).toBeFocused();
  await puffin.page.keyboard.press('Enter');
  await expect(puffin.page.locator('.connection')).toHaveCount(0);
  await expect(puffin.tab('New chat')).toBeFocused();
  await puffin.close();
  expect(puffin.errors).toEqual([]);
  removeHome(puffin.home);
});

test('an engine that hangs is noticed, and a message that was sent then arrives once', async ({ garden }) => {
  await garden.say('Hello');
  const first = garden.enginePid;
  const bar = garden.page.locator('.connection');
  const onItsWay = garden.view.getByRole('list', { name: 'Messages on their way' });
  const said = (text: string) => garden.view.locator('.bubble').filter({ hasText: text });

  // It hangs for a while and comes back by itself.
  process.kill(first, 'SIGSTOP');
  await garden.send('While it sleeps');
  await expect(onItsWay).toContainText('While it sleeps', { timeout: 2000 });
  await expect(bar).toContainText('The engine does not answer.', { timeout: 7000 });
  process.kill(first, 'SIGCONT');
  await expect(bar).toHaveCount(0);
  await expect(said('While it sleeps')).toHaveCount(1);
  await expect(onItsWay).toHaveCount(0);
  await garden.finished();

  // It does not come back.
  process.kill(first, 'SIGSTOP');
  await garden.send('Do not lose me');
  await bar.getByRole('button', { name: 'Restart the engine' }).click({ timeout: 8000 });
  await expect(said('Do not lose me')).toHaveCount(1, { timeout: 15_000 });
  await expect(onItsWay).toHaveCount(0);
  await expect(bar).toHaveCount(0);
  expect(garden.enginePid).not.toBe(first);
  await garden.finished();
  await expect(said('Do not lose me')).toHaveCount(1);
});

test('a message is not lost when the app quits while the engine hangs', async ({ garden }) => {
  await garden.say('Hello');
  const { enginePid } = garden;
  process.kill(enginePid, 'SIGSTOP');
  await garden.send('Keep me');
  await expect(garden.view.getByRole('list', { name: 'Messages on their way' })).toContainText('Keep me');
  await garden.app.close();
  process.kill(enginePid, 'SIGKILL');
  await garden.open();
  await expect(garden.view.locator('.bubble').filter({ hasText: 'Keep me' })).toHaveCount(1, { timeout: 10_000 });
  await garden.finished();
  expect(existsSync(join(garden.home, 'engine.pid'))).toBe(true);
});

test('an engine that is only busy does not count as hanging', async ({ garden }) => {
  await garden.send('long');
  await garden.page.waitForTimeout(6000); // Longer than a hanging engine is given.
  await expect(garden.page.locator('.connection')).toHaveCount(0);
});

test('an engine that is not ready yet is waited for, and one that never gets ready can be restarted', async () => {
  const puffin = new Puffin(makeHome());
  const scratch = makeHome();
  // It has the data folder, as an engine that starts, and never listens. The app did not start it, just as after an update.
  const script = join(scratch, 'engine.js');
  writeFileSync(script, `
    const { writeFileSync } = require('node:fs');
    const [, , folder] = process.argv;
    const lock = new (require('node:sqlite').DatabaseSync)(folder + '/engine.lock');
    lock.exec('begin exclusive');
    writeFileSync(folder + '/engine.pid', String(process.pid));
    console.log('has it');
    process.on('SIGTERM', () => lock.close());
    setInterval(() => {}, 1e6);`);
  const slow = spawn(process.execPath, [script, puffin.home, join(puffin.home, 'engine.sock')], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(slow.stdout, 'data');
    await puffin.launch();
    const title = puffin.page.getByRole('heading');
    await expect(title).toHaveText('Puffin is still getting ready.', { timeout: 8000 });
    await expect(puffin.page.getByRole('button', { name: 'Restart the engine' })).toHaveCount(0);
    await expect(title).toHaveText('Puffin is not ready yet, and nothing seems to happen.', { timeout: 20_000 });
    const log = join(puffin.home, 'engine.log');
    expect(existsSync(log) ? readFileSync(log, 'utf8') : '').toBe(''); // No other engine tried.
    expect(slow.exitCode).toBeNull();
    await puffin.page.getByRole('button', { name: 'Restart the engine' }).click();
    await expect(puffin.page.locator('.composer')).toBeVisible({ timeout: 15_000 });
    expect(slow.signalCode).toBe('SIGKILL');
    expect(puffin.enginePid).not.toBe(slow.pid);
    await puffin.close();
    expect(puffin.errors).toEqual([]);
  } finally {
    slow.kill('SIGKILL');
    removeHome(puffin.home);
    removeHome(scratch);
  }
});
