import { protocol, session, type BrowserWindow, type Session } from 'electron';
import { dirname, join } from 'node:path';
import { hashOf, readFolder } from '../../system/plugin-files.ts';
import { isPreview, panelRequests, ProblemError, type Key, type Problem, type PanelEvent, type PanelLook, type PanelMethod, type PanelParams, type PanelResult, type StudioDid, type StudioJob } from '../../protocol/index.ts';
import type { EngineLink } from '../engine-link.ts';
import { isTaken, keyOf } from '../taken-keys.ts';
import { kitFile } from './kit/files.ts';
import { Panel } from './panel.ts';
import { Tries } from './try.ts';

const SCHEME = 'puffin-panel';
const MOST_PANELS = 30;

/** Before the app is ready. With `corsEnabled`, a panel without an origin can load its own modules and fonts; `connect-src` still lets it fetch nothing. */
export const registerPanels = () => protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } }]);

/**
 * `sandbox` without more takes its origin away, and with it all storage and workers of the kind that stay. Nothing in
 * it lets a panel open, print, download or show a dialog. With `allow-forms` its code hears that a form is sent;
 * without it there is no such event. `form-action` keeps the form itself in. All that it loads is in its folder.
 */
const POLICY = [
  'sandbox allow-scripts allow-forms', "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:", "media-src 'self' data: blob:",
  "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', woff2: 'font/woff2', mp3: 'audio/mpeg', mp4: 'video/mp4', webm: 'video/webm',
};

type Handlers = { [M in PanelMethod]: (params: PanelParams<M>) => PanelResult<M> | Promise<PanelResult<M>> };

/** The panels of all plugins, on top of the one window. */
export class Panels {
  private readonly panels = new Map<string, Panel>();
  /** Those that show the other mode. */
  private readonly dressed = new Set<string>();
  /** By plugin and version. Each has a process of its own, and keeps nothing on the disk. */
  private readonly sessions = new Map<string, Promise<Session>>();
  private taken: Key[] = [];
  private look: PanelLook | null = null;
  /** The same in the other mode, dark or light. */
  private otherLook: PanelLook | null = null;
  /** Those in which agents try what they made. */
  private readonly tries = new Tries({
    sessionOf: (id, hash) => this.sessionOf(id, hash), addressOf, engine: () => this.engine(),
    looks: () => ({ now: this.look, other: this.otherLook }),
    // Never visible. Without a place in the window the system draws nothing of it, and there is no picture.
    attach: (view) => this.window.contentView.addChildView(view),
    detach: (view) => !this.window.isDestroyed() && this.window.contentView.removeChildView(view),
  });

  constructor(
    private readonly window: BrowserWindow,
    /** Where the engine keeps the plugins that the user agreed to. */
    private readonly folder: string,
    private readonly engine: () => EngineLink | null,
    private readonly tell: (event: PanelEvent) => void,
  ) {
    window.webContents.on('focus', () => {
      for (const one of this.panels.values()) one.gone();
    });
  }

  ask<M extends PanelMethod>(method: M, params: PanelParams<M>): Promise<PanelResult<M>> {
    if (!Object.hasOwn(panelRequests, method)) throw new ProblemError('invalid', `Panels do not know “${method}”.`);
    const checked = panelRequests[method].params.safeParse(params);
    if (!checked.success) throw new ProblemError('invalid', checked.error.issues[0]!.message);
    return Promise.resolve((this.handlers[method] as (params: unknown) => PanelResult<M> | Promise<PanelResult<M>>)(checked.data));
  }

  /** A panel only lives as long as its plugin is on in this version. The window hears of it as of any plugin, and closes its place. */
  keepOnly(pluginId: string, hash: string | null) {
    for (const [id, { from }] of [...this.panels]) if (from.pluginId === pluginId && from.hash !== hash) this.end(id, { code: 'plugin-off', message: hash === null ? 'This plugin was turned off.' : 'Another version of this plugin is in use now.', fix: hash === null ? null : 'Open it again.' });
  }

  try(job: StudioJob, tell: (id: string, did: StudioDid) => void) {
    if (job.do === 'close') return this.tries.close(job.chatId);
    void this.tries.work(job).then((did) => tell(job.id, did));
  }

  /** The menu, for the panel in which the user is. False when there is none. */
  copy = (isCut: boolean) => [...this.panels.values()].some((one) => one.copy(isCut));

  private end(panelId: string, problem: Problem) {
    this.close(panelId);
    this.tell({ type: 'ended', panelId, problem });
  }

  /** The window is loaded again, and knows none of them. */
  closeAll() {
    this.taken = [];
    for (const id of [...this.panels.keys()]) this.close(id);
    this.tries.closeAll();
  }

  private readonly handlers: Handlers = {
    open: async ({ file, about = null, text = null, ...from }) => {
      const { pluginId, hash } = from;
      if (this.panels.size >= MOST_PANELS) throw new ProblemError('invalid', `There are ${MOST_PANELS} panels open.`, 'Close some first.');
      const own = await this.sessionOf(pluginId, hash);
      const panel: Panel = new Panel(own, addressOf(pluginId, file), from, { about, text }, this.engine, {
        takes: (input) => {
          if (!isTaken(this.taken, input)) return false;
          if (input.type === 'keyDown' && !input.isAutoRepeat) {
            panel.gone();
            this.window.webContents.focus(); // First, so that the next key is of the window already.
            this.tell({ type: 'key', panelId: panel.id, ...keyOf(input) });
          }
          return true;
        },
        focused: () => {
          for (const one of this.panels.values()) if (one !== panel) one.gone();
          this.tell({ type: 'focused', panelId: panel.id });
        },
        giveBack: () => this.window.webContents.focus(),
        look: () => this.lookOf(panel.id),
        tell: (event) => this.tell({ ...event, panelId: panel.id, pluginId }),
        ended: (problem) => {
          this.end(panel.id, problem);
          // The engine counts, and turns off one that goes on like this.
          this.engine()?.ask('pluginFailed', { pluginId, hash, message: problem.message }).catch(() => {});
        },
      });
      this.panels.set(panel.id, panel);
      this.window.contentView.addChildView(panel.view);
      return { panelId: panel.id };
    },
    place: ({ panelId, at }) => {
      const zoom = this.window.webContents.getZoomFactor();
      const [x, y] = at ? [Math.round(at.x * zoom), Math.round(at.y * zoom)] : [0, 0];
      this.panel(panelId).place(zoom, at && { x, y, width: Math.round((at.x + at.width) * zoom) - x, height: Math.round((at.y + at.height) * zoom) - y, radius: Math.round((at.radius ?? 0) * zoom) });
      return {};
    },
    focus: ({ panelId }) => {
      const panel = this.panel(panelId);
      for (const one of this.panels.values()) one.gone();
      panel.focus();
      return {};
    },
    keys: ({ taken }) => ((this.taken = taken), {}),
    look: ({ other, ...look }) => {
      this.look = look;
      this.otherLook = other ? { ...look, isDark: !look.isDark, tokens: { ...look.tokens, ...other } } : null;
      for (const [id, one] of this.panels) one.show(this.lookOf(id) ?? look);
      return {};
    },
    dress: ({ panelId, isOther }) => {
      const panel = this.panel(panelId);
      if (isOther) this.dressed.add(panelId);
      else this.dressed.delete(panelId);
      const look = this.lookOf(panelId);
      if (look) panel.show(look);
      return {};
    },
    still: async ({ panelId }) => ({ picture: await this.panel(panelId).still() }),
    close: ({ panelId }) => (this.close(panelId), {}),
  };

  private lookOf = (panelId: string) => (this.dressed.has(panelId) && this.otherLook) || this.look;

  private panel(panelId: string): Panel {
    const one = this.panels.get(panelId);
    if (!one) throw new ProblemError('not-found', 'This panel is not there any more.');
    return one;
  }

  private close(panelId: string) {
    const one = this.panels.get(panelId);
    if (!one) return;
    this.panels.delete(panelId);
    this.dressed.delete(panelId);
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(one.view);
    one.close();
  }

  private sessionOf(pluginId: string, hash: string): Promise<Session> {
    const key = `${pluginId}-${hash}`;
    const known = this.sessions.get(key) ?? this.prepare(key, pluginId, hash);
    this.sessions.set(key, known);
    known.catch(() => this.sessions.delete(key));
    return known;
  }

  private async prepare(key: string, pluginId: string, hash: string): Promise<Session> {
    // Exactly the files that the user agreed to, and from here on out of memory.
    const { files } = await readFolder(join(isPreview(pluginId) ? join(dirname(this.folder), 'previews') : this.folder, pluginId, hash));
    if (hashOf(files) !== hash) throw new ProblemError('not-found', 'The files of this plugin are not the ones that you agreed to.', 'Repair it on its page, or go to another version.');
    const own = session.fromPartition(`panel-${key}`);
    own.protocol.handle(SCHEME, ({ url, method }) => {
      const { host, pathname } = new URL(url);
      const path = decoded(pathname.slice(1));
      const bytes = method === 'GET' && host === pluginId && path !== null ? (kitFile(path) ?? files.get(path)) : undefined;
      if (!bytes) return new Response(null, { status: 404 });
      const type = TYPES[/\.(\w+)$/.exec(path!)?.[1]?.toLowerCase() ?? ''] ?? 'application/octet-stream';
      // Without an origin of its own, a panel loads modules and fonts as if from elsewhere.
      return new Response(new Uint8Array(bytes), { headers: { 'content-type': type, 'content-security-policy': POLICY, 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    });
    const isOwn = (address: string) => /^(data|blob):/.test(address) || (URL.canParse(address) && new URL(address).protocol === `${SCHEME}:` && new URL(address).host === pluginId);
    own.webRequest.onBeforeRequest(({ url }, answer) => answer({ cancel: !isOwn(url) }));
    await own.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' }); // What would still go out finds nobody.
    own.setPermissionRequestHandler((_page, _permission, answer) => answer(false));
    own.setPermissionCheckHandler(() => false);
    own.setDevicePermissionHandler(() => false);
    own.setDisplayMediaRequestHandler(null);
    own.setSpellCheckerEnabled(false);
    own.on('will-download', (event) => event.preventDefault());
    return own;
  }
}

const addressOf = (pluginId: string, file: string) => `${SCHEME}://${pluginId}/${file.split('/').map(encodeURIComponent).join('/')}`;

function decoded(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}
