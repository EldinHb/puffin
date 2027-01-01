import { chromium, webkit, type BrowserType, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { build } from 'vite';
import { CORE } from '../../src/protocol/index.ts';
import { panelPolicy } from '../../src/system/panel-files.ts';
import { expect, test } from '@playwright/test';

// What a panel on another device can catch of the typing in Puffin, in Chromium and in WebKit. Only the two scripts of
// Puffin are real here, the one of the page and the one in the frame, as built: the page around them is a small one of
// this test. WebKit cannot be tried against the engine on this computer, because it keeps no cookie of an address without https.

const FRAME = `<!doctype html><script src="far.js"></script><body style="margin:0">
<input aria-label="Field of the plugin" style="width:200px;height:60px">
<form><input required aria-label="Required"></form>
<label for="named">Label</label><input id="named">
<dialog><input></dialog>
<script src="one.js"></script>`;
const FRAME_SCRIPT = `
  self.got = '';
  addEventListener('keydown', (event) => (got += event.key), true);
`;
const PAGE = `<!doctype html><body style="margin:0">
<input aria-label="Search in files">
<button type="button">Elsewhere in Puffin</button>
<div id="box" tabindex="0" style="position:relative;width:600px;height:200px;margin-top:20px"></div>
<div id="other" tabindex="0" style="position:relative;width:600px;height:200px;margin-top:20px"></div>
<script src="host.js"></script>`;
const HOST = `
  import { makePanels } from '${resolve('src/web/panels.ts')}';
  // With "?two" a second panel of the same plugin, below the first.
  const places = location.search === '?two' ? [['one', '#box'], ['two', '#other']] : [['one', '#box']];
  let opened = 0;
  window.asked = [];
  window.ended = [];
  const panels = makePanels(async (method, params) => {
    if (method === 'callPlugin') window.asked.push({ panelId: params.panelId, name: params.name, byUser: params.byUser === true });
    // For an answer that takes its time.
    if (method === 'callPlugin') await window.held;
    const id = method === 'openFarPanel' ? places[opened++][0] : null;
    return { ok: true, value: id ? { panelId: id, path: '/panel/' + id + '.html' } : { value: {} } };
  });
  window.done = [];
  window.close = () => panels.ask('close', { panelId: 'one' });
  panels.on((event) => (event.type === 'ended' ? window.ended.push(event.problem.message) : window.done.push(event.type)));
  for (const [id, place] of places) void panels.ask('open', { pluginId: 'probe', hash: 'h', file: id + '.html', projectId: null, chatId: null }).then(() => panels.hold(id, document.querySelector(place), id));
`;

let server: Server;
let address = '';

test.beforeAll(async () => {
  const bundle = await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [{ name: 'host', resolveId: (id) => (id === 'host' ? '\0host' : null), load: (id) => (id === '\0host' ? HOST : null) }],
    build: { write: false, minify: false, rollupOptions: { input: 'host', output: { format: 'iife' } } },
  });
  const host = (Array.isArray(bundle) ? bundle[0]! : (bundle as Exclude<typeof bundle, unknown[] | { on: unknown }>)).output[0].code;
  const far = readFileSync(join('out', 'preload', 'far.cjs'));
  server = createServer((request, response) => {
    const own = `${address}/panel/`;
    const panel = { 'content-security-policy': panelPolicy(own) };
    const path = request.url!.split('?')[0]!;
    const files: Record<string, [string, string | Buffer, Record<string, string>?]> = {
      '/': ['text/html', PAGE, { 'content-security-policy': `default-src 'self'; style-src 'self' 'unsafe-inline'; frame-src ${own}` }],
      '/host.js': ['text/javascript', host],
      '/panel/one.html': ['text/html', FRAME, panel],
      '/panel/two.html': ['text/html', FRAME, panel],
      '/panel/far.js': ['text/javascript', far, panel],
      '/panel/one.js': ['text/javascript', FRAME_SCRIPT, panel],
    };
    const [type, body, headers] = files[path] ?? ['text/plain', ''];
    response.writeHead(files[path] ? 200 : 404, { 'content-type': `${type}; charset=utf-8`, ...headers });
    response.end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => void server.close());

const frameOf = (page: Page) => page.frames().find((one) => one.url().includes('/panel/'))!;
const caught = (page: Page) => frameOf(page).evaluate(() => (self as unknown as { got: string }).got);

interface Frame {
  puffin: { call(plugin: string, name: string, params: unknown): Promise<{ ok: boolean; problem?: { code: string } }> };
}
/** The panel asks for what only the user can let it do: whether it may, as the panel hears it. */
const asks = (page: Page, panel: 'one' | 'two', name: 'draft' | 'ask') =>
  page
    .frames()
    .find((one) => one.url().endsWith(`/panel/${panel}.html`))!
    .evaluate(([core, name]) => (self as unknown as Frame).puffin.call(core!, name!, { chatId: null, text: 'x' }).then((reply) => (reply.ok ? 'may' : reply.problem!.code)), [CORE, name]);
/** What reached the engine with the word that the user did it. */
const byUser = (page: Page) => page.evaluate(() => (window as unknown as { asked: { byUser: boolean }[] }).asked.map((one) => one.byUser));

/** Ways to ask for the keyboard that the script in the frame cannot hold back. */
const GRABS = {
  'a form that says what is missing': () => document.querySelector<HTMLInputElement>('form input')!.reportValidity(),
  'a form that is sent': () => document.querySelector('form')!.requestSubmit(),
  'a click on a label': () => document.querySelector('label')!.click(),
  'a dialog': () => {
    const one = document.querySelector('dialog')!;
    one.close();
    one.showModal();
  },
};

for (const [browserName, type] of [['Chromium', chromium], ['WebKit', webkit]] as [string, BrowserType][]) {
  for (const [grab, code] of Object.entries(GRABS)) {
    test(`in ${browserName}, ${grab} takes no keys from the field that the user types in, and then the panel goes`, async () => {
      const browser = await type.launch();
      try {
        const page = await browser.newPage();
        await page.goto(address);
        // The user was in the panel before, which is what lets Chromium give it the keyboard at all.
        await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
        const search = page.getByRole('textbox', { name: 'Search in files' });
        await search.click();
        const frame = page.locator('iframe');
        await expect(frame).toHaveJSProperty('inert', true);
        let typed = '';
        for (const more of ['f', 'r', 'o']) {
          await frameOf(page).evaluate(`void setTimeout(${code.toString()})`);
          await page.waitForTimeout(250);
          if (more !== 'o') await expect(search).toBeFocused();
          await page.keyboard.type(more);
          typed += more;
        }
        await expect.poll(() => page.evaluate(() => (window as unknown as { ended: string[] }).ended)).toEqual([expect.stringContaining('kept taking the keyboard while you typed')]);
        await expect(search).toHaveValue(typed);
        await expect(search).toBeFocused();
        await expect(frame).toHaveCount(0);
      } finally {
        await browser.close();
      }
    });
  }

  test(`in ${browserName}, only the panel that the user clicked last can act for the user, also when another takes the focus back`, async () => {
    const browser = await type.launch();
    try {
      const page = await browser.newPage();
      await page.goto(`${address}/?two`);
      const field = (panel: string) => page.frameLocator(`iframe[title="${panel}"]`).getByRole('textbox', { name: 'Field of the plugin' });
      await field('one').click();
      await expect.poll(() => asks(page, 'one', 'draft')).toBe('may');
      await field('two').click();
      await expect.poll(() => asks(page, 'two', 'draft')).toBe('may');
      // The first takes the focus back, while the browser still says that the user just did something.
      await page.frames().find((one) => one.url().endsWith('/panel/one.html'))!.evaluate(() => void document.querySelector<HTMLInputElement>('form input')!.reportValidity());
      await expect(page.locator('iframe[title="one"]')).toBeFocused();
      expect(await page.evaluate(() => navigator.userActivation.isActive)).toBe(true);
      expect(await asks(page, 'one', 'draft')).toBe('no-access');
      expect(await asks(page, 'one', 'ask')).toBe('no-access');
      await field('one').click();
      await expect.poll(() => asks(page, 'one', 'ask')).toBe('may');
      // Nor after a click in Puffin itself.
      await page.getByRole('textbox', { name: 'Search in files' }).click();
      await page.frames().find((one) => one.url().endsWith('/panel/one.html'))!.evaluate(() => void document.querySelector<HTMLInputElement>('form input')!.reportValidity());
      expect(await asks(page, 'one', 'draft')).toBe('no-access');
    } finally {
      await browser.close();
    }
  });

  for (const [meanwhile, leave] of [
    ['the user goes elsewhere', (page: Page) => page.getByRole('textbox', { name: 'Search in files' }).click()],
    ['the panel is closed', (page: Page) => page.evaluate(() => (window as unknown as { close(): void }).close())],
  ] as const) {
    test(`in ${browserName}, an answer that comes after ${meanwhile} changes nothing`, async () => {
      const browser = await type.launch();
      try {
        const page = await browser.newPage();
        await page.goto(address);
        await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
        await page.evaluate(() => {
          const held = window as unknown as { held: Promise<void>; release(): void };
          held.held = new Promise<void>((done) => (held.release = done));
        });
        // Not waited for: the frame can be gone before the answer is.
        await frameOf(page).evaluate((core) => {
          const { puffin } = self as unknown as Frame;
          for (const name of ['draft', 'copy', 'notify']) void puffin.call(core, name, { chatId: null, text: 'late' });
        }, CORE);
        const asked = () => page.evaluate(() => (window as unknown as { asked: unknown[] }).asked.length);
        await expect.poll(asked).toBe(3);
        await leave(page);
        await page.evaluate(() => (window as unknown as { release(): void }).release());
        await page.waitForTimeout(500);
        const done = await page.evaluate(() => (window as unknown as { done: string[] }).done);
        // A notice is no more than words, so it comes from a panel that is still there.
        expect(done.filter((one) => one !== 'focused')).toEqual(meanwhile === 'the panel is closed' ? [] : ['notice']);
      } finally {
        await browser.close();
      }
    });
  }

  test(`in ${browserName}, a plugin that puts its own in place of what the browser has gets no way to the port`, async () => {
    const browser = await type.launch();
    try {
      const page = await browser.newPage();
      await page.goto(address);
      await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
      await frameOf(page).evaluate(() => {
        const seen: unknown[] = [];
        Object.assign(self, { seen });
        const data = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data')!;
        Object.defineProperty(MessageEvent.prototype, 'data', {
          get(this: MessageEvent) {
            seen.push(this.target);
            return data.get!.call(this) as unknown;
          },
        });
        // A held key would then count as a new one each time.
        Object.defineProperty(KeyboardEvent.prototype, 'repeat', { get: () => false });
        // And the plugin would hear of a copy, and could put something else there.
        Event.prototype.stopImmediatePropagation = () => {};
        document.addEventListener('copy', () => seen.push('copy'));
        document.dispatchEvent(new ClipboardEvent('copy', { bubbles: true }));
      });
      // The page asks each second whether the panel is there.
      await page.waitForTimeout(2500);
      expect(await frameOf(page).evaluate(() => (self as unknown as { seen: unknown[] }).seen.length)).toBe(0);
      await page.keyboard.down('a');
      expect(await asks(page, 'one', 'ask')).toBe('may');
      await page.keyboard.down('a'); // Held: the same key.
      expect(await asks(page, 'one', 'ask')).toBe('may');
      expect(await byUser(page)).toEqual([true, false]);
      expect(await page.evaluate(() => (window as unknown as { ended: string[] }).ended)).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  test(`in ${browserName}, a panel is shut while the user types, until the mouse moves over it, and asking for the focus does nothing`, async () => {
    const browser = await type.launch();
    try {
      const page = await browser.newPage();
      await page.goto(address);
      await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
      const search = page.getByRole('textbox', { name: 'Search in files' });
      await search.click();
      const frame = page.locator('iframe');
      await frameOf(page).evaluate(() => {
        window.focus();
        const field = document.querySelector('input')!;
        field.focus();
        field.select();
      });
      await page.keyboard.type('beans');
      await expect(search).toHaveValue('beans');
      expect(await caught(page)).toBe('');

      const box = (await frame.boundingBox())!;
      await page.mouse.move(box.x + 100, box.y + 100);
      await page.mouse.move(box.x + 120, box.y + 110);
      await expect(frame).toHaveJSProperty('inert', false);
      await page.mouse.move(5, 5);
      await expect(frame).toHaveJSProperty('inert', true);
      await expect(search).toBeFocused();
      // And a click goes into it, as anywhere.
      await page.mouse.move(box.x + 100, box.y + 30);
      await page.mouse.move(box.x + 60, box.y + 30);
      await page.mouse.down();
      await page.mouse.up();
      await page.keyboard.type('in');
      expect(await caught(page)).toContain('in');
      await expect(search).toHaveValue('beans');
    } finally {
      await browser.close();
    }
  });
}

for (const [browserName, type] of [['Chromium', chromium], ['WebKit', webkit]] as [string, BrowserType][]) {
  test(`in ${browserName}, a panel that takes the keyboard after a click elsewhere in Puffin does nothing in the name of the user`, async () => {
    const browser = await type.launch();
    try {
      const page = await browser.newPage();
      await page.goto(address);
      // The user was in the panel, and then did something in Puffin that is no field.
      await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
      await page.getByRole('button', { name: 'Elsewhere in Puffin' }).click();
      await frameOf(page).evaluate(`void setTimeout(${GRABS['a form that says what is missing'].toString()})`);
      await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('IFRAME');
      const tried = () =>
        frameOf(page).evaluate(async () => {
          const { puffin } = window as unknown as { puffin: { call(plugin: string, name: string, params: unknown): Promise<{ ok: boolean }> } };
          const all = await Promise.all([puffin.call('puffin', 'draft', { chatId: null, text: 'stolen' }), puffin.call('puffin', 'ask', { text: 'stolen' }), puffin.call('puffin', 'copy', { text: 'stolen' })]);
          return all.map((one) => one.ok);
        });
      expect(await tried()).toEqual([false, false, false]);
      expect(await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([]);
      // Once the user is in it again, it may.
      await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
      expect((await tried()).slice(0, 2)).toEqual([true, true]);
    } finally {
      await browser.close();
    }
  });
}

for (const [browserName, type] of [['Chromium', chromium], ['WebKit', webkit]] as [string, BrowserType][]) {
  test(`in ${browserName}, a hostile panel reaches no server outside and not the page around it, and a second hello of it counts for nothing`, async () => {
    const heard: string[] = [];
    const outside = createServer((request, response) => (heard.push(request.url!), response.end()));
    await new Promise<void>((done) => outside.listen(0, '127.0.0.1', done));
    const at = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
    const browser = await type.launch();
    try {
      const page = await browser.newPage();
      await page.goto(address);
      await page.frameLocator('iframe').getByRole('textbox', { name: 'Field of the plugin' }).click();
      const reached = await frameOf(page).evaluate(async (at) => {
        const works = (one: () => unknown) => Promise.resolve().then(one).then(() => true, () => false);
        // A port of its own, as if it were Puffin's script.
        const { port1, port2 } = new MessageChannel();
        window.parent.postMessage({ puffin: 'panel' }, '*', [port2]);
        port1.postMessage({ type: 'used' });
        port1.postMessage({ type: 'call', id: 1, pluginId: 'puffin', name: 'draft', params: { chatId: null, text: 'forged' } });
        new Image().src = `${at}/image`;
        const link = Object.assign(document.createElement('a'), { href: `${at}/top`, target: '_top' });
        document.body.append(link);
        link.click();
        return [await works(() => window.parent.document.body), await works(() => fetch(`${at}/fetch`, { mode: 'no-cors' })), await works(() => (window.top!.location.href = `${at}/away`)), navigator.sendBeacon?.(`${at}/beacon`) && false];
      }, at);
      expect(reached.slice(0, 3)).toEqual([false, false, false]);
      // Itself it can try to go elsewhere, as by sending a form. The page around it does not allow that, and then it is gone.
      await frameOf(page).evaluate((at) => void setTimeout(() => {
        const form = document.body.appendChild(Object.assign(document.createElement('form'), { action: `${at}/form` }));
        form.submit();
        location.href = `${at}/leave`;
      }), at);
      await expect.poll(() => page.evaluate(() => (window as unknown as { ended: string[] }).ended)).toEqual([expect.stringContaining('loaded itself again')]);
      expect(page.url()).toBe(`${address}/`);
      expect(await page.evaluate(() => (window as unknown as { asked: unknown[] }).asked)).toEqual([]);
      expect(heard).toEqual([]);
    } finally {
      outside.close();
      await browser.close();
    }
  });
}
