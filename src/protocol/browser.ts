import { z } from 'zod';
import { Problem } from './problem.ts';
import type { Pointed } from './records.ts';

// The browser lives in the app and not in the engine: a page is a view on the user's screen. So the
// window asks the app for it, with `window.puffin.browse`, in the same way as it asks the engine.

const id = z.string().min(1).max(200);

/** Where a page comes from, from far to near. A page never reaches anything nearer than itself. */
export const Reach = z.enum(['internet', 'network', 'computer']);
export type Reach = z.infer<typeof Reach>;

/** Something that Puffin did not let happen. */
export const Refused = z.object({
  id,
  /** One or two sentences, with names that come from the page in them. Show it as plain text. */
  text: z.string(),
  /** What the button says with which the user does it after all, with `allow`. Null when that cannot be. */
  allow: z.string().nullable(),
});
export type Refused = z.infer<typeof Refused>;

export const Page = z.object({
  id,
  projectId: id,
  /** The chat that it belongs to. Without one it is of the user alone. */
  chatId: id.nullable(),
  /** Empty for a page where nothing was opened yet. */
  address: z.string(),
  /** Written by the page. */
  title: z.string(),
  reach: Reach,
  isLoading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  /** The page can hold a sign-in of the user: it has cookies there, and they clicked or typed there themselves. */
  isSignedIn: z.boolean(),
  /** The page waits for an answer to this, and does nothing else until then. `answer` gives it. */
  dialog: z.object({ /** "leave": it says that something there is not saved. Yes leaves it. */ kind: z.enum(['alert', 'confirm', 'leave']), /** Written by the page. Empty for "leave". */ text: z.string() }).nullable(),
  /** The user chooses an element with the mouse, and their click does nothing in the page. */
  isPointing: z.boolean(),
  /** The last one. Gone when the user goes elsewhere, or with `dismiss`. */
  refused: Refused.nullable(),
  /** Why there is no page to see. Show this in its place. */
  problem: Problem.nullable(),
});
export type Page = z.infer<typeof Page>;

const page = z.strictObject({ pageId: id });
const nothing = z.object({});

/** What the window can ask of the app about the browser. */
export const browserRequests = {
  /** All that are there, for a window that was loaded again. */
  pages: { params: z.strictObject({}), result: z.object({ pages: z.array(Page) }) },
  /** A new page, which is not on the screen before `place`. Without an address it is empty. */
  open: { params: z.strictObject({ projectId: id, chatId: id.nullable(), address: z.string().max(100_000).optional() }), result: z.object({ page: Page }) },
  /** What the user typed or chose: an address, with or without `https://`. */
  go: { params: page.extend({ address: z.string().max(100_000) }), result: nothing },
  step: { params: page.extend({ to: z.enum(['back', 'forward', 'reload', 'stop']) }), result: nothing },
  /** Without asking the page. */
  close: { params: page, result: nothing },
  /**
   * Where it is in the window, in the pixels of the page of the window, or null to take it away. It lies
   * on top of everything there. Out of sight it goes on.
   */
  place: { params: page.extend({ at: z.strictObject({ x: z.number(), y: z.number(), width: z.number().min(0), height: z.number().min(0) }).nullable() }), result: nothing },
  /** Gives it the keyboard. */
  focus: { params: page, result: nothing },
  /** A picture of what it shows now, as a `data:` address, to put in its place while something floats there. Null when there is nothing. */
  still: { params: page, result: z.object({ picture: z.string().nullable() }) },
  /** Lets the user choose an element, once: `pointed` says which. Escape in the page ends it too. */
  point: { params: page.extend({ isOn: z.boolean() }), result: nothing },
  /** To `page.dialog`. */
  answer: { params: page.extend({ isYes: z.boolean() }), result: nothing },
  /** The user does what was refused, after all. */
  allow: { params: page.extend({ refusedId: id }), result: nothing },
  dismiss: { params: page, result: nothing },
  /** Everything that the browser of this project keeps: sign-ins, storage and files. Its pages load again. */
  forget: { params: z.strictObject({ projectId: id }), result: nothing },
} satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

export type BrowserMethod = keyof typeof browserRequests;
export type BrowserParams<M extends BrowserMethod> = z.input<(typeof browserRequests)[M]['params']>;
export type BrowserResult<M extends BrowserMethod> = z.output<(typeof browserRequests)[M]['result']>;

/** As `Reply` of the engine. */
export type BrowserReply<M extends BrowserMethod> = { ok: true; value: BrowserResult<M> } | { ok: false; problem: Problem };

/** In the pixels of the page, from the top left of its view. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserEvent =
  /** Something of it is different. */
  | { type: 'page'; page: Page }
  /** A page opened another one, after a click of the user. Give it a tab beside that one. */
  | { type: 'opened'; page: Page; from: string }
  /**
   * The user chose an element. `still` is the page at that moment, with everything in it: only for the screen. `pointed`
   * goes with the message, after `whereIs` of the plugin `browser` turned `file` into its `source`.
   */
  | { type: 'pointed'; pageId: string; still: string | null; box: Box; pointed: Pointed; written: { file: string; line: number } | null }
  | { type: 'closed'; pageId: string };
