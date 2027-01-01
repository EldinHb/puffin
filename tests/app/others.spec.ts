import type { Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createSecure } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Bridge, InApp, Other } from '../../src/protocol/index.ts';
import { expect, makeHome, Puffin, removeHome, test as base } from './driver.ts';

// The app connects to the Puffin on another Mac. Here that is a second app with an engine and a data folder of its own, on this computer.

type Global = typeof globalThis & { puffin: Bridge; puffinApp: InApp; others: Other[] };

const test = base.extend<{ other: Puffin }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright wants a pattern here
  other: async ({}, use) => {
    const other = new Puffin(makeHome());
    await other.open();
    await other.chooseFolder('greenhouse');
    await use(other);
    await other.close();
    removeHome(other.home);
    expect(other.errors).toEqual([]);
  },
});

async function link(other: Puffin): Promise<string> {
  await other.ask('setRemote', { isOn: true });
  let given = '';
  await expect.poll(() => other.ask('startPairing', {}).then(({ link }) => (given = link), () => '')).toContain('#pair=');
  return given;
}

/** The devices that a Puffin knows. */
function devices({ home }: Puffin) {
  const database = new DatabaseSync(join(home, 'puffin.db'), { readOnly: true });
  try {
    return database.prepare('select body from device').all().map(({ body }) => JSON.parse(String(body)) as { name: string; kind: string }).map(({ name, kind }) => ({ name, kind }));
  } finally {
    database.close();
  }
}

const add = (puffin: Puffin, text: string) => puffin.page.evaluate((text) => (globalThis as Global).puffin.addOther(text), text);
/** The list, as our own window hears it. */
const listed = async (puffin: Puffin) => {
  await puffin.page.evaluate(() => {
    const all = globalThis as Global;
    if (!all.others) all.puffin.others((others) => (all.others = others));
  });
  await expect.poll(() => puffin.page.evaluate(() => (globalThis as Global).others !== undefined)).toBe(true);
  return puffin.page.evaluate(() => (globalThis as Global).others);
};
const titles = ({ app }: Puffin) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((one) => one.getTitle()).sort());
const windowsOf = ({ app, page }: Puffin) => app.windows().filter((one) => one !== page);

/** Adds the other one, and connects on its page. */
async function connect(puffin: Puffin, other: Puffin): Promise<{ id: string; there: Page; address: string }> {
  const given = await link(other);
  const coming = puffin.app.waitForEvent('window');
  const reply = await add(puffin, given);
  if (!reply.ok) throw new Error(reply.problem.message);
  const there = await coming;
  await there.getByRole('button', { name: 'Connect' }).click({ timeout: 20_000 });
  await expect(there.locator('.content[data-focus]').getByRole('textbox', { name: 'Message' })).toBeVisible({ timeout: 20_000 });
  return { id: reply.value.id, there, address: new URL(given).origin };
}

test.setTimeout(120_000);

test('another Puffin opens in a window of its own, pairs by its link, and is there again after a restart until it is forgotten', async ({ garden, other }) => {
  const given = await link(other);
  const coming = garden.app.waitForEvent('window');
  const added = await add(garden, given);
  expect(added).toMatchObject({ ok: true, value: { usedAt: null, isOpen: true, address: new URL(given).origin } });
  const there = await coming;
  // The code came along, so only the name is asked, and this Mac gives its own.
  const name = there.getByRole('textbox', { name: 'Name of this device' });
  await expect(name).toBeVisible({ timeout: 20_000 });
  await expect(there.getByRole('textbox', { name: 'Code' })).toBeHidden();
  const mine = await there.evaluate(() => (globalThis as Global).puffinApp.name);
  expect(mine).not.toBe('');
  await expect(name).toHaveValue(mine.slice(0, 40));
  await name.fill('Garden laptop');
  await there.getByRole('button', { name: 'Connect' }).click();
  await expect(there.locator('.content[data-focus]').getByRole('button', { name: 'Project: greenhouse' })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => devices(other)).toEqual([{ name: 'Garden laptop', kind: 'app' }]);
  await expect.poll(async () => (await listed(garden))[0]).toMatchObject({ name: mine, isOpen: true, usedAt: expect.any(Number) });
  const [{ id } = { id: '' }] = await listed(garden);

  // The title is ours, whatever its page says, and has the address first.
  const { host } = new URL(given);
  await there.evaluate(() => (document.title = 'Puffin'));
  await expect.poll(() => titles(garden)).toEqual(['Puffin', `${host} – ${mine} – Puffin`].sort());
  expect(await garden.page.evaluate((id) => (globalThis as Global).puffin.renameOther(id, 'Greenhouse Mac'), id)).toEqual({ ok: true });
  await expect.poll(() => titles(garden)).toEqual([`${host} – Greenhouse Mac – Puffin`, 'Puffin']);
  const inMenu = () => garden.app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find(({ label }) => label === 'Window')!.submenu!.items.map(({ label }) => label));
  expect(await inMenu()).toEqual(expect.arrayContaining(['Connect to Another Puffin…', 'Greenhouse Mac']));

  // Added once more it comes to the front, and there is no second window or entry.
  expect(await add(garden, await link(other))).toMatchObject({ ok: true, value: { id } });
  expect(windowsOf(garden)).toHaveLength(1);
  await expect(there.locator('.content[data-focus]')).toBeVisible();
  expect(await listed(garden)).toHaveLength(1);

  // No code is written down, and the list is for this user alone.
  expect(readFileSync(join(garden.home, 'others.json'), 'utf8')).not.toContain('pair');

  await garden.app.close();
  await garden.open();
  await expect.poll(() => windowsOf(garden).length).toBe(1);
  const again = windowsOf(garden)[0]!;
  await expect(again.locator('.content[data-focus]').getByRole('button', { name: 'Project: greenhouse' })).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => titles(garden)).toEqual([`${host} – Greenhouse Mac – Puffin`, 'Puffin']);

  // Closed, it stays closed at the next start, and Puffin goes on.
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.getTitle().includes('Greenhouse'))!.close());
  await expect.poll(async () => (await listed(garden))[0]).toMatchObject({ id, isOpen: false });
  await garden.app.close();
  await garden.open();
  await listed(garden);
  expect(windowsOf(garden)).toEqual([]);

  const partition = join(garden.home, 'Partitions', `other-${id}`);
  expect(existsSync(partition)).toBe(true);
  expect(await garden.page.evaluate((id) => (globalThis as Global).puffin.forgetOther(id), id)).toEqual({ ok: true, isSignedOff: true });
  expect(await listed(garden)).toEqual([]);
  await expect.poll(() => devices(other)).toEqual([]);
  const fresh = await add(garden, new URL(given).origin);
  expect(fresh).toMatchObject({ ok: true, value: { usedAt: null } });
  await expect.poll(() => windowsOf(garden)[0]?.getByRole('textbox', { name: 'Code' }).isVisible()).toBe(true); // Nobody knows it there.
  await garden.app.close();
  await garden.open();
  await expect.poll(() => existsSync(partition)).toBe(false);
});

test('its page reaches nothing of this Mac but what it was given', async ({ garden, other }) => {
  const { there, address } = await connect(garden, other);
  const has = await there.evaluate(() => {
    const all = globalThis as unknown as Record<string, unknown>;
    return { node: typeof all.require + typeof all.process, app: Object.keys(all.puffinApp as object).sort(), away: typeof all.puffinAway };
  });
  expect(has).toEqual({ node: 'undefinedundefined', app: ['name', 'notify', 'onAwake', 'onMenu', 'onNotice', 'openLink', 'zoom'], away: 'undefined' });

  // A window of the app keeps its layout and gets nothing for fingers, however narrow it is.
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.setSize(520, 700));
  await expect.poll(() => there.evaluate(() => innerWidth)).toBeLessThanOrEqual(640);
  expect(await there.evaluate(() => [document.documentElement.dataset.screen ?? 'wide', document.documentElement.hasAttribute('data-touch')])).toEqual(['wide', false]);

  // Even a page that broke out of its preload, and can send on every channel, is not our own window.
  const said = await garden.app.evaluate(async ({ ipcMain, BrowserWindow }) => {
    const mine = BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.webContents;
    const event = () => ({ sender: mine, senderFrame: mine.mainFrame, processId: mine.getProcessId(), frameId: 1, returnValue: 'nothing', reply: () => {} });
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, ...given: unknown[]) => unknown> })._invokeHandlers;
    const answers: Record<string, unknown> = {};
    for (const [channel, handler] of handlers) {
      if (/^[A-Z_]/.test(channel) || channel.includes('shared-texture')) continue; // Of Electron itself.
      const given = channel === 'browse' ? ['pages', {}] : channel === 'show-in-finder' ? ['/etc'] : channel === 'sign-in' ? ['cancel'] : ['x', 'x'];
      answers[channel] = (await Promise.resolve(handler(event(), ...given)).catch((error: Error) => `${channel} refused: ${error.message}`)) ?? null;
    }
    const bare = event();
    ipcMain.emit('bare', bare);
    // These give no answer. The connection of our own window has to live through them.
    ipcMain.emit('engine:connect', event(), 1);
    ipcMain.emit('engine:send', event(), 1, { type: 'ping' });
    for (const channel of ['system:listen', 'others:listen', 'other:close']) ipcMain.emit(channel, event());
    return { answers, bare: bare.returnValue, channels: ipcMain.eventNames().map(String) };
  });
  const problem = { ok: false, problem: { code: 'internal' } };
  for (const channel of ['browse', 'panel', 'set-plugin-key', 'sign-in', 'others:add', 'others:open', 'others:rename', 'others:forget']) expect([channel, said.answers[channel]]).toMatchObject([channel, problem]);
  for (const channel of ['restart-engine', 'start-fresh', 'choose-folder', 'show-in-finder', 'opens-at-login', 'open-link', 'other:retry', 'other:open-link']) expect([channel, said.answers[channel]]).toEqual([channel, null]);
  expect(said.answers['choose-files']).toEqual([]);
  expect(said.answers['preview-file']).toBe(false);
  expect(said.answers['stills-of']).toMatchObject({ pictures: [] });
  // A new channel needs an answer here too. Those of panels look for the page of a panel.
  expect(Object.keys(said.answers).filter((one) => !/^(browse|panel|set-plugin-key|sign-in|others:|other:|restart-engine|start-fresh|choose-|show-in-finder|opens-at-login|open-link|preview-file|stills-of)/.test(one))).toEqual([]);
  expect(said.bare).toBe(null);
  await garden.say('Hello'); // Our own window goes on.

  // And the other way round: our own window has no say in what is of theirs.
  expect(await garden.page.evaluate(() => 'puffinApp' in globalThis)).toBe(false);

  // It stays where it is, and asks nothing of others.
  const stranger = createServer((_, response) => response.writeHead(200, { 'access-control-allow-origin': '*' }).end('hello')).listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => stranger.once('listening', resolve));
    const elsewhere = `http://127.0.0.1:${(stranger.address() as AddressInfo).port}/`;
    const before = garden.app.windows().length;
    await there.evaluate((to) => {
      (globalThis as unknown as { stays: boolean }).stays = true;
      open(to);
      open('/files/x');
      location.href = to;
    }, elsewhere);
    await there.evaluate(() => (location.href = '/files/x'));
    await there.waitForTimeout(500);
    expect(await there.evaluate(() => (globalThis as unknown as { stays?: boolean }).stays)).toBe(true);
    expect(there.url()).toBe(`${address}/`);
    expect(garden.app.windows()).toHaveLength(before);
    // Only its own Mac is looked up for it, and nothing for any page in the app.
    expect(await garden.app.evaluate(({ session }) => session.defaultSession.resolveHost('a-secret.example.ts.net').then(() => 'looked up', () => 'not looked up'))).toBe('not looked up');
    // Without the policy that its own Mac sends along too.
    expect(await garden.app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.webContents.session.fetch(to).then(() => 'came', () => 'refused'), elsewhere)).toBe('refused');
    expect(await there.evaluate(async () => Promise.all(['clipboard-read', 'notifications', 'geolocation', 'camera', 'midi'].map(async (name) => (await navigator.permissions.query({ name: name as 'notifications' })).state)))).not.toContain('granted');
  } finally {
    stranger.close();
  }
});

test('links, notifications, commands, zoom and downloads go through the app, and only when the user did something', async ({ garden, other }) => {
  const { there, id } = await connect(garden, other);
  await garden.app.evaluate(({ shell, Notification, BrowserWindow }) => {
    const all = globalThis as unknown as { opened: string[]; notes: { title: string; body: string }[]; last?: Electron.Notification };
    all.opened = [];
    all.notes = [];
    shell.openExternal = (address) => (all.opened.push(address), Promise.resolve());
    Notification.prototype.show = function (this: Electron.Notification) {
      all.notes.push({ title: this.title, body: this.body });
      all.last = this;
    };
    // No window has the focus in a test.
    const theirs = BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!;
    theirs.isFocused = () => true;
  });
  const opened = () => garden.app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
  const ask = (address: string) => there.evaluate((address) => (globalThis as Global).puffin.openLink(address), address);
  await there.waitForTimeout(5100); // The last click was the one that connected.
  await ask('https://example.com/unasked');
  expect(await opened()).toEqual([]);
  const click = () => there.locator('.content[data-focus]').getByRole('textbox', { name: 'Message' }).click();
  await click();
  await ask('https://example.com/asked');
  await ask('https://example.com/again'); // One click is for one.
  for (const address of ['file:///etc/passwd', 'javascript:alert(1)', 'x-apple.systempreferences:', 'not an address']) {
    await click();
    await ask(address);
  }
  await click();
  await ask('mailto:sam@example.com');
  expect(await opened()).toEqual(['https://example.com/asked', 'mailto:sam@example.com']);

  // The name of the Mac is put before it by the app.
  await there.evaluate(() => (globalThis as Global).puffin.notify({ title: 'Frost warnings needs you', text: 'Look at it', opens: { chatId: 'c' } }));
  const [{ name } = { name: '' }] = await listed(garden);
  await expect.poll(() => garden.app.evaluate(() => (globalThis as unknown as { notes: unknown[] }).notes)).toEqual([{ title: `${name}: Frost warnings needs you`, body: 'Look at it' }]);

  // A click on it brings that window forward, and the page hears it.
  await garden.app.evaluate(({ BrowserWindow }) => {
    const all = globalThis as unknown as { last: Electron.Notification; told: unknown[] };
    const { webContents } = BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!;
    const send = webContents.send.bind(webContents);
    all.told = [];
    webContents.send = (...given) => (all.told.push(given), send(...given));
    all.last.emit('click');
  });
  expect(await garden.app.evaluate(() => (globalThis as unknown as { told: unknown[] }).told)).toEqual([['other:notice', 'clicked']]);

  // The red button of our own window only hides it, also with the other one there.
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.getTitle() === 'Puffin')!.close());
  expect(await titles(garden)).toHaveLength(2);

  // The menu bar is about the window in front.
  const factor = (title: string | null) => garden.app.evaluate(({ BrowserWindow }, title) => BrowserWindow.getAllWindows().find((one) => (one.getTitle() === 'Puffin') === (title !== null))!.webContents.getZoomFactor(), title);
  await garden.app.evaluate(({ Menu }) => (Menu.getApplicationMenu()!.getMenuItemById('zoom-in')!.click as () => void)());
  await expect.poll(() => factor(null)).toBeCloseTo(1.1);
  expect(await factor('Puffin')).toBe(1);

  // A file of the other Mac is saved where the user says.
  const to = join(garden.home, 'saved.txt');
  await garden.app.evaluate(({ dialog }, to) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: to });
  }, to);
  const fileId = await there.evaluate(async () => {
    const reply = await (globalThis as Global).puffin.afar!.upload(new File(['tulips'], 'plants.txt'), () => {}, new AbortController().signal);
    return reply.ok ? reply.value.file.id : reply.problem.message;
  });
  const save = () =>
    there.evaluate((id) => {
      const link = document.createElement('a');
      link.href = (globalThis as Global).puffin.afar!.fileAddress(id);
      link.download = 'plants.txt';
      link.click();
    }, fileId);
  await there.waitForTimeout(5100);
  await save();
  await there.waitForTimeout(500);
  expect(existsSync(to)).toBe(false);
  await click();
  await save();
  await expect.poll(() => existsSync(to) && readFileSync(to, 'utf8')).toBe('tulips');
  expect(readdirSync(join(garden.home, 'browser-downloads'))).toEqual([]);

  // Its page cannot keep the window or the app from closing.
  await there.evaluate(() => addEventListener('beforeunload', (event) => event.preventDefault()));
  await click();
  await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.close());
  await expect.poll(async () => (await listed(garden)).find((one) => one.id === id)).toMatchObject({ isOpen: false });
});

test('a Mac that does not answer says so and is found by itself, and what is no Puffin or cannot prove who it is gets nothing', async ({ garden, other }) => {
  const { there, address } = await connect(garden, other);
  // It goes while its page is there: the page says so itself. Loaded again, there is no page to say it.
  await other.ask('setRemote', { isOn: false });
  await expect(there.getByRole('dialog', { name: /^Remote is off on / })).toBeVisible();
  await there.evaluate(() => location.reload()).catch(() => {});
  const name = (await listed(garden))[0]!.name;
  await expect(there.getByRole('heading', { name: `${name} does not answer` })).toBeVisible();
  await expect(there.getByRole('button', { name: 'Try now' })).toBeFocused();
  expect(await there.evaluate(() => [typeof (globalThis as unknown as Record<string, unknown>).puffinApp, typeof (globalThis as unknown as Record<string, unknown>).puffin])).toEqual(['undefined', 'undefined']);
  if (process.env.PUFFIN_SHOTS) await there.screenshot({ path: join(process.env.PUFFIN_SHOTS, 'away.png') });
  await there.getByRole('button', { name: 'Try now' }).click();
  await expect(there.getByRole('button', { name: 'Try now' })).toBeVisible();
  await other.ask('setRemote', { isOn: true });
  await expect(there.locator('.content[data-focus]').getByRole('button', { name: 'Project: greenhouse' })).toBeVisible({ timeout: 30_000 });
  expect(there.url()).toBe(`${address}/`);

  const key = join(garden.home, 'key.pem');
  const certificate = join(garden.home, 'certificate.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', certificate], { stdio: 'ignore' });
  let asked = 0;
  const secure = createSecure({ key: readFileSync(key), cert: readFileSync(certificate) }, (_, response) => (asked++, response.end('{"ok":true}')));
  const plain = createServer((_, response) => response.end('<h1>Somebody else</h1>'));
  // Services that answer as many do. None of them is a Puffin, so none gets the code of a link or is shown.
  const seen: string[] = [];
  const answering = (status: number, value: object) => createServer((request, response) => (seen.push(request.url!), response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))));
  const alike = [
    answering(200, { ok: true, value: { computer: 'Studio Mac' } }), answering(200, { ok: false, problem: { code: 'not-paired', message: 'x', fix: null } }),
    answering(401, { ok: false, error: 'Sign in' }), answering(404, { ok: false }),
  ];
  const at = (server: Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
  try {
    const none = 'There is no Puffin at this address';
    for (const [given, title] of [...(await Promise.all(alike.map(async (one) => [`http://127.0.0.1:${await at(one)}/#pair=AAAAA-AAAAA`, none] as const))), [`http://127.0.0.1:${await at(plain)}`, 'There is no Puffin at this address'], [`https://127.0.0.1:${await at(secure)}`, /^This may not be /]] as const) {
      const coming = garden.app.waitForEvent('window');
      expect(await add(garden, given)).toMatchObject({ ok: true });
      const page = await coming;
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      if (process.env.PUFFIN_SHOTS) await page.screenshot({ path: join(process.env.PUFFIN_SHOTS, `${new URL(given).protocol.slice(0, -1)}.png`) });
      await page.getByRole('button', { name: 'Close this window' }).click().catch(() => {});
      await expect.poll(async () => (await listed(garden)).map(({ address }) => address)).toEqual([address]); // Nothing was ever there, so nothing stays.
    }
    expect(asked).toBe(0);
    expect(seen).toEqual(['/me', '/me', '/me', '/me']);
  } finally {
    for (const one of [secure, plain, ...alike]) one.close();
  }
  for (const [text, message] of [['', 'Paste the link first.'], ['https://example.com', 'This is not an address of a Puffin. It ends in .ts.net.']]) expect(await add(garden, text!)).toMatchObject({ ok: false, problem: { code: 'invalid', message } });
  // A damaged list takes nothing with it: what was in it can still be found by hand.
  await garden.app.close();
  writeFileSync(join(garden.home, 'others.json'), '{');
  await garden.open();
  expect(await listed(garden)).toEqual([]);
  await garden.app.close();
  await garden.open(); // Nor at the start after it.
  expect(readdirSync(join(garden.home, 'Partitions')).some((one) => one.startsWith('other-'))).toBe(true);
  expect(readdirSync(garden.home).some((one) => one.startsWith('others.json-damaged-'))).toBe(true);
});

test('forgetting only counts as done when the other Puffin says so', async ({ garden, other }) => {
  const forget = async () => garden.page.evaluate((id) => (globalThis as Global).puffin.forgetOther(id), (await listed(garden))[0]!.id);
  // Paired a moment ago, and the page did not say yet who it is.
  const coming = garden.app.waitForEvent('window');
  const given = await link(other);
  expect(await add(garden, given)).toMatchObject({ ok: true });
  const there = await coming;
  await expect(there.getByRole('button', { name: 'Connect' })).toBeVisible({ timeout: 20_000 });
  const code = given.split('=')[1]!;
  expect(await there.evaluate((code) => fetch('/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'Early', kind: 'app' }) }).then(({ status }) => status), code)).toBe(200);
  await expect.poll(() => devices(other)).toHaveLength(1);
  expect(await forget()).toEqual({ ok: true, isSignedOff: true });
  expect(devices(other)).toEqual([]);

  // What answers as a Puffin at first, and as something else later. Each time nothing stays on this Mac.
  const notPaired = JSON.stringify({ ok: false, problem: { code: 'not-paired', message: 'x', fix: null } });
  const me = JSON.stringify({ ok: true, value: { deviceId: 'me', name: 'This', computer: 'Played', protocol: 1, build: 'x' } });
  let gone: [number, string] = [200, ''];
  let isPaired = true;
  let asked = 0;
  const server = createServer((request, response) => {
    if (request.url === '/pair') return void asked++; // And never an answer.
    const [status, text] = request.url !== '/me' ? [200, '<h1>Played</h1>'] : request.method === 'DELETE' ? gone : isPaired ? [200, me] : [401, notPaired];
    response.writeHead(status, { 'content-type': request.url === '/me' ? 'application/json' : 'text/html', ...(isPaired && request.url === '/me' && { 'set-cookie': '__Host-puffin-0a0a0a0a=x; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=1000' }) }).end(text);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const open = async () => {
    const coming = garden.app.waitForEvent('window');
    expect(await add(garden, at)).toMatchObject({ ok: true });
    const page = await coming;
    await expect(page.getByRole('heading', { name: 'Played' })).toBeVisible();
    return page;
  };
  try {
    for (const [status, text, isSignedOff] of [
      [200, '<h1>Somebody else</h1>', false], [401, 'Sign in', false], [200, '{"ok":true}', false], [200, '{"ok":true,"value":{}}', false], [401, '{"ok":false,"error":"Sign in"}', false], [404, notPaired, false], [500, '', false],
      [200, '{"ok":true,"value":{"deviceId":"me"}}', true], [401, notPaired, true],
    ] as const) {
      gone = [status, text];
      await open();
      await expect.poll(async () => (await listed(garden))[0]?.usedAt).toEqual(expect.any(Number));
      expect([status, text, await forget()]).toEqual([status, text, { ok: true, isSignedOff }]);
      expect(await listed(garden)).toEqual([]);
    }
    // Paired, and then asked again without hearing what came of it. That replaces what was there, so what the cookie of before gets for an answer says nothing of the new one.
    for (const [status, text] of [[401, notPaired], [200, '{"ok":true,"value":{"deviceId":"me"}}']] as const) {
      gone = [status, text];
      const page = await open();
      await expect.poll(async () => (await listed(garden))[0]?.usedAt).toEqual(expect.any(Number));
      const before = asked;
      await page.evaluate(() => void fetch('/pair', { method: 'POST' }).catch(() => {}));
      await expect.poll(() => asked).toBe(before + 1);
      expect([status, await forget()]).toEqual([status, { ok: true, isSignedOff: false }]);
      expect(await listed(garden)).toEqual([]);
    }
    // Never connected: there is nothing to take back. But when it asked and heard nothing, that Mac can have it in its list, also after the window closed and Puffin started again.
    isPaired = false;
    await open();
    expect(await forget()).toEqual({ ok: true, isSignedOff: true });
    const page = await open();
    await page.evaluate(() => void fetch('/pair', { method: 'POST' }).catch(() => {}));
    await expect.poll(() => asked).toBe(3);
    await garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.close());
    await expect.poll(async () => (await listed(garden))[0]?.isOpen).toBe(false);
    await garden.app.close();
    await garden.open();
    expect(await listed(garden)).toMatchObject([{ address: at, usedAt: null }]);
    expect(await forget()).toEqual({ ok: true, isSignedOff: false });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the page of another Mac that crashes or hangs leaves our own window alone', async ({ garden, other }) => {
  const { there } = await connect(garden, other);
  const theirs = (does: 'crash' | 'close') =>
    garden.app.evaluate(({ BrowserWindow }, does) => {
      const one = BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!;
      if (does === 'crash') one.webContents.forcefullyCrashRenderer();
      else one.close();
    }, does);
  await theirs('crash');
  await expect.poll(() => garden.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.webContents.executeJavaScript('document.querySelector(".content[data-focus]") !== null').catch(() => false) as Promise<boolean>), { timeout: 20_000 }).toBe(true);
  await garden.say('Hello');
  void there.evaluate(() => {
    for (;;); // It never answers again.
  }).catch(() => {});
  await garden.app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows().find((one) => one.getTitle() !== 'Puffin')!.webContents.executeJavaScript('for (;;);').catch(() => {}));
  await garden.page.waitForTimeout(300);
  await theirs('close');
  await expect.poll(async () => (await listed(garden))[0], { timeout: 40_000 }).toMatchObject({ isOpen: false });
  await garden.say('And on');
});
