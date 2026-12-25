import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hashOf } from '../../src/system/plugin-files.ts';
import type { Method, PanelEvent, PanelMethod, PanelParams, PanelReply, PanelResult, Params, Reply, Result, Right } from '../../src/protocol/index.ts';
import { expect, test as base, type Browsing, type Global } from './browsing.ts';

// Opens panels of plugins in the real app, as the window does.

type Told = Global & { panels: PanelEvent[] };

/** Notes all that it gets of the keyboard. */
export const LISTEN = `
  self.got = [];
  for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'paste', 'compositionstart']) addEventListener(type, (event) => got.push(type + ' ' + (event.key ?? event.data ?? '')), true);
  addEventListener('focus', () => got.push('focus'));
`;

export class Box {
  constructor(readonly web: Browsing) {}

  /** As if the user agreed to it. */
  install(pluginId: string, files: Record<string, string>) {
    const hash = hashOf(new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)])));
    for (const [path, text] of Object.entries(files)) {
      const at = join(this.web.home, 'plugins', pluginId, hash, path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text);
    }
    return hash;
  }

  /** Really, as the user does it, so that the engine knows it. */
  async agree(files: Record<string, string>) {
    const folder = mkdtempSync(join(tmpdir(), 'puffin-source-'));
    try {
      for (const [path, text] of Object.entries(files)) writeFileSync(join(folder, path), text);
      const { proposal } = await this.engine('lookAtPlugin', { from: folder });
      await this.engine('installPlugin', { proposalId: proposal.id });
      return proposal.hash;
    } finally {
      rmSync(folder, { recursive: true });
    }
  }

  async engine<M extends Method>(method: M, params: Params<M>): Promise<Result<M>> {
    const reply = (await this.web.window.evaluate(([method, params]) => (globalThis as Global).puffin.request(method as Method, params as never), [method, params] as [string, unknown])) as Reply<M>;
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  reply<M extends PanelMethod>(method: M, params: PanelParams<M>) {
    return this.web.window.evaluate(([name, given]) => (globalThis as Global).puffin.panel(name as PanelMethod, given as never), [method, params] as [string, unknown]) as Promise<PanelReply<M>>;
  }

  async ask<M extends PanelMethod>(method: M, params: PanelParams<M>): Promise<PanelResult<M>> {
    const reply = await this.reply(method, params);
    if (!reply.ok) throw new Error(reply.problem.message);
    return reply.value;
  }

  /** A panel with this script, in view. */
  async open(pluginId: string, script: string, permissions?: Right[]) {
    const manifest = permissions ? JSON.stringify({ id: pluginId, name: `The ${pluginId}`, description: '', version: '1', api: 1, permissions }) : '{}';
    const files = { 'plugin.json': manifest, 'panel.html': '<!doctype html><body style="margin:0"><input style="display:block;width:200px;height:100px"><dialog>x</dialog><script src="panel.js"></script>', 'panel.js': script };
    const hash = permissions ? await this.agree(files) : this.install(pluginId, files);
    const { panelId } = await this.ask('open', { pluginId, hash, file: 'panel.html', projectId: this.web.p, chatId: null });
    await this.ask('place', { panelId, at: { x: 0, y: 0, width: 300, height: 300 } });
    await expect.poll(() => this.web.app.evaluate(({ webContents }, start) => webContents.getAllWebContents().some((one) => one.getURL().startsWith(start) && !one.isLoading()), `puffin-panel://${pluginId}/`)).toBe(true);
    return panelId;
  }

  inside = (pluginId: string, script: string): Promise<unknown> =>
    this.web.app.evaluate(({ webContents }, [start, script]) => webContents.getAllWebContents().find((one) => one.getURL().startsWith(start))!.executeJavaScript(script), [`puffin-panel://${pluginId}/`, script] as const);

  /** As the system gives them to a view that has the keyboard. */
  press = (pluginId: string, keyCode: string, modifiers: 'meta'[] = []) =>
    this.web.app.evaluate(({ webContents }, [start, keyCode, modifiers]) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL().startsWith(start))!;
      for (const type of ['keyDown', 'char', 'keyUp'] as const) page.sendInputEvent({ type, keyCode, modifiers: [...modifiers] });
    }, [`puffin-panel://${pluginId}/`, keyCode, modifiers] as const);

  click = (pluginId: string) =>
    this.web.app.evaluate(({ webContents }, start) => {
      const page = webContents.getAllWebContents().find((one) => one.getURL().startsWith(start))!;
      for (const type of ['mouseDown', 'mouseUp'] as const) page.sendInputEvent({ type, x: 50, y: 50, button: 'left', clickCount: 1 });
    }, `puffin-panel://${pluginId}/`);

  got = (pluginId: string) => this.inside(pluginId, 'got') as Promise<string[]>;
  told = () => this.web.window.evaluate(() => (globalThis as Told).panels);
}

/** One of the played plugins, as the user adds it, with its panel in view. */
export async function openPlayed(box: Box, name: string, file: string, size = { width: 520, height: 420 }) {
  const { proposal } = await box.engine('lookAtPlugin', { from: `https://example.com/${name}` });
  await box.engine('installPlugin', { proposalId: proposal.id });
  const { panelId } = await box.ask('open', { pluginId: name, hash: proposal.hash, file, projectId: box.web.p, chatId: null });
  await box.ask('place', { panelId, at: { x: 0, y: 0, ...size } });
  await expect.poll(() => box.inside(name, 'document.readyState').catch(() => '')).toBe('complete');
  return panelId;
}

export const test = base.extend<{ box: Box }>({
  box: async ({ web }, use) => {
    await web.window.evaluate(() => {
      const all = globalThis as Told;
      all.panels = [];
      all.puffin.onPanel((event) => all.panels.push(event));
    });
    await use(new Box(web));
  },
});

export { expect };
