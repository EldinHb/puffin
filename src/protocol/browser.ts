import { z } from 'zod';
import { Problem } from './problem.ts';
import { Pointed } from './records.ts';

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
  /** It does not respond for some seconds, because its own code keeps it busy. `step` with "reload" or "stop" ends that code first, and so does going elsewhere. */
  isHanging: z.boolean(),
  /** The user chooses an element with the mouse, and their click does nothing in the page. */
  isPointing: z.boolean(),
  /** The agent of its chat uses it in this turn, or did until the user took it over by a click or a key. `giveBack` lets it go on, and so does the next message. */
  agent: z.enum(['uses', 'taken']).nullable(),
  /** The last one. Gone when the user goes elsewhere, or with `dismiss`; then the one before it takes its place. */
  refused: Refused.nullable(),
  /** Those before it that the user did not answer yet, the newest first. Show them too. */
  alsoRefused: z.array(Refused),
  /** Why there is no page to see. Show this in its place. */
  problem: Problem.nullable(),
});
export type Page = z.infer<typeof Page>;

/** Exactly with these held. Capitals make no difference in `key`, which is as in the `KeyboardEvent` of a page. */
export const Key = z.strictObject({ key: z.string().min(1).max(40), /** The place on the keyboard, such as "KeyB". With Option a Mac makes another character of a key, so then this counts too. */ code: z.string().min(1).max(40).optional(), shift: z.boolean(), control: z.boolean(), option: z.boolean(), command: z.boolean() });
export type Key = z.infer<typeof Key>;

const page = z.strictObject({ pageId: id });
const nothing = z.object({});

/** What the window can ask of the app about the browser. */
export const browserRequests = {
  /** All that are there, for a window that was loaded again. */
  pages: { params: z.strictObject({}), result: z.object({ pages: z.array(Page) }) },
  /**
   * A new page, which is not on the screen before `place`. Without an address it is empty. `instead` is the page of before a restart that a tab was about: when
   * another device of the user brought that one back already, this gives the same page, and not one more.
   */
  open: { params: z.strictObject({ projectId: id, chatId: id.nullable(), address: z.string().max(100_000).optional(), instead: id.optional() }), result: z.object({ page: Page }) },
  /** What the user typed or chose: an address, with or without `https://`. */
  go: { params: page.extend({ address: z.string().max(100_000) }), result: nothing },
  step: { params: page.extend({ to: z.enum(['back', 'forward', 'reload', 'stop']) }), result: nothing },
  /** Without asking the page. */
  close: { params: page, result: nothing },
  /**
   * Where it is in the window, in the pixels of the page of the window, or null to take it away. It lies
   * on top of everything there. Out of sight it goes on. `radius` makes its corners round, also in those pixels; without it they are square.
   */
  place: { params: page.extend({ at: z.strictObject({ x: z.number(), y: z.number(), width: z.number().min(0), height: z.number().min(0), radius: z.number().min(0).max(200).optional() }).nullable() }), result: nothing },
  /** Gives it the keyboard. */
  focus: { params: page, result: nothing },
  /**
   * The keys that are of the window, also while a page has the keyboard. They take the place of the ones before, for all
   * pages. A page does not see them: the window gets the keyboard back, and then the event `key`. None after the window was loaded again.
   */
  keys: { params: z.strictObject({ taken: z.array(Key).max(100) }), result: nothing },
  /** A picture of what it shows now, as a `data:` address, to put in its place while something floats there. Null when there is nothing. */
  still: { params: page, result: z.object({ picture: z.string().nullable() }) },
  /** Lets the user choose an element, once: `pointed` says which. Escape in the page ends it too. */
  point: { params: page.extend({ isOn: z.boolean() }), result: nothing },
  /** The user takes the page over from the agent. A click or key in it does the same. */
  takeOver: { params: page, result: nothing },
  /** The agent may use it again, after the user took it over. */
  giveBack: { params: page, result: nothing },
  /** To `page.dialog`. */
  answer: { params: page.extend({ isYes: z.boolean() }), result: nothing },
  /** The user does what was refused, after all. The others are gone with it, because the page is loaded again or goes elsewhere. */
  allow: { params: page.extend({ refusedId: id }), result: nothing },
  /** Without `refusedId` the last one. */
  dismiss: { params: page.extend({ refusedId: id.optional() }), result: nothing },
  /** Everything that the browser of this project keeps: sign-ins, storage and files. Its pages load again. */
  forget: { params: z.strictObject({ projectId: id }), result: nothing },
} satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

export type BrowserMethod = keyof typeof browserRequests;
export type BrowserParams<M extends BrowserMethod> = z.input<(typeof browserRequests)[M]['params']>;
export type BrowserResult<M extends BrowserMethod> = z.output<(typeof browserRequests)[M]['result']>;

/** As `Reply` of the engine. */
export type BrowserReply<M extends BrowserMethod> = { ok: true; value: BrowserResult<M> } | { ok: false; problem: Problem };

/** In the pixels of the page, from the top left of its view. */
export const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
export type Box = z.infer<typeof Box>;

export const BrowserEvent = z.discriminatedUnion('type', [
  /** Something of it is different. It can be a page that you did not know, which was opened on another device: then it needs no tab here. */
  z.object({ type: z.literal('page'), page: Page }),
  /** A page opened another one, after a click of the user: give it a tab beside that one. Null when the agent of its chat opened it: give it a tab beside the chat, without the focus. */
  z.object({ type: z.literal('opened'), page: Page, from: id.nullable() }),
  /**
   * The user chose an element. `still` is the page at that moment, with everything in it: only for the screen. `pointed`
   * goes with the message, after `whereIs` of the plugin `browser` turned `file` into its `source`.
   */
  z.object({ type: z.literal('pointed'), pageId: id, still: z.string().nullable(), box: Box, pointed: Pointed, written: z.object({ file: z.string(), line: z.number() }).nullable() }),
  /** The user clicked in it, so it has the keyboard. Not for a click of the agent, or from another device. */
  z.object({ type: z.literal('focused'), pageId: id }),
  /** The user pressed one of `keys` there. The window has the keyboard by now. */
  z.object({ type: z.literal('key'), pageId: id, ...Key.shape, code: z.string() }),
  z.object({ type: z.literal('closed'), pageId: id }),
]);
export type BrowserEvent = z.infer<typeof BrowserEvent>;

// What the engine and the app say to each other about the browser of an agent: the topic `work` of the plugin
// `browser`, which the app follows, and its call `did`. The engine asks the user, and the app only does what `may` says.

/** By host, with its port when that is not the usual one. `signedIn`: also when the user is signed in there. */
export const Allowed = z.array(z.object({ site: z.string(), signedIn: z.boolean() }));

export const BrowserJob = z.discriminatedUnion('do', [
  z.object({ do: z.literal('open'), address: z.string() }),
  z.object({ do: z.literal('read'), from: z.number() }),
  z.object({ do: z.literal('click'), number: z.number() }),
  z.object({ do: z.literal('type'), number: z.number(), text: z.string(), enter: z.boolean() }),
  z.object({ do: z.literal('picture'), number: z.number().nullable() }),
  z.object({ do: z.literal('errors'), /** Null for only errors, which is possible everywhere. */ all: z.object({ filter: z.string() }).nullable() }),
  /** Without a number the list, which `filter` is for. */
  z.object({ do: z.literal('requests'), number: z.number().nullable(), filter: z.string() }),
  /** One of the two is there. */
  z.object({ do: z.literal('styles'), number: z.number().nullable(), selector: z.string().nullable() }),
  z.object({ do: z.literal('script'), code: z.string(), seconds: z.number() }),
  z.object({ do: z.literal('wait'), text: z.string(), isGone: z.boolean(), seconds: z.number() }),
]);
export type BrowserJob = z.infer<typeof BrowserJob>;

export const May = z.object({
  look: Allowed,
  act: Allowed,
  /** On all other sites where the user is not signed in. */
  others: z.enum(['none', 'look', 'act']),
  /** Own servers, where it may see how the page works: all of the console, requests and styles. */
  debug: z.array(z.string()),
  /** Own servers where it may run this script. */
  script: z.array(z.string()),
  /** Its commands have no network of their own. Then what it builds or runs in a page is no way out either. */
  isInSandbox: z.boolean(),
});
export type May = z.infer<typeof May>;

export const PageWork = z.discriminatedUnion('type', [
  /** `round` is another one after each message of the user. */
  z.object({ type: z.literal('job'), id: z.string(), projectId: z.string(), chatId: z.string(), round: z.string(), job: BrowserJob, may: May }),
  z.object({ type: z.literal('cancel'), id: z.string() }),
  /** The turn of this chat is over. */
  z.object({ type: z.literal('over'), chatId: z.string() }),
]);
export type PageWork = z.infer<typeof PageWork>;

/** A place that the agent may not be without a yes. */
export const Wanted = z.object({ what: z.enum(['look', 'act', 'debug', 'script']), address: z.string(), site: z.string(), reach: Reach, isSignedIn: z.boolean() });
export type Wanted = z.infer<typeof Wanted>;

export const Did = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('done'),
    /** In the words of Puffin. */
    said: z.array(z.string()),
    /** In the words of the page. */
    page: z.string(),
    /** For the step: what it was about. From the page too. */
    about: z.string().nullable(),
    /** For the step. */
    small: z.string().nullable(),
    /** For the agent. */
    picture: z.string().nullable(),
    /** The page wanted to go there, and did not. */
    leads: Wanted.nullable(),
  }),
  /** Nothing was done: first this has to be allowed. */
  z.object({ type: z.literal('wants'), wanted: Wanted }),
  z.object({ type: z.literal('taken') }),
  z.object({ type: z.literal('failed'), message: z.string() }),
]);
export type Did = z.infer<typeof Did>;
