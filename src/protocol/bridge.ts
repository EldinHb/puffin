import { z } from 'zod';
import type { BrowserEvent, BrowserMethod, BrowserParams, BrowserReply } from './browser.ts';
import type { EngineMessage, Method, Params, Reply, Stills } from './messages.ts';
import type { PanelEvent, PanelMethod, PanelParams, PanelReply } from './panels.ts';
import type { Problem } from './problem.ts';

/** What the window hears besides the engine's messages. */
export type BridgeEvent =
  | Exclude<EngineMessage, { type: 'reply' | 'pong' }>
  /** The connection is gone. It is restored by itself, except when the problem is "data-damaged". */
  | { type: 'offline'; problem: Problem | null }
  /** The engine gives no sign of life ("engine-hangs"), or null when it does again. The connection stays. */
  | { type: 'stuck'; problem: Problem | null };

/** What came out of starting with a new database. */
export const FreshStart = z.object({
  /** How many chats could be saved. */
  chats: z.number(),
  /** False when something could not be read. */
  isComplete: z.boolean(),
  /** Where the damaged file is now. */
  keptAs: z.string(),
});
export type FreshStart = z.infer<typeof FreshStart>;
export type FreshStartReply = { ok: true; value: FreshStart } | { ok: false; problem: Problem };

/** One notification of the system. It can appear on a locked screen, so it holds no code, commands or keys. */
export interface Notice {
  title: string;
  text: string;
  /** What a click opens. With `since` it is the Inbox, at what was done in that time, or at what waits when that is no time at all. */
  opens: { chatId: string } | OpensTab | { since: number; until: number };
}

/** A tab of a plugin, such as the page of a schedule that cannot start. */
export interface OpensTab {
  pluginId: string;
  tabId: string;
  /** What the tab is about, as the plugin itself names it. */
  about: string;
}

/** Why the window goes without plugins from outside: it crashed twice while it opened, or the user held Shift. */
export type Bare = 'crashed' | 'asked';

/** What the window hears from the system. */
export type SystemEvent =
  /** Whether the user can be looking at the window. */
  | { type: 'front'; isFront: boolean }
  /** The computer was asleep, so timers are late. */
  | { type: 'awake' }
  | { type: 'notice-clicked'; opens: Notice['opens'] }
  /** Whether the system showed the last notification. It does not when the user or the system does not allow it. */
  | { type: 'notice-shown'; isShown: boolean };

export type WentWell = { ok: true } | { ok: false; problem: Problem };

/** All the window can reach outside its own page. The preload puts it on `window.puffin`. */
export interface Bridge {
  /**
   * Null as usual. Otherwise every plugin from outside is off in all that the engine says here, with the reason as its
   * `problem`. Say so, and draw nothing of one that was kept from last time. It stays until Puffin is opened again.
   */
  readonly bare: Bare | null;
  /** Connects to the engine. Call it once, when the page starts. */
  listen(listener: (event: BridgeEvent) => void): void;
  /** Never throws. The changes a request makes arrive before its reply does. */
  request<M extends Method>(method: M, params: Params<M>): Promise<Reply<M>>;
  /**
   * Keeps a key for one of `manifest.keys`, encrypted, and never gives it back. `hash` is the version whose sites the user
   * has in view: with another one it is refused. Never throws.
   */
  setPluginKey(given: { pluginId: string; keyId: string; hash: string; key: string }): Promise<WentWell>;
  /**
   * Opens the user's browser to sign in to one of `manifest.accounts`. `hash` is the version that the user has in view. "ok" says
   * that the browser is open; how it went is in `outside.accounts`. One at a time. Never throws.
   */
  signIn(given: { pluginId: string; accountId: string; hash: string }): Promise<WentWell>;
  /** When the browser could not come back: the address where it ended, as the user pasted it. */
  signInWith(address: string): Promise<WentWell>;
  /** Ends the one that goes on. */
  cancelSignIn(): Promise<WentWell>;
  /** Shows the system's folder dialog. Null when the user cancels. */
  chooseFolder(): Promise<string | null>;
  /** Shows the system's dialog for files to send along. Their full paths; empty when the user cancels. */
  chooseFiles(): Promise<string[]>;
  /** The full path of a file that was dropped or pasted. Empty when it has none, such as a picture that was copied from a page. */
  pathOf(file: File): string;
  /** Up to 12 pictures from the `video` of `addFile`, made in a sealed page without network. Never throws; no pictures when it cannot be read. Can take 20 seconds. */
  stillsOf(video: string): Promise<Stills>;
  /** Shows a file of a message as the Finder does with the space bar: the system draws it, never the window. False when the file is gone. */
  previewFile(fileId: string): Promise<boolean>;
  /** Opens an http, https or mailto address in the user's browser or mail program. Call it only after a click. */
  openLink(address: string): Promise<void>;
  /** Shows a file or folder in the Finder, such as the `place` of something that is kept. Nothing happens when it is not there. */
  showInFinder(path: string): Promise<void>;
  /** Draws the page larger or smaller. 1 is the actual size. */
  zoom(factor: number): void;
  /** Tells which command the user chose in the menu bar. */
  onMenu(listener: (commandId: string) => void): void;
  /** Shows a notification of the system, in the place of the one before. Null takes it away. */
  notify(notice: Notice | null): void;
  /** Whether Puffin opens, without a window, when the user logs in. Null when it cannot, such as from `npm start`: then do not offer it. */
  opensAtLogin(): Promise<boolean | null>;
  /** Only after the user chose it. Returns what the system made of it. */
  setOpensAtLogin(isOn: boolean): Promise<boolean | null>;
  /** Starts with whether the window is in front. Call it once. */
  onSystem(listener: (event: SystemEvent) => void): void;
  /** Asks something of the browser, which is in the app. Never throws. `src/protocol/browser.ts` has what there is. */
  browse<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserReply<M>>;
  /** What changes in the browser. Call it once, and then ask for `pages`. */
  onBrowser(listener: (event: BrowserEvent) => void): void;
  /** Asks something about the panels of plugins, which are in the app. Never throws. `src/protocol/panels.ts` has what there is. */
  panel<M extends PanelMethod>(method: M, params: PanelParams<M>): Promise<PanelReply<M>>;
  /** What happens to panels. Call it once. */
  onPanel(listener: (event: PanelEvent) => void): void;
  /** Ends an engine that hangs and starts a new one. Does nothing while the engine answers. */
  restartEngine(): Promise<void>;
  /** With the problem "data-damaged": keeps the damaged file under another name and saves the chats that can be read. */
  startFresh(): Promise<FreshStartReply>;
}
