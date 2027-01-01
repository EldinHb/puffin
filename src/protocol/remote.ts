import { z } from 'zod';
import { browserRequests, BrowserEvent, type BrowserMethod } from './browser.ts';
import type { Reply } from './messages.ts';
import { Problem } from './problem.ts';
import { Attachment } from './records.ts';

// Using Puffin from another device: a browser, or the app on another Mac. The engine listens only on its own computer,
// and Tailscale brings what comes from the user's own devices there. The design is in docs/remote.md.

/** What a device is, by its own word. Only to show the right picture beside it. */
export const DeviceKind = z.enum(['browser', 'app', 'other']);
export type DeviceKind = z.infer<typeof DeviceKind>;

export const Device = z.object({
  id: z.string().min(1),
  name: z.string(),
  kind: DeviceKind,
  pairedAt: z.number(),
  /** When it was last connected. Null when it never was. While it `isConnected`, that is when it came. */
  lastSeenAt: z.number().nullable(),
  isConnected: z.boolean(),
});
export type Device = z.infer<typeof Device>;

/** Why nobody can come from afar, although the user wants it. */
export const RemoteProblem = z.object({
  code: z.enum([
    'not-installed', // Tailscale is not on this computer
    'not-running', // it is closed, turned off or just starting
    'signed-out',
    'not-approved', // an admin of the network has to let this computer in
    'https-off', // the network gives no certificates; `link` leads to where that is turned on
    'dns-off', // the network gives no names (MagicDNS)
    'port-in-use', // the user has something of their own on every port that Puffin would take
    'open-to-all', // the address of Puffin was opened to the whole internet with Funnel
    'not-undone', // it is off, and the setting that Puffin made in Tailscale is still there; it goes as soon as Tailscale answers
    'other',
  ]),
  message: z.string(),
  fix: z.string().nullable(),
  /** A page where the user can solve it. */
  link: z.string().nullable(),
});
export type RemoteProblem = z.infer<typeof RemoteProblem>;

export const RemoteState = z.object({
  /** What the user chose. */
  isOn: z.boolean(),
  /** "problem" ends by itself when what is wrong is over: Puffin keeps looking. */
  state: z.enum(['off', 'starting', 'on', 'problem']),
  /** Such as "https://mac.example.ts.net". Only when it is "on". */
  address: z.string().nullable(),
  problem: RemoteProblem.nullable(),
  /** Until when the code of `startPairing` counts. Null when there is none: it was used, cancelled, too old, or tried wrong too often. */
  pairingEndsAt: z.number().nullable(),
  /** In the order in which they were paired. */
  devices: z.array(Device),
  /** The ports of this computer that a device opened with `openLocal` and that can be reached now, from low to high. `closeLocal` ends one. */
  localPorts: z.array(z.number()),
});
export type RemoteState = z.infer<typeof RemoteState>;

export const REMOTE_OFF: RemoteState = { isOn: false, state: 'off', address: null, problem: null, pairingEndsAt: null, devices: [], localPorts: [] };

/** The name that the user gives a device. No two have the same. */
export const DeviceName = z.string().trim().min(1, 'A device needs a name.').max(40, 'A name has at most 40 characters.');

/** Of a new folder. */
export const FolderName = z.string().trim().min(1, 'A folder needs a name.').max(100, 'A name has at most 100 characters.').regex(/^[^./:\\\p{C}][^/:\\\p{C}]*$/u, 'A name cannot begin with a dot, or have a slash or a colon in it.');

/** For who chooses a folder of the computer that the engine is on. */
export const Folders = z.object({
  /** The folder that this is about, as a whole path. */
  path: z.string(),
  /** Null at the top. */
  parent: z.string().nullable(),
  /** By name, without hidden ones. A link to a folder is one too. */
  folders: z.array(z.object({ name: z.string(), path: z.string(), /** The top of a git repository. False when Puffin cannot look in it. */ isRepository: z.boolean() })),
});
export type Folders = z.infer<typeof Folders>;

// ---- Over HTTP, for a client from afar ----

/**
 * Every answer but a page or a file is JSON, in the form of a `Reply`. A client signs in with what `pair` gave: a page by
 * its cookie, which it does not see, and any other client with `Authorization: Bearer <token>`.
 */
export const REMOTE_PATHS = {
  /** POST a `PairRequest` as `application/json`. Gives a `Paired`. Refused with "wrong-code", "too-many", or "invalid" when another device has the name: then the code still counts. */
  pair: '/pair',
  /** GET who this device is, as `Me`. Status 401 and the code "not-paired" when it is not paired (any more). A page cannot see why a WebSocket was refused, so it asks here. DELETE: the device removes itself, as with `removeDevice`, and the answer is `SignedOff`. */
  me: '/me',
  /** The WebSocket. One message of the protocol in each text frame. The first is `Hello`, without a key before it. */
  socket: '/socket',
  /**
   * GET `/files/<fileId>`: the file itself, also in parts (`Range`). POST: adds one, with its bytes as the body, `application/octet-stream` as
   * its type and its name in `FILE_NAME_HEADER`. Gives the same as `addFile`, and can be as large as `LARGEST_FILE`.
   */
  files: '/files',
  /** GET `/panel/<token>/<file>`: a file of a panel of a plugin, with the path that `openFarPanel` gave. The token lets it in, and a page needs the cookie too. */
  panels: '/panel',
} as const;

/**
 * A page has more than its cookie: the `proof` that it got when it paired. A browser sends a cookie to every port of a computer, so to all that the user
 * serves there, and never the proof, because the page keeps that in the storage of its own address. It goes in this header, with `/me` and each file that is
 * sent, and to the WebSocket as the second name after `SOCKET_NAME`: `new WebSocket(address, [SOCKET_NAME, proof])`. Without it `/me` says who this is and
 * a file can be read, but nothing else goes. A wrong one is refused with "not-paired" everywhere.
 */
export const PROOF_HEADER = 'x-puffin-proof';
export const SOCKET_NAME = 'puffin';

/** Has `encodeURIComponent(name)`. */
export const FILE_NAME_HEADER = 'x-file-name';

/** How the part of the pairing link behind the `#` begins. The code comes after it. A browser never sends that part. */
export const PAIR_FRAGMENT = 'pair=';

export const PairRequest = z.strictObject({
  /** Ten letters and digits. Capitals, spaces and dashes do not matter, and an O counts as 0 and an I or L as 1. */
  code: z.string().min(1).max(100),
  name: DeviceName,
  kind: DeviceKind,
  /** For a client that is no page: the token comes in the answer, and there is no cookie. */
  wantsToken: z.boolean().default(false),
});
export type PairRequest = z.input<typeof PairRequest>;

export const Paired = z.object({ deviceId: z.string(), name: z.string(), /** Null for a page. Nobody can ask for it again: keep it in the safe of the system. */ token: z.string().nullable(), /** For a page alone: see `PROOF_HEADER`. */ proof: z.string().nullable() });
export type Paired = z.infer<typeof Paired>;

export const Me = z.object({ deviceId: z.string(), name: z.string(), /** What the user calls the computer that the engine is on. Before pairing there is only the address. */ computer: z.string(), protocol: z.number(), build: z.string() });
export type Me = z.infer<typeof Me>;

/** What a device hears that took itself from the list: its own id, so that it knows that this was Puffin. */
export const SignedOff = z.strictObject({ deviceId: z.string().min(1) });
export type SignedOff = z.infer<typeof SignedOff>;

/** Of `REMOTE_PATHS.files`, as with a request over the socket. */
export type AddFileReply = Reply<'addFile'>;

// ---- The browser of the computer, from afar ----

// The pages are in the app on the computer of the engine, and so is whoever draws them. A client from afar asks the engine
// (`browse`, `followBrowser`, `followPage` and so on in messages.ts), which asks the app. Nobody on the computer itself can come
// in this way, and it has no part in what agents do there. What a client does here is done by the user.

/** What is about the window on the computer itself. A client from afar follows and leaves a page instead. */
const OF_THE_WINDOW = ['place', 'focus', 'keys'] as const;
export type FarBrowserMethod = Exclude<BrowserMethod, (typeof OF_THE_WINDOW)[number]>;
export const FarBrowserMethod = z.enum((Object.keys(browserRequests) as BrowserMethod[]).filter((method): method is FarBrowserMethod => !(OF_THE_WINDOW as readonly string[]).includes(method)));

/** In the pixels of the page (CSS), as `width` and `height` of its last picture say them, from the top left of what the picture shows. */
const place = { x: z.number().min(-10_000).max(10_000), y: z.number().min(-10_000).max(10_000) };
/** What is held with it. `command` is the key for commands: on a device that is no Mac, send its Control as `command`. */
const held = { shift: z.boolean().default(false), control: z.boolean().default(false), option: z.boolean().default(false), command: z.boolean().default(false) };
const button = z.enum(['left', 'right', 'middle']).default('left');
const words = z.string().max(100_000);

/**
 * What the user does in a page from afar. It counts as their own click or key: it takes the page over from the agent, as on the Mac, and
 * scrolling does not. Send the next one without waiting for an answer: they are done in the order in which they come.
 */
export const PageInput = z.discriminatedUnion('type', [
  /** One click or tap. `count` says which one in a row it is, so send each as it happens: a double click is 1 and then 2, which selects a word, and 3 selects a paragraph. A long press of a finger is a "right" one. */
  z.strictObject({ type: z.literal('click'), ...place, button, count: z.number().int().min(1).max(3).default(1), ...held }),
  /** The mouse piece by piece, to select and to drag: "down", some "move", and "up". Also a "move" without a button, for what a page shows under the mouse. */
  z.strictObject({ type: z.literal('mouse'), does: z.enum(['down', 'move', 'up']), ...place, button: button.nullable(), count: z.number().int().min(1).max(3).default(1), ...held }),
  /** In the pixels of the page. Positive is down and to the right. */
  z.strictObject({ type: z.literal('scroll'), ...place, right: z.number().min(-20_000).max(20_000).default(0), down: z.number().min(-20_000).max(20_000).default(0), ...held }),
  /**
   * One key, pressed and let go. `key` and `code` are as in the `KeyboardEvent`. For letters that are typed too, when there is a real keyboard. Command with C, X or V does
   * nothing, because that would be the clipboard of the Mac: use `copyInPage`, and "text" to paste.
   */
  z.strictObject({ type: z.literal('key'), key: z.string().min(1).max(40), code: z.string().max(40).default(''), ...held }),
  /** Text that is ready, such as from a phone keyboard or the clipboard. It takes the place of what was being composed. With `replaces`, so many characters before the caret go first, counted as Backspace takes them, so an emoji is one: a phone corrects words that way. */
  z.strictObject({ type: z.literal('text'), text: words, replaces: z.number().int().min(0).max(1000).default(0) }),
  /** What a keyboard is still composing, such as Japanese or an accent, each time all of it. It ends with "text", or with an empty one. `caret` is in it, counted as in JavaScript. */
  z.strictObject({ type: z.literal('compose'), text: z.string().max(1000), caret: z.number().int().min(0).max(1000) }),
  /** The answer to `Choices`. The index in `options`, or the value, or null to leave it as it was. */
  z.strictObject({ type: z.literal('choose'), choicesId: z.string().min(1).max(100), chosen: z.union([z.number().int().min(0), z.string().max(200)]).nullable() }),
  /** Presses what has this number in `readPage`, after bringing it into view. */
  z.strictObject({ type: z.literal('press'), number: z.number().int() }),
]);
export type PageInput = z.infer<typeof PageInput>;

/**
 * A list, colour or date that the user pressed. On the Mac the system shows a menu for it, which is in no picture. So nothing opens there, and the client shows
 * this in its own way, and answers with "choose".
 */
export const Choices = z.object({
  id: z.string(),
  /** As the page calls it. Can be empty. */
  name: z.string(),
  /** "list" has `options`. Any other is the `type` of an `<input>` of HTML with that `value`, such as "date" or "color". */
  kind: z.enum(['list', 'color', 'date', 'datetime-local', 'month', 'week', 'time']),
  options: z.array(z.object({ label: z.string(), /** The title above it, when it is in a group. */ group: z.string().nullable(), isOff: z.boolean() })),
  /** The index in `options`. Null when none is chosen, and for what is no list. */
  chosen: z.number().int().nullable(),
  value: z.string(),
  min: z.string(),
  max: z.string(),
});
export type Choices = z.infer<typeof Choices>;

/** The field of the page that has the focus. */
export const PageField = z.object({
  /** Another one for each field of a page, so that going from one to another shows. */
  id: z.number().int().optional(),
  /** For `inputmode` and `type` of the field on the device. */
  keyboard: z.enum(['text', 'search', 'email', 'url', 'tel', 'numeric', 'decimal', 'password']),
  /** Enter makes a new line in it. */
  isLong: z.boolean(),
});
export type PageField = z.infer<typeof PageField>;

/** One element of a page as text, in the order of the page. What a screen reader says of it. All of it is written by the page. */
export const PageLine = z.object({
  /** For "press". It stays the same as long as the element is there. */
  number: z.number().int(),
  depth: z.number().int(),
  /** As in ARIA, such as "heading", "link", "button" and "textbox", or "text". */
  role: z.string(),
  name: z.string(),
  /** Of a field. "(hidden)" for a password, a code or a card. */
  value: z.string(),
  /** Such as "checked", "expanded", "level: 2". */
  states: z.array(z.string()),
});
export type PageLine = z.infer<typeof PageLine>;

/** What comes in the message `browser`, after `followBrowser`. Of `BrowserEvent` never "focused" and "key", and "pointed" and "opened" only for what was done on this connection. */
export const FarBrowserEvent = z.discriminatedUnion('type', [
  ...BrowserEvent.options,
  /** Whether the app is open there. False: show that, in place of every page. True: ask for `pages` again, and follow what is in view again. The pages of before can be gone. */
  z.object({ type: z.literal('app'), isThere: z.boolean() }),
  /** Another field of a page that you follow has the focus, or null for none. Show the keyboard, or what opens it. */
  z.object({ type: z.literal('field'), pageId: z.string(), field: PageField.nullable() }),
  /** The page asks for a file, after something that was done on this connection. Answer with `givePageFiles`. */
  z.object({ type: z.literal('asks-file'), pageId: z.string(), askId: z.string(), /** More than one can go. */ isMany: z.boolean() }),
  /** A download, after a click on this connection. It is a file of Puffin on the Mac now: get it with `REMOTE_PATHS.files`. Like a file that was added to no message, it goes after two days. */
  z.object({ type: z.literal('downloaded'), pageId: z.string(), file: Attachment }),
]);
export type FarBrowserEvent = z.infer<typeof FarBrowserEvent>;

/** How large the page is on the screen of the client. */
export const PageSize = z.strictObject({
  /** In CSS pixels: that large the page is made, when it is this device that decides. */
  width: z.number().int().min(100).max(4000),
  height: z.number().int().min(100).max(4000),
  /** So many pixels of the picture for each of those, such as `devicePixelRatio`. Less for a slow connection, more while the user looks closer. */
  scale: z.number().min(0.25).max(4).default(1),
});
export type PageSize = z.infer<typeof PageSize>;

/** What a page looks like now. The next one only comes after `drewPicture`, and only when something changed: who is slow misses pictures and never the last one. */
export const PagePicture = z.object({
  pageId: z.string(),
  /** For `drewPicture`. */
  number: z.number().int(),
  /** A `data:` address, of a JPEG. */
  picture: z.string(),
  /** Of the page, in its own pixels. `PageInput` counts in these. Its shape can be another one than asked for: keep it. */
  width: z.number(),
  height: z.number(),
  /** The device that decides how large the page is: the one on which the user touched it last. Null for the Mac, which goes before all others for as long as the page is on its screen. */
  sizedBy: z.string().nullable(),
});
export type PagePicture = z.infer<typeof PagePicture>;

// Between the engine and the app, over the connection of the window. Only the app says `serveBrowser`, and only then the engine asks it anything.

const page = { pageId: z.string().min(1).max(200) };
/** `viewer` is one connection from afar, and `device` the one that it comes from. */
export const AppAsk = z.object({
  /** Null when it wants no answer. */
  id: z.number().int().nullable(),
  viewer: z.string(),
  device: z.string(),
  what: z.discriminatedUnion('type', [
    /** From now on it hears the events. */
    z.object({ type: z.literal('came') }),
    /** It is gone, with all that it followed. */
    z.object({ type: z.literal('left') }),
    z.object({ type: z.literal('browse'), method: FarBrowserMethod, params: z.unknown() }),
    z.object({ type: z.literal('follow'), ...page, size: PageSize }),
    z.object({ type: z.literal('leave'), ...page }),
    z.object({ type: z.literal('drew'), ...page, number: z.number().int() }),
    z.object({ type: z.literal('input'), ...page, input: PageInput }),
    z.object({ type: z.literal('copy'), ...page, isCut: z.boolean() }),
    z.object({ type: z.literal('read'), ...page }),
    z.object({ type: z.literal('files'), ...page, askId: z.string(), /** Where they are. None: the user gives none. */ paths: z.array(z.string()) }),
  ]),
});
export type AppAsk = z.infer<typeof AppAsk>;

/** What the app says back. `viewer` null is for all of them. */
export const AppSaid = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('reply'), id: z.number().int(), reply: z.union([z.object({ ok: z.literal(true), value: z.unknown() }), z.object({ ok: z.literal(false), problem: Problem })]) }),
  z.strictObject({ type: z.literal('event'), viewer: z.string().nullable(), event: BrowserEvent.or(FarBrowserEvent) }),
  z.strictObject({ type: z.literal('picture'), viewer: z.string(), picture: PagePicture }),
  /** It is whole, at this place. The engine takes a copy, and the app deletes it after the answer. */
  z.strictObject({ type: z.literal('download'), viewer: z.string(), ...page, path: z.string().min(1) }),
]);
export type AppSaid = z.infer<typeof AppSaid>;
