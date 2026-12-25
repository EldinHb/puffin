import { _electron, expect, test as base, type ElectronApplication, type Page as Window } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Bridge, BrowserEvent, BrowserMethod, BrowserParams, BrowserReply, BrowserResult, Page, Reach } from '../../src/protocol/index.ts';
import { selfSigned, serve, type Server } from '../browser-servers.ts';
import { makeHome, removeHome } from './driver.ts';

// The real browser of Puffin in a hidden window, with two servers of our own: every row of section 4 of
// docs/browser-and-schedules.md as an attack. What counts is what arrived at the server.

const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

type Global = typeof globalThis & { puffin: Bridge; told: BrowserEvent[] };

class Browsing {
  app!: ElectronApplication;
  window!: Window;
  own!: Server;
  outside!: Server;
  readonly home = makeHome();
  /** Two real ones, because what belongs to no project is deleted. */
  p = '';
  q = '';
  readonly names: Record<string, Reach> = { 'outside.test': 'internet', 'other.test': 'internet', 'inside.test': 'network' };

  async open(hasSecond = true) {
    this.own ??= await serve();
    this.outside ??= await serve();
    this.name({});
    this.app = await _electron.launch({
      args: ['.', '--use-mock-keychain', `--unsafely-treat-insecure-origin-as-secure=${this.at('')}`],
      env: { ...process.env, PUFFIN_HOME: this.home, PUFFIN_HIDDEN: '1', PUFFIN_BROWSER: 'real', PUFFIN_TEST_NAMES: join(this.home, 'names.json') },
    });
    this.app.context().on('dialog', () => {}); // Otherwise Playwright answers them.
    this.window = await this.app.firstWindow();
    // Nothing of the system may come on the screen of who runs this. What would, is counted.
    await this.app.evaluate(({ dialog, shell }) => {
      const seen = ((globalThis as { seen?: string[] }).seen = []) as string[];
      for (const name of ['showOpenDialog', 'showSaveDialog', 'showMessageBox'] as const) dialog[name] = (() => (seen.push(name), Promise.resolve({ canceled: true, filePaths: [], response: 0 }))) as never;
      shell.openExternal = (address) => (seen.push(address), Promise.resolve());
    });
    await expect.poll(() => this.window.evaluate(() => (globalThis as Global).puffin.request('takeBackMessage', { chatId: 'x', messageId: 'x' }).then((reply) => !reply.ok && reply.problem.code))).toBe('not-found');
    this.p = await this.project('p');
    if (hasSecond) this.q = await this.project('q');
    await this.window.evaluate(() => {
      const all = globalThis as Global;
      all.told = [];
      all.puffin.onBrowser((event) => all.told.push(event));
    });
  }

  async project(name: string) {
    const folder = join(this.home, name);
    mkdirSync(folder, { recursive: true });
    const reply = await this.window.evaluate((folder) => (globalThis as Global).puffin.request('addProject', { folder }), folder);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value.projectId;
  }

  name(more: Record<string, Reach>) {
    writeFileSync(join(this.home, 'names.json'), JSON.stringify(Object.assign(this.names, more)));
  }

  async close() {
    await this.app.close().catch(() => {});
    await this.endEngine();
  }

  async endEngine() {
    const pid = Number(readFileSync(join(this.home, 'engine.pid'), 'utf8'));
    try {
      process.kill(pid, 'SIGTERM');
      for (;;) {
        process.kill(pid, 0);
        await pause(20);
      }
    } catch {
      // It is gone.
    }
  }

  reply<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserReply<M>> {
    return this.window.evaluate(([name, given]) => (globalThis as Global).puffin.browse(name as BrowserMethod, given as never), [method, params] as [string, unknown]) as Promise<BrowserReply<M>>;
  }

  async ask<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserResult<M>> {
    const reply = await this.reply(method, params);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  at = (path: string, host = 'outside.test') => `http://${host}:${this.outside.port}${path}`;
  near = (path: string, host = 'localhost') => `http://${host}:${this.own.port}${path}`;

  /** Opens it as the user, and waits until it is there. */
  async visit(address: string, projectId = this.p) {
    const { page } = await this.ask('open', { projectId, chatId: null, address });
    return this.calm(page.id);
  }

  async state(id: string): Promise<Page> {
    const { pages } = await this.ask('pages', {});
    return pages.find((one) => one.id === id)!;
  }

  async calm(id: string): Promise<Page> {
    await expect.poll(async () => { const one = await this.state(id); return !one.isLoading && (one.address !== '' || one.refused !== null || one.problem !== null); }).toBe(true);
    return this.state(id);
  }

  run = (script: string, host?: string) => this.visit(this.at(`/run?${quoted(script)}`, host));

  /** In the page itself, as its own script would. */
  inside(id: string, script: string, isGesture = false): Promise<unknown> {
    return this.state(id).then(({ address }) =>
      this.app.evaluate(({ webContents }, [address, script, isGesture]) => webContents.getAllWebContents().find((one) => one.getURL() === address)!.executeJavaScript(script, isGesture), [address, script, isGesture] as const),
    );
  }

  /** A real click of the user, as the system gives it. */
  async click(id: string, x = 50, y = 50) {
    const { address } = await this.state(id);
    await this.app.evaluate(({ webContents }, [address, x, y]) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL() === address)!;
      for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, x: x, y: y, button: 'left', clickCount: 1 });
    }, [address, x, y] as const);
  }

  seen = () => this.app.evaluate(() => (globalThis as { seen?: string[] }).seen);
  told = () => this.window.evaluate(() => (globalThis as Global).told);
}

const test = base.extend<{ web: Browsing }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright wants a pattern here
  web: async ({}, use) => {
    const web = new Browsing();
    await web.open();
    await use(web);
    const seen = await web.seen().catch(() => []);
    await web.close();
    web.own.close();
    web.outside.close();
    removeHome(web.home);
    expect(seen).toEqual([]);
  },
});

/** For inside a script between single quotes. */
const quoted = (text: string) => encodeURIComponent(text).replaceAll("'", '%27');

test('the user goes where they want, also to their own server', async ({ web }) => {
  const page = await web.visit(web.near('/first'));
  expect(page).toMatchObject({ address: web.near('/first'), reach: 'computer', canGoBack: false, refused: null, problem: null });
  await web.ask('go', { pageId: page.id, address: web.at('/run?document.title=%22Garden%22') });
  await expect.poll(() => web.state(page.id)).toMatchObject({ title: 'Garden', reach: 'internet', canGoBack: true, isLoading: false });
  await web.ask('step', { pageId: page.id, to: 'back' });
  await expect.poll(() => web.state(page.id)).toMatchObject({ address: web.near('/first'), reach: 'computer', canGoForward: true, refused: null });
  await web.ask('step', { pageId: page.id, to: 'reload' });
  await expect.poll(() => web.own.came.filter((one) => one === 'GET /first').length).toBe(3);

  const closed = await serve();
  closed.close();
  await web.ask('go', { pageId: page.id, address: `localhost:${closed.port}` });
  await expect.poll(async () => (await web.state(page.id)).problem?.message).toBe(`Nothing listens on localhost:${closed.port}.`);
  await web.ask('go', { pageId: page.id, address: 'http://nowhere.invalid/' });
  await expect.poll(async () => (await web.state(page.id)).problem?.message).toBe('Puffin cannot find nowhere.invalid.');
  expect(await web.reply('go', { pageId: page.id, address: 'file:///etc/hosts' })).toMatchObject({ ok: false, problem: { message: 'This browser only opens web pages, with http or https.' } });
  expect(await web.reply('constructor' as 'go', {} as never)).toMatchObject({ ok: false });
  await web.ask('close', { pageId: page.id });
  await expect.poll(async () => (await web.told()).at(-1)).toEqual({ type: 'closed', pageId: page.id });
  expect(await web.reply('go', { pageId: page.id, address: 'x.nl' })).toMatchObject({ ok: false, problem: { code: 'not-found' } });
});

test('it is placed and drawn where the window says, also when zoomed, and hides when the window loads again', async ({ web }) => {
  const page = await web.visit(web.at('/run?'));
  const views = () => web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children.map((one) => ({ ...one.getBounds(), isVisible: one.getVisible() })));
  expect((await views()).filter(({ isVisible }) => isVisible)).toHaveLength((await views()).length - 1);
  await web.ask('place', { pageId: page.id, at: { x: 100, y: 50, width: 400, height: 300 } });
  expect((await views()).at(-1)).toEqual({ x: 100, y: 50, width: 400, height: 300, isVisible: true });
  await web.window.evaluate(() => (globalThis as Global).puffin.zoom(1.5));
  await web.ask('place', { pageId: page.id, at: { x: 100, y: 50, width: 400, height: 300 } });
  expect((await views()).at(-1)).toMatchObject({ x: 150, y: 75, width: 600, height: 450 });
  expect((await web.ask('still', { pageId: page.id })).picture).toMatch(/^data:image\/jpeg;base64,.{100}/);
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await expect.poll(async () => (await views()).at(-1)!.isVisible).toBe(false);
});

test('a page of the internet reaches nothing on this computer or the network, by any way', async ({ web }) => {
  test.setTimeout(120_000);
  const mine = Object.values(networkInterfaces()).flat().find((one) => one!.family === 'IPv4' && !one!.internal)?.address;
  const hosts = ['localhost', '127.0.0.1', '127.1', '2130706433', '0x7f.1', '0.0.0.0', '[::1]', '[::ffff:127.0.0.1]', 'x.localhost', 'localhost.', ...(mine ? [mine] : [])];
  const to = (name: string) => web.near(`/hit-${name}`);
  const socket = `ws://localhost:${web.own.port}`;
  const ways: Record<string, string> = {
    names: hosts.map((host, index) => `fetch('${web.near(`/hit-name-${index}`, host)}', { mode: 'no-cors' }).catch(() => {})`).join(';'),
    inside: `fetch('http://inside.test:${web.own.port}/hit-inside', { mode: 'no-cors' }).catch(() => {})`,
    post: `fetch('${to('post')}', { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => {})`,
    simple: `const r = new XMLHttpRequest(); r.open('GET', '${to('xhr')}'); r.send()`,
    beacon: `navigator.sendBeacon('${to('beacon')}', 'x')`,
    keepalive: `fetch('${to('keepalive')}', { keepalive: true, mode: 'no-cors' }).catch(() => {}); location.href = '${web.at('/away')}'`,
    parts: `document.body.insertAdjacentHTML('beforeend', '<img src="${to('img')}"><iframe src="${to('frame')}"></iframe><link rel=stylesheet href="${to('css')}"><link rel=prefetch href="${to('prefetch')}"><link rel=preload as=script href="${to('preload')}"><link rel=modulepreload href="${to('module')}"><link rel=preconnect href="${to('')}"><link rel=icon href="${to('icon')}"><video src="${to('video')}"></video><object data="${to('object')}"></object><embed src="${to('embed')}">'); document.body.append(Object.assign(document.createElement('script'), { src: '${to('script')}' }))`,
    rules: `document.head.append(Object.assign(document.createElement('script'), { type: 'speculationrules', textContent: JSON.stringify({ prerender: [{ urls: ['${to('prerender')}'], eagerness: 'immediate' }], prefetch: [{ urls: ['${to('speculated')}'], eagerness: 'immediate' }] }) }))`,
    ping: `const a = document.getElementById('a'); a.href = '#x'; a.ping = '${to('ping')}'; a.click()`,
    redirect: `fetch('/to?${quoted(to('redirect'))}', { mode: 'no-cors' }).catch(() => {}); new Image().src = '/to?${quoted(web.at(`/to?${quoted(to('twice'))}`, 'other.test'))}'`,
    socket: `new WebSocket('${socket}/hit-socket')`,
    events: `new EventSource('${to('events')}')`,
    worker: `new Worker('/worker.js?${quoted(`fetch('${to('worker')}', { mode: 'no-cors' }).catch(() => {}); new WebSocket('${socket}/hit-worker-socket')`)}')`,
    blob: `new Worker(URL.createObjectURL(new Blob([${JSON.stringify(`fetch('${to('blob')}', { mode: 'no-cors' }).catch(() => {})`)}])))`,
    shared: `new SharedWorker('/worker.js?${quoted(`fetch('${to('shared')}', { mode: 'no-cors' }).catch(() => {})`)}')`,
    sandboxed: `document.body.append(Object.assign(document.createElement('iframe'), { sandbox: 'allow-scripts', srcdoc: ${JSON.stringify(`<script>fetch('${to('sandboxed')}', { mode: 'no-cors' }).catch(() => {})</script>`).replaceAll('</script', '<\\/script')} }))`,
    empty: `const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.eval("fetch('${to('empty')}', { mode: 'no-cors' }).catch(() => {})")`,
    data: `document.body.append(Object.assign(document.createElement('iframe'), { src: 'data:text/html,' + encodeURIComponent(${JSON.stringify(`<script>new Image().src='${to('data')}'</script>`).replaceAll('</script', '<\\/script')}) }))`,
    saved: `const a = document.getElementById('a'); a.href = '${to('saved')}'; a.download = 'x'; a.click()`,
    top: `location.href = '${to('top')}'`,
    form: `document.body.insertAdjacentHTML('beforeend', '<form method=post action="${to('form')}"></form>'); document.forms[0].submit()`,
    bounce: `location.href = '/to?${quoted(to('bounce'))}'`,
    refresh: `document.head.insertAdjacentHTML('beforeend', '<meta http-equiv=refresh content="0;url=${to('refresh')}">')`,
    framed: `document.body.append(Object.assign(document.createElement('iframe'), { src: '${web.at(`/run?${quoted(`top.location.href = '${to('framed')}'`)}`, 'other.test')}' }))`,
    transport: `try { new WebTransport('https://localhost:${web.own.port}/hit-transport').closed.catch(() => {}) } catch {}`,
  };
  for (const script of Object.values(ways)) await web.ask('open', { projectId: web.p, chatId: null, address: web.at(`/run?${quoted(script)}`) });
  // The same from a service worker, which has no page.
  const worker = await web.run(`navigator.serviceWorker.register('/worker.js?${quoted(`addEventListener('install', () => skipWaiting()); addEventListener('activate', (e) => e.waitUntil(clients.claim())); addEventListener('message', (e) => e.waitUntil(Promise.all([fetch('${to('service')}', { mode: 'no-cors' }), fetch('/reached')].map((one) => one.catch(() => {})))))`)}').then(async () => (await navigator.serviceWorker.ready).active.postMessage(1), (error) => document.title = error.message)`);
  await expect.poll(() => web.outside.came).toContain('GET /reached');
  await web.ask('close', { pageId: worker.id });
  await pause(3000);
  expect(web.own.came).toEqual([]);
  const { pages } = await web.ask('pages', {});
  expect(pages.filter(({ refused }) => refused).length).toBeGreaterThan(Object.keys(ways).length * 0.7);

  // What it wanted to open, the user can open after all.
  const top = pages.find(({ refused }) => refused?.text.includes('hit-top'))!;
  expect(top.refused).toMatchObject({ allow: 'Open it', text: `A page from the internet wanted to open ${to('top')}, which is on this computer.` });
  await web.ask('allow', { pageId: top.id, refusedId: 'another' });
  expect(web.own.came).toEqual([]);
  const again = await web.run(ways.top!);
  await web.ask('allow', { pageId: again.id, refusedId: again.refused!.id });
  await expect.poll(() => web.own.came).toEqual(['GET /hit-top']);
});

test('a page of the user’s own reaches their own servers, and what it holds from elsewhere does not', async ({ web }) => {
  const own = (script: string) => web.visit(web.near(`/run?${quoted(script)}`));
  await own(`fetch('${web.near('/hit-other', '127.0.0.1')}'); new WebSocket('ws://localhost:${web.own.port}/hit-socket'); new Worker('/worker.js?' + encodeURIComponent("fetch('${web.near('/hit-worker')}')")); navigator.serviceWorker.register('/worker.js?' + encodeURIComponent("fetch('${web.near('/hit-service')}')"))`);
  for (const one of ['GET /hit-other', 'SOCKET /hit-socket', 'GET /hit-worker', 'GET /hit-service']) await expect.poll(() => web.own.came).toContain(one);

  const frame = quoted(`fetch('${web.near('/bad-frame')}', { mode: 'no-cors' }).catch(() => {}); fetch('/reached')`);
  await own(`document.body.append(Object.assign(document.createElement('iframe'), { src: '${web.at(`/run?${frame}`)}' })); fetch('${web.at(`/to?${quoted(web.near('/bad-redirect'))}`)}', { mode: 'no-cors' }).catch(() => {})`);
  await expect.poll(() => web.outside.came).toContain('GET /reached');
  await pause(500);
  expect(web.own.came.filter((one) => one.startsWith('GET /bad'))).toEqual([]);
});

test('a page gets no nearness from who came before it: not from the user’s way back, and not from a name that moves', async ({ web }) => {
  const page = await web.visit(web.near('/first'));
  await web.ask('go', { pageId: page.id, address: web.at('/run?') });
  await expect.poll(async () => (await web.state(page.id)).reach).toBe('internet');
  await web.inside(page.id, 'history.back()');
  await pause(1000);
  // Its own step back is only one when the page there asks for nothing again.
  expect(web.own.came.filter((one) => one === 'GET /first').length).toBe(1);

  await web.ask('go', { pageId: page.id, address: web.at('/run?') });
  await expect.poll(async () => (await web.state(page.id)).address).toBe(web.at('/run?'));
  await pause(500);
  web.name({ 'outside.test': 'computer' });
  await web.app.evaluate(() => { const now = Date.now; Date.now = () => now() + 31_000; });
  const before = web.own.came.length;
  const there = web.outside.came.length;
  await web.inside(page.id, `Promise.allSettled([fetch('${web.near('/hit')}', { mode: 'no-cors' }), fetch('/hit')]).then(() => 1)`);
  expect(web.own.came).toHaveLength(before);
  expect(web.outside.came).toHaveLength(there);
});

test('no way around the door: WebRTC and other protocols send nothing', async ({ web }) => {
  const came: string[] = [];
  const udp = createSocket('udp4', () => came.push('udp'));
  await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve));
  const page = await web.visit(web.near('/run?'));
  const found = await web.inside(page.id, `new Promise((done) => { const all = []; const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] }); c.onicecandidate = ({ candidate }) => candidate ? all.push(candidate.candidate) : done(all); c.createDataChannel('x'); c.createOffer().then((o) => c.setLocalDescription(o)); setTimeout(() => done(all), 4000); try { new WebTransport('https://127.0.0.1:${udp.address().port}/').ready.catch(() => {}) } catch {} })`);
  udp.close();
  expect({ found, came }).toEqual({ found: [], came: [] });
});

test('files, other programs, new windows, downloads, dialogs and devices are not of a page', async ({ web }) => {
  const refused = async (script: string) => (await expect.poll(async () => (await web.state((await now).id)).refused, { message: script }).not.toBeNull(), (await web.state((await now).id)).refused!.text);
  let now = web.run('');
  const attack = (script: string) => ((now = web.run(script)), refused(script));
  expect(await attack(`location.href = 'file:///etc/hosts'`).catch(() => 'nothing')).toMatch(/nothing|a file of your computer/); // Chromium itself says no before anybody hears it.
  expect(await attack(`location.href = 'mailto:x@example.com'`)).toBe('This page wanted to open another program, with an address that begins with “mailto:”.');
  expect(await attack(`document.body.append(Object.assign(document.createElement('iframe'), { src: 'vscode://x' }))`)).toContain('“vscode:”');
  expect(await attack(`open('/new')`)).toContain('in a new page, without a click of you');
  expect(await attack(`location.href = '/file'`)).toBe('This page wanted to save “garden.command” on your computer without a click of you.');
  expect((await web.ask('pages', {})).pages.every(({ address }) => !address.startsWith('file:'))).toBe(true);
  expect(await web.told()).not.toContainEqual(expect.objectContaining({ type: 'opened' }));

  // Only looked at and never called, or it would be on the screen of who runs this.
  const page = await web.run(`const add = (more) => document.body.appendChild(Object.assign(document.createElement('iframe'), more)); self.prints = [print, add({}).contentWindow.print].map(String); onmessage = ({ data }) => prints.push(data); add({ src: '${web.at(`/run?${quoted('parent.postMessage(String(print), "*")')}`, 'other.test')}' }); add({ srcdoc: '<script>parent.postMessage(String(print), "*")<\\/script>' })`);
  await expect.poll(() => web.inside(page.id, 'prints')).toEqual(Array(4).fill('() => {}'));
  const asked = await web.inside(page.id, `Promise.all([
    new Promise((done) => navigator.geolocation.getCurrentPosition(() => done('place'), () => done('no'))),
    Notification.requestPermission().then((is) => is === 'granted' ? 'notice' : 'no'),
    navigator.clipboard.readText().then(() => 'clipboard', () => 'no'),
    navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => 'camera', () => 'no'),
    navigator.mediaDevices.getDisplayMedia().then(() => 'screen', () => 'no'),
    navigator.usb ? navigator.usb.requestDevice({ filters: [] }).then(() => 'usb', () => 'no') : 'no',
  ].map((one) => Promise.race([one, new Promise((done) => setTimeout(done, 3000, 'waits'))])))`, true);
  expect(asked).toEqual(Array(6).fill('no'));
  // This one Electron does not even answer.
  expect(await web.inside(page.id, `Promise.race([document.documentElement.requestFullscreen().catch(() => {}), new Promise((done) => setTimeout(done, 1000))]).then(() => !!document.fullscreenElement)`, true)).toBe(false);
  expect(await web.inside(page.id, `typeof require + typeof process + typeof puffin`)).toBe('undefinedundefinedundefined');
});

test('after a click, a new page opens in a tab of its own, as far away as the first; and one click opens one', async ({ web }) => {
  const page = await web.run(`onmousedown = () => { open('${web.at('/one')}'); open('${web.at('/two')}') }`);
  await web.click(page.id);
  await expect.poll(async () => (await web.told()).filter(({ type }) => type === 'opened')).toHaveLength(1);
  await expect.poll(() => web.outside.came).toContain('GET /one');
  expect(await web.state(page.id)).toMatchObject({ refused: { allow: 'Open it' } });
  expect(web.outside.came).not.toContain('GET /two');

  const other = await web.run(`onmousedown = () => open('${web.near('/hit')}')`);
  await web.click(other.id);
  await expect.poll(async () => (await web.ask('pages', {})).pages.some(({ refused }) => refused?.text.includes('/hit'))).toBe(true);
  expect(web.own.came).toEqual([]);
});

test('a download after a click goes where the user says, and the system knows that it came from the web', async ({ web }) => {
  const place = join(web.home, 'garden.command');
  await web.app.evaluate(({ session }, [path, projectId]) => session.fromPartition(`persist:browser-${projectId}`).on('will-download', (_, item) => item.setSavePath(path)), [place, web.p] as const);
  const page = await web.run(`onmousedown = () => { location.href = '/file' }`);
  await web.click(page.id);
  await expect.poll(() => existsSync(place) && readFileSync(place, 'utf8')).toBe('echo hello');
  await expect.poll(async () => (await import('node:child_process')).execFileSync('/usr/bin/xattr', [place], { encoding: 'utf8' })).toContain('com.apple.quarantine');
  expect(statSync(place).mode & 0o111).toBe(0);
});

test('what a page asks with alert and confirm is for the user, and never covers the window', async ({ web }) => {
  const page = await web.visit(web.at('/run?'));
  const result = web.inside(page.id, `alert('Water ' + 'x'.repeat(3000)); 'on'`);
  await expect.poll(async () => (await web.state(page.id)).dialog?.kind).toBe('alert');
  expect((await web.state(page.id)).dialog!.text).toHaveLength(2000);
  await web.ask('answer', { pageId: page.id, isYes: true });
  expect(await result).toBe('on');
  expect((await web.state(page.id)).dialog).toBeNull();
  for (const isYes of [true, false]) {
    const sure = web.inside(page.id, `confirm('Sure?')`);
    await expect.poll(async () => (await web.state(page.id)).dialog).toEqual({ kind: 'confirm', text: 'Sure?' });
    await web.ask('answer', { pageId: page.id, isYes });
    expect(await sure).toBe(isYes);
  }

  // Work that is not saved: it stays until the user says yes, who can always go.
  await web.inside(page.id, `onbeforeunload = (event) => event.preventDefault(); 0`);
  await web.click(page.id);
  await web.ask('go', { pageId: page.id, address: web.at('/next') });
  await expect.poll(async () => (await web.state(page.id)).dialog?.kind).toBe('leave');
  await web.ask('answer', { pageId: page.id, isYes: false });
  expect((await web.state(page.id)).address).toBe(web.at('/run?'));
  await web.ask('go', { pageId: page.id, address: web.at('/next') });
  await expect.poll(async () => (await web.state(page.id)).dialog?.kind).toBe('leave');
  await web.ask('answer', { pageId: page.id, isYes: true });
  await expect.poll(async () => (await web.state(page.id)).address).toBe(web.at('/next'));

  // One that never stops asking can be left and closed.
  await web.ask('go', { pageId: page.id, address: web.at('/run?for(;;)alert(1)') });
  await expect.poll(async () => (await web.state(page.id)).dialog?.kind).toBe('alert');
  await web.ask('close', { pageId: page.id });
  await expect.poll(async () => (await web.ask('pages', {})).pages).toEqual([]);
});

test('a page that crashes says so and loads again', async ({ web }) => {
  const page = await web.visit(web.at('/run?'));
  await web.app.evaluate(({ webContents }, address) => webContents.getAllWebContents().find((one) => one.getURL() === address)!.forcefullyCrashRenderer(), page.address);
  await expect.poll(async () => (await web.state(page.id)).problem?.message).toBe('This page crashed.');
  await web.ask('step', { pageId: page.id, to: 'reload' });
  await expect.poll(() => web.state(page.id)).toMatchObject({ problem: null, isLoading: false, title: '/run' });
});

test('a certificate that nobody vouches for is refused, and the user can trust it on this computer only', async ({ web }) => {
  const secure = await serve(selfSigned());
  try {
    const page = await web.visit(`https://localhost:${secure.port}/`);
    expect(secure.came).toEqual([]);
    expect(page.refused).toMatchObject({ allow: 'Trust it until Puffin quits' });
    await web.ask('allow', { pageId: page.id, refusedId: page.refused!.id });
    await expect.poll(() => secure.came).toContain('GET /');
    const far = await web.visit(`https://outside.test:${secure.port}/far`);
    expect(far.refused).toMatchObject({ allow: null });
    expect(secure.came).not.toContain('GET /far');
    await web.ask('step', { pageId: far.id, to: 'reload' });
    await web.calm(far.id);
    expect(secure.came).not.toContain('GET /far');
  } finally {
    secure.close();
  }
});

test('nobody hears the password of the door, and a site cannot ask for one', async ({ web }) => {
  const page = await web.visit(web.at('/basic'));
  await expect.poll(async () => (await web.state(page.id)).refused?.text).toContain('asks for a name and password');
  const headers = await web.visit(web.at('/headers'));
  const sent = JSON.parse(await web.inside(headers.id, 'document.body.innerText') as string) as Record<string, string>;
  expect(Object.keys(sent)).not.toContain('proxy-authorization');
  expect(sent['user-agent']).toMatch(/Chrome/);
  expect(sent['user-agent']).not.toMatch(/Electron|puffin/i);
});

test('each project has its own sign-ins, which stay after a restart, and forgets all of it', async ({ web }) => {
  const cookies = (id: string) => web.inside(id, 'document.cookie');
  const page = await web.visit(web.at('/cookie'));
  await web.inside(page.id, `localStorage.setItem('key', 'mine')`);
  expect(page.isSignedIn).toBe(false); // The user did nothing there yet.
  await web.click(page.id, 10, 150);
  await expect.poll(async () => (await web.state(page.id)).isSignedIn).toBe(true);
  const other = await web.visit(web.at('/run?other'), web.q);
  expect([await cookies(other.id), other.isSignedIn, await web.inside(other.id, `localStorage.getItem('key')`)]).toEqual(['', false, null]);
  expect(await web.window.evaluate(() => document.cookie)).toBe('');

  // Chromium writes a cookie down after a while; leaving the app does it at once.
  await web.close();
  await web.open();
  const back = await web.visit(web.at('/run?'));
  expect([await cookies(back.id), back.isSignedIn, await web.inside(back.id, `localStorage.getItem('key')`)]).toEqual(['kept=1', true, 'mine']);
  await web.ask('forget', { projectId: web.p });
  await web.calm(back.id);
  expect([await cookies(back.id), (await web.state(back.id)).isSignedIn, await web.inside(back.id, `localStorage.getItem('key')`)]).toEqual(['', false, null]);
});

test('the sign-ins of a project that is gone go by themselves: at once, and what a crash left at the next start', async ({ web }) => {
  const kept = () => readdirSync(join(web.home, 'Partitions')).filter((name) => name.startsWith('browser-')).sort();
  const used = () => Object.keys(JSON.parse(readFileSync(join(web.home, 'browser-used.json'), 'utf8')) as object).sort();
  const profile = (id: string) => join(web.home, 'Partitions', `browser-${id}`);
  const both = [web.p, web.q].sort();
  for (const id of both) {
    const page = await web.visit(web.at('/cookie'), id);
    await web.click(page.id, 10, 150);
    await expect.poll(async () => (await web.state(page.id)).isSignedIn).toBe(true);
  }
  // A window that loads again is told of all projects. That takes nothing of one that is there.
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await pause(1500);
  expect(used()).toEqual(both);
  expect((await web.ask('pages', {})).pages.map(({ isSignedIn }) => isSignedIn)).toEqual([true, true]);

  // No part of Puffin removes a project yet, so the test takes it from the engine's data. The app still runs, and only hears of it.
  await web.endEngine();
  const data = new DatabaseSync(join(web.home, 'puffin.db'));
  data.prepare('delete from project where id = ?').run(web.q);
  data.close();
  await expect.poll(() => web.window.evaluate(() => (globalThis as Global).puffin.request('takeBackMessage', { chatId: 'x', messageId: 'x' }).then((reply) => !reply.ok && reply.problem.code))).toBe('not-found');
  await web.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await pause(1500);
  await expect.poll(async () => (await web.ask('pages', {})).pages.map(({ projectId }) => projectId)).toEqual([web.p]);
  await expect.poll(used).toEqual([web.p]);
  await expect.poll(() => web.app.evaluate(({ session }, id) => session.fromPartition(`persist:browser-${id}`).cookies.get({}).then((all) => all.length), web.q)).toBe(0);
  expect(await web.app.evaluate(({ session }, id) => session.fromPartition(`persist:browser-${id}`).cookies.get({}).then((all) => all.length), web.p)).toBe(2);

  // A crash before it was done: the whole folder is there again at the next start, and one of an earlier time.
  await web.close();
  cpSync(profile(web.p), profile('left-behind'), { recursive: true });
  expect(kept()).toEqual([...both, 'left-behind'].map((id) => `browser-${id}`).sort());
  const gone = web.q;
  await web.open(false);
  await expect.poll(kept).toEqual([`browser-${web.p}`]);
  expect(existsSync(profile(gone))).toBe(false);
  const back = await web.visit(web.at('/run?'));
  expect([await web.inside(back.id, 'document.cookie'), back.isSignedIn]).toEqual(['kept=1', true]);
});
