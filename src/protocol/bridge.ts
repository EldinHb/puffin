import type { EngineMessage, Method, Params, Reply } from './messages.ts';
import type { Problem } from './problem.ts';

/** What the window hears: the engine's messages, and that the connection is gone. It is restored by itself. */
export type BridgeEvent = Exclude<EngineMessage, { type: 'reply' }> | { type: 'offline'; problem: Problem | null };

/** All the window can reach outside its own page. The preload puts it on `window.puffin`. */
export interface Bridge {
  /** Connects to the engine. Call it once, when the page starts. */
  listen(listener: (event: BridgeEvent) => void): void;
  /** Never throws. The changes a request makes arrive before its reply does. */
  request<M extends Method>(method: M, params: Params<M>): Promise<Reply<M>>;
  /** Shows the system's folder dialog. Null when the user cancels. */
  chooseFolder(): Promise<string | null>;
  /** Opens an http, https or mailto address in the user's browser or mail program. Call it only after a click. */
  openLink(address: string): Promise<void>;
  /** Draws the page larger or smaller. 1 is the actual size. */
  zoom(factor: number): void;
  /** Tells which command the user chose in the menu bar. */
  onMenu(listener: (commandId: string) => void): void;
}
