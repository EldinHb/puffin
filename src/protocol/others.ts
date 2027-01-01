import { z } from 'zod';
import { DeviceName } from './remote.ts';

// Puffins on other Macs that the app on this one opens, each in a window of its own. That window shows the page which the
// other Puffin serves, so the two can be of different versions. The design is in docs/remote.md.

/** One that the user added. */
export const Other = z.object({
  id: z.string().min(1),
  /** What that Mac is called there, until the user gives another name. No two have the same. */
  name: z.string().min(1),
  /** Such as "https://mac.example.ts.net". */
  address: z.string(),
  /** When it was last used. Null when this Mac was never signed in there: then it goes from the list when its window closes, unless nobody knows whether that Mac added this one. */
  usedAt: z.number().nullable(),
  /** It has a window now. */
  isOpen: z.boolean(),
});
export type Other = z.infer<typeof Other>;

export const OtherName = DeviceName;

/**
 * What the app gives the page of another Puffin, as `window.puffinApp`: only what a page cannot do itself. That page can be older or newer than this app. So
 * nothing here ever changes its meaning or goes away, and a page that wants something newer looks whether it is there. Each of these can be asked by a
 * page that means harm, and is checked in the app.
 */
export interface InApp {
  /** What the user calls the Mac that this window is on. The page pairs with it, as the kind "app". */
  readonly name: string;
  /** One notification of the system, in place of the last one of this window. The app puts the name of the other Mac before it. Null takes it away. */
  notify(notice: { title: string; text: string } | null): void;
  /** What became of the last one. Before "clicked" the window came to the front. Call it once. */
  onNotice(listener: (what: 'shown' | 'failed' | 'clicked') => void): void;
  /** The user chose a command in the menu bar while this window was in front. Call it once. */
  onMenu(listener: (commandId: string) => void): void;
  /** Opens an http, https or mailto address in the browser of the user on this Mac. Only after a click or key, and one for each. */
  openLink(address: string): Promise<void>;
  /** Draws the page larger or smaller. 1 is the actual size. */
  zoom(factor: number): void;
  /** This Mac was asleep. Call it once. */
  onAwake(listener: () => void): void;
}

/** Why the window of another Mac shows a page of the app itself. */
export type AwayState =
  /** Nobody answered yet, and it did not take long. */
  | 'looking'
  | 'away'
  /** What answers there cannot prove that it is that Mac. */
  | 'certificate'
  /** Something answers that is no Puffin. */
  | 'stranger'
  /** Its page crashed again and again. */
  | 'failing';
