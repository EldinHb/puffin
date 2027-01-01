import { randomBytes, randomUUID } from 'node:crypto';
import { CALL_BURST, CALLS_A_SECOND, MOST_ASKED, MOST_CALLS, MOST_FOLLOWED, ProblemError, type From, type Params, type Result } from '../../protocol/index.ts';
import { encodedPath, panelType } from '../../system/panel-files.ts';
import type { Window } from '../server.ts';

// Panels of plugins from outside on another device: a frame in the page there, and not a view of the app. That page says
// which of its panels asks, and never who that is: this has it written down, from when the panel was opened. Everything
// of a panel ends with its connection. The design is in docs/remote.md.

const MOST_PANELS = 30;

export interface AroundFarPanels {
  /** Throws unless exactly this version is on and the user chose that it runs on other devices. Gives what reads its files, checked. */
  allowed(pluginId: string, hash: string): () => Promise<Map<string, Buffer>>;
  /** What Puffin adds to the folder of a plugin, in `puffin/`. */
  kit(path: string): Buffer | undefined;
  /** What it asked an agent ends with it. */
  closed(panelId: string): void;
}

/** A file, as the door gives it. */
export interface PanelFile {
  body: Buffer;
  type: string;
  /** Whose panel it is. Only this device gets a page of it. */
  deviceId: string;
}

interface Panel {
  id: string;
  window: Window;
  deviceId: string;
  /** In the address of its files, and gone with the panel. */
  token: string;
  from: From;
  /** Out of memory, and exactly what the user agreed to. */
  files: Map<string, Buffer>;
  /** Questions that wait for their answer. */
  calls: number;
  /** How many it may ask now, and since when that counts. */
  left: number;
  countedAt: number;
  /** What ends each thing that it follows, by `watchId`. Null while it is starting. */
  followed: Map<string, (() => void) | null>;
  isClosed: boolean;
}

const gone = () => new ProblemError('not-found', 'This panel is not there any more.', 'Open it again.');

export class FarPanels {
  private readonly panels = new Map<string, Panel>();
  private readonly tokens = new Map<string, Panel>();
  /** The connections that opened one and are still there. */
  private readonly windows = new Set<Window>();
  /** Being read or read, by plugin and version, so that panels of one share them. Dropped with the last one. */
  private readonly read = new Map<string, Promise<Map<string, Buffer>>>();
  /** How many are being opened now, by the same. */
  private readonly opening = new Map<string, number>();

  constructor(private readonly around: AroundFarPanels) {}

  async open(window: Window, { pluginId, hash, file, projectId, chatId }: Params<'openFarPanel'>): Promise<Result<'openFarPanel'>> {
    const { afar } = window;
    if (!afar) throw new ProblemError('invalid', 'This is for a device that reaches Puffin from afar. On this computer the app draws panels.');
    // Before anything waits, so that nothing is left over when the connection ends meanwhile.
    this.follow(window);
    this.checkRoom(window);
    const key = `${pluginId}/${hash}`;
    this.opening.set(key, (this.opening.get(key) ?? 0) + 1);
    try {
      return this.add(window, afar.deviceId, { pluginId, hash, projectId, chatId }, file, await this.filesOf(pluginId, hash));
    } finally {
      const others = this.opening.get(key)! - 1;
      if (others) this.opening.set(key, others);
      else this.opening.delete(key);
      this.forget(pluginId, hash);
    }
  }

  private add(window: Window, deviceId: string, from: From, file: string, files: Map<string, Buffer>): Result<'openFarPanel'> {
    const { pluginId, hash } = from;
    // Meanwhile it can be turned off, or the connection can be over.
    this.around.allowed(pluginId, hash);
    if (!this.windows.has(window)) throw gone();
    if (!files.has(file) || !isPage(panelType(file))) throw new ProblemError('not-found', 'This plugin has no such page.', 'Its author has to repair this.');
    this.checkRoom(window);
    const panel: Panel = {
      id: randomUUID(), window, deviceId, token: randomBytes(32).toString('base64url'), from,
      files, calls: 0, left: CALL_BURST, countedAt: performance.now(), followed: new Map(), isClosed: false,
    };
    this.panels.set(panel.id, panel);
    this.tokens.set(panel.token, panel);
    return { panelId: panel.id, path: `/panel/${panel.token}/${encodedPath(file)}` };
  }

  /** Only one of this connection. One that is gone is no error. */
  close(window: Window, panelId: string) {
    const panel = this.panels.get(panelId);
    if (panel?.window === window) this.end(panel);
  }

  /** Something about a plugin changed: what may not be drawn any more is gone at once. */
  check() {
    for (const panel of [...this.panels.values()]) if (!this.isAllowed(panel)) this.end(panel);
  }

  /** One question of a panel: `question` is what it asked, and `work` gets who it is. */
  async call<T>(window: Window, panelId: string, question: unknown[], work: (from: From) => Promise<T>): Promise<T> {
    return this.asked(this.panel(window, panelId), question, work);
  }

  /** It follows something with this `watchId`. `start` begins it. */
  async watch(window: Window, panelId: string, watchId: string, question: unknown[], start: (from: From) => Promise<void>): Promise<void> {
    const panel = this.panel(window, panelId);
    await this.asked(panel, question, async (from) => {
      for (const [id, end] of panel.followed) if (end && window.watches.get(id) !== end) panel.followed.delete(id); // It ended by itself, or with `unwatchPlugin`.
      if (panel.followed.size >= MOST_FOLLOWED) throw new ProblemError('busy', 'This plugin follows too much at once.', 'Its author has to repair this.');
      if (panel.followed.has(watchId) || window.watches.has(watchId)) throw new ProblemError('invalid', 'This is followed already.');
      panel.followed.set(watchId, null);
      try {
        await start(from);
      } catch (error) {
        panel.followed.delete(watchId);
        throw error;
      }
      const end = window.watches.get(watchId);
      if (panel.isClosed) end?.();
      else if (end) panel.followed.set(watchId, end);
      else panel.followed.delete(watchId);
    });
  }

  /** The file at this path of the folder of the panel with this token. */
  file(token: string, path: string): PanelFile | null {
    const panel = this.tokens.get(token);
    if (!panel || !this.isAllowed(panel)) return null;
    // By its exact name, so neither "..", nor other capitals, lead to anything.
    const found = this.around.kit(path) ?? panel.files.get(path);
    if (!found) return null;
    const type = panelType(path);
    return { body: isPage(type) ? withScript(found, `/panel/${token}/puffin/far.js`) : found, type, deviceId: panel.deviceId };
  }

  private async asked<T>(panel: Panel, question: unknown[], work: (from: From) => Promise<T>): Promise<T> {
    const now = performance.now();
    panel.left = Math.min(CALL_BURST, panel.left + ((now - panel.countedAt) / 1000) * CALLS_A_SECOND);
    panel.countedAt = now;
    const isTooMany = ++panel.calls > MOST_CALLS || --panel.left < 0;
    try {
      if (isTooMany) throw new ProblemError('busy', 'This plugin asks too much at once.', 'Its author has to repair this.');
      if (JSON.stringify(question).length > MOST_ASKED) throw new ProblemError('invalid', 'This is too much for one question.');
      return await work(panel.from);
    } finally {
      panel.calls--;
      panel.left = Math.max(0, panel.left);
    }
  }

  private panel(window: Window, panelId: string): Panel {
    const panel = this.panels.get(panelId);
    if (panel?.window !== window) throw gone();
    this.around.allowed(panel.from.pluginId, panel.from.hash);
    return panel;
  }

  private isAllowed({ from }: Panel): boolean {
    try {
      this.around.allowed(from.pluginId, from.hash);
      return true;
    } catch (error) {
      if (error instanceof ProblemError) return false;
      throw error;
    }
  }

  private end(panel: Panel) {
    panel.isClosed = true;
    this.panels.delete(panel.id);
    this.tokens.delete(panel.token);
    for (const [id, end] of panel.followed) if (end && panel.window.watches.get(id) === end) end();
    panel.followed.clear();
    this.forget(panel.from.pluginId, panel.from.hash);
    this.around.closed(panel.id);
  }

  /** Keeps nothing in memory for a version that no panel has, and none is about to get. */
  private forget(pluginId: string, hash: string) {
    const key = `${pluginId}/${hash}`;
    if (!this.opening.has(key) && ![...this.panels.values()].some(({ from }) => from.pluginId === pluginId && from.hash === hash)) this.read.delete(key);
  }

  private follow(window: Window) {
    if (this.windows.has(window)) return;
    this.windows.add(window);
    window.onClosed(() => {
      this.windows.delete(window);
      for (const panel of [...this.panels.values()]) if (panel.window === window) this.end(panel);
    });
  }

  private checkRoom(window: Window) {
    const open = [...this.panels.values()].filter((one) => one.window === window).length;
    if (open >= MOST_PANELS) throw new ProblemError('busy', `There are ${MOST_PANELS} panels open.`, 'Close some first.');
  }

  /** Throws unless it may be drawn. */
  private filesOf(pluginId: string, hash: string): Promise<Map<string, Buffer>> {
    const read = this.around.allowed(pluginId, hash);
    const key = `${pluginId}/${hash}`;
    const known = this.read.get(key);
    if (known) return known;
    const files = read();
    this.read.set(key, files);
    files.catch(() => this.read.delete(key));
    return files;
  }
}

const isPage = (type: string) => type.startsWith('text/html');

/**
 * Our script before everything of the plugin, so that it runs first. Nothing of the file stands before it, also nothing
 * that looks like a comment. Behind it the doctype of the file counts for nothing, so one of our own says the same.
 */
function withScript(page: Buffer, source: string): Buffer {
  const text = page.toString('utf8').replace(/^\uFEFF/, '');
  const doctype = /^\s*(?:<!--(?:(?!-->)[^])*-->\s*)*<!doctype\s/i.test(text) ? '<!doctype html>' : '';
  return Buffer.from(`${doctype}<script src="${source}"></script>${text}`);
}
