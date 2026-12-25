import { _electron, expect, test as base, type ElectronApplication, type Page as Window } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bridge, BrowserEvent, BrowserMethod, BrowserParams, BrowserReply, BrowserResult, Page, Reach } from '../../src/protocol/index.ts';
import { serve, type Server } from '../browser-servers.ts';
import { makeHome, removeHome } from './driver.ts';

// Drives the real browser of Puffin in a hidden window, with two servers of our own.

export const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));

export type Global = typeof globalThis & { puffin: Bridge; told: BrowserEvent[] };

export class Browsing {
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
      env: { ...process.env, PUFFIN_HOME: this.home, PUFFIN_HIDDEN: '1', PUFFIN_BROWSER: 'real', PUFFIN_TEST_NAMES: join(this.home, 'names.json'), PUFFIN_TEST_OWN: `${this.own.port}` },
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
    await this.hear();
  }

  private hear() {
    return this.window.evaluate(() => {
      const all = globalThis as Global;
      all.told = [];
      all.puffin.onBrowser((event) => all.told.push(event));
    });
  }

  /** Leaves only the bridge in the window, for a test that listens to the engine in its place: there is one listener. */
  async withoutPuffin() {
    await this.window.route(/\.js$/, (route) => route.abort());
    await this.window.reload();
    await this.hear();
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

  /** The names that somebody asked the system for. */
  looked = () => (existsSync(join(this.home, 'names.json.looked')) ? readFileSync(join(this.home, 'names.json.looked'), 'utf8').split('\n').filter(Boolean) : []);

  seen = () => this.app.evaluate(() => (globalThis as { seen?: string[] }).seen);
  told = () => this.window.evaluate(() => (globalThis as Global).told);
}

export const test = base.extend<{ web: Browsing }>({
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
export const quoted = (text: string) => encodeURIComponent(text).replaceAll("'", '%27');

export { expect };
