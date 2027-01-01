import { z } from 'zod';
import type { BrowserMethod, BrowserParams, BrowserReply } from './browser.ts';
import type { EngineMessage, Method, Params, Reply, Stills } from './messages.ts';
import type { Other } from './others.ts';
import type { PanelEvent, PanelMethod, PanelParams, PanelReply } from './panels.ts';
import type { Problem } from './problem.ts';
import type { FarBrowserEvent, PagePicture, PageSize } from './remote.ts';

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
  opens: { chatId: string } | OpensTab | { since: number; until: number } | { /** A page of the settings of Puffin. */ settings: string };
}

/** A tab of a plugin, such as the page of a schedule that cannot start. */
export interface OpensTab {
  pluginId: string;
  tabId: string;
  /** What the tab is about, as the plugin itself names it. */
  about: string;
}

/**
 * Why the window goes without plugins from outside: it crashed twice while it opened, or the user held Shift. "afar": it
 * is not the window of the computer that the engine is on. Their code and looks come from that computer and stay there.
 */
export type Bare = 'crashed' | 'asked' | 'afar';

/** What can be done where this page runs. The interface asks this, and never which system it is on. */
export interface Here {
  /** Null where the engine is on this computer. Else what that Mac is called. */
  mac: string | null;
  /** Keys and sign-ins of plugins can be given. */
  secrets: boolean;
  /** Files of that computer can be shown in its Finder. */
  finder: boolean;
  /** An engine that hangs, and damaged data, can be repaired. */
  repair: boolean;
  /** The page can draw itself larger and smaller. Otherwise the browser does that. */
  zoom: boolean;
  /** The system has a dialog for folders. Else there is `listFolders`, and our own. */
  folderDialog: boolean;
  /** Web pages of the plugin Browser can be shown. */
  browser: boolean;
}

/** Whether the user allows notifications that this page shows by itself. */
export type Allowance = 'allowed' | 'ask' | 'refused';

/** What only a page from another device needs. */
export interface Afar {
  /** Sends a file of this device to the computer of the engine, up to `LARGEST_FILE`. `onProgress` hears how many bytes are on their way. Never throws. */
  upload(file: File, onProgress: (sent: number) => void, stop: AbortSignal): Promise<Reply<'addFile'>>;
  /** Where the page gets a file that was given to the engine, to show it or to keep it. */
  fileAddress(fileId: string): string;
  /** Tries the connection again now. */
  retry(): void;
  /**
   * Shows a page of the Browser tab, as pictures. `draw` gets one at once and another when something changed, but only after what it returned for the
   * one before is settled: resolve when it is on the screen. `refused` hears why there are none, such as that the page is gone. After a break of the
   * connection, or when the app there opens again, it goes on by itself. One at a time for each page: a second one ends the first. What the user does
   * in the page goes with `request`: `inputPage`, `copyInPage`, `readPage`, `givePageFiles`. And `openApp` when the event "app" says that it is closed.
   */
  followPage(pageId: string, size: PageSize, draw: (picture: PagePicture) => unknown, refused: (problem: Problem) => void): Followed;
  /**
   * Puts a panel that `panel('open')` made in this element, as a frame that fills it. `name` is what a screen reader calls it. There it stays until
   * it is closed, also behind another tab: a frame that moves in the page loads again. `place` only says whether it shows.
   */
  holdPanel(panelId: string, element: HTMLElement, name: string): void;
  /** The device that this page is, as the engine knows it. */
  readonly deviceId: string;
  /** The page is in the Puffin app on another Mac, and not in a browser. */
  readonly isInApp: boolean;
  /** Null when this browser has none. */
  notifications: { state(): Allowance; /** Only after a click. */ ask(): Promise<Allowance> } | null;
}

/** A page that shows here. */
export interface Followed {
  resize(size: PageSize): void;
  /** When it goes out of view. */
  end(): void;
}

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
   * With "afar" what the engine says stays as it is, so that the user can still turn plugins on and off and agents keep
   * them: the interface draws nothing of one, and says why where it would be.
   */
  readonly bare: Bare | null;
  readonly here: Here;
  /** Null in the window on the computer of the engine. */
  readonly afar: Afar | null;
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
  /** Shows the system's dialog for files to send along. Their full paths, or from afar the files themselves; empty when the user cancels. */
  chooseFiles(): Promise<(string | File)[]>;
  /** The full path of a file that was dropped or pasted. Empty when it has none, such as a picture that was copied from a page. */
  pathOf(file: File): string;
  /** Up to 12 pictures from the `video` of `addFile`, made in a sealed page without network. Never throws; no pictures when it cannot be read. Can take 20 seconds. */
  stillsOf(video: string, fileId?: string): Promise<Stills>;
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
  /** Asks something of the browser, which is in the app. Never throws. `src/protocol/browser.ts` has what there is. From afar `place`, `focus` and `keys` do nothing: use `afar.followPage`. */
  browse<M extends BrowserMethod>(method: M, params: BrowserParams<M>): Promise<BrowserReply<M>>;
  /**
   * What changes in the browser. Call it once, and then ask for `pages`. From afar ask for them after each event "app" that says that the app is open there: it comes
   * at the start, after each break of the connection, and when the app opens or closes. The events that only `FarBrowserEvent` has come only from afar.
   */
  onBrowser(listener: (event: FarBrowserEvent) => void): void;
  /** Asks something about the panels of plugins, which are in the app. Never throws. `src/protocol/panels.ts` has what there is. */
  panel<M extends PanelMethod>(method: M, params: PanelParams<M>): Promise<PanelReply<M>>;
  /** What happens to panels. Call it once. */
  onPanel(listener: (event: PanelEvent) => void): void;
  /** Ends an engine that hangs and starts a new one. Does nothing while the engine answers. */
  restartEngine(): Promise<void>;
  /**
   * The Puffins on other Macs that the user added, by name: now, and again after each change, also when a window of one opens or closes. Call it once.
   *
   * For the window on this Mac alone: what the page of another Mac asks here is refused, and it hears of none. So offer all of this only where `here.mac` is null.
   * Each opens in a window of its own, with the page that the other Puffin serves. Pairing is on that page too, so here is only a field for the link, and a list.
   * The menu “Window” has “Connect to Another Puffin…”. It brings this window to the front and sends the command `connect-other` to `onMenu`: open the dialog
   * for it. The commands of the palette, such as “Open Greenhouse Mac”, call `openOther`.
   */
  others(listener: (others: Other[]) => void): void;
  /**
   * Adds what the user pasted, a link of “Add a device” or only an address, and opens its window. That window then asks for the name of this Mac and connects, or says
   * that the Mac does not answer. One that is in the list already comes to the front. Refused with "invalid" and what to say under the field. Never throws.
   * Do not keep what was pasted: it has a code in it. One that was never connected goes from the list when its window closes: its `usedAt` is null until then.
   */
  addOther(link: string): Promise<{ ok: true; value: Other } | { ok: false; problem: Problem }>;
  /** Opens its window, or brings it to the front. */
  openOther(id: string): Promise<WentWell>;
  /** For this Mac only. Refused with "invalid" when another one has the name. Until the user does this, it has the name that the other Mac gives itself. */
  renameOther(id: string, name: string): Promise<WentWell>;
  /**
   * Closes its window, clears all that this Mac kept of it, and takes this Mac from the devices there. Ask the user first. `isSignedOff` is false when the other Mac did
   * not confirm it: it can still have this Mac in its list then, and the user can remove it there. Takes 5 seconds at most.
   */
  forgetOther(id: string): Promise<{ ok: true; isSignedOff: boolean } | { ok: false; problem: Problem }>;
  /** With the problem "data-damaged": keeps the damaged file under another name and saves the chats that can be read. */
  startFresh(): Promise<FreshStartReply>;
}
