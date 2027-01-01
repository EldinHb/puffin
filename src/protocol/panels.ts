import { z } from 'zod';
import { Key } from './browser.ts';
import type { Problem } from './problem.ts';

// Panels: the screens of a plugin from outside. Each is a view of its own in the app, on top of the window,
// with nothing around it but what is here. The window draws the bar with the name of the plugin above it.

const id = z.string().min(1);
const panel = z.strictObject({ panelId: id });
const nothing = z.object({});
/** In characters, of a code block that a panel opens with. */
export const MOST_TEXT = 200_000;

/** How the window looks now, for the panels to look the same. */
export const PanelLook = z.strictObject({
  isDark: z.boolean(),
  /** Every token by its name, as in `var(--r-pane)`. */
  tokens: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), z.string().max(20_000)),
  /** The path of each icon, plain and filled. */
  icons: z.record(z.string(), z.tuple([z.string(), z.string()])),
  /** That the theme brings, in base64. */
  fonts: z.array(z.strictObject({ name: z.string(), data: z.string(), weight: z.string() })).max(6),
  /** The tokens that are different in the other mode, dark or light. For previews: what the user sees with `dress`, and the picture that an agent gets of what it makes. */
  other: z.record(z.string().regex(/^[a-z][a-z0-9-]*$/), z.string().max(20_000)).optional(),
});
export type PanelLook = z.infer<typeof PanelLook>;

/** What the window can ask of the app about panels. */
export const panelRequests = {
  /** Not on the screen before `place`. `file` is one of the plugin, of exactly this version. */
  open: { params: z.strictObject({ pluginId: z.string().regex(/^[a-z][a-z0-9-]*$/), hash: z.string().regex(/^[0-9a-f]{64}$/), file: z.string().min(1).max(200), /** Where the user has it open. All that it can ask is about this project. */ projectId: id.nullable(), chatId: id.nullable(), /** What the tab is about, as the panel itself named it. */ about: z.string().max(1000).nullable().default(null), /** The text of the code block whose button the user pressed. */ text: z.string().max(MOST_TEXT).nullable().default(null) }), result: panel },
  /** As with a page of the browser: in the pixels of the window, or null to take it away. */
  place: { params: panel.extend({ at: z.strictObject({ x: z.number(), y: z.number(), width: z.number().min(0), height: z.number().min(0), radius: z.number().min(0).max(200).optional() }).nullable() }), result: nothing },
  /** The user went there with a key. Only this and a click give a panel the keyboard. */
  focus: { params: panel, result: nothing },
  /** The keys that are of the window, also while a panel has the keyboard. As with the browser. */
  keys: { params: z.strictObject({ taken: z.array(Key).max(100) }), result: nothing },
  /** At the start, and when the theme or mode is another one. All panels follow it at once. */
  look: { params: PanelLook, result: nothing },
  /** In the other mode than the window, dark or light, or again as the window is. For a preview, where the user looks at both. */
  dress: { params: panel.extend({ isOther: z.boolean() }), result: nothing },
  /** A picture of what it shows now, to put in its place while something floats there. */
  still: { params: panel, result: z.object({ picture: z.string().nullable() }) },
  close: { params: panel, result: nothing },
} satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

/** What a panel gets back. An error that it cannot read would be lost on its way there. */
export type PanelAnswer = { ok: true; value: unknown } | { ok: false; problem: Problem };

/** In characters, of one question of a panel. */
export const MOST_ASKED = 2_000_000;
/** At the same time. */
export const MOST_CALLS = 50;
/** Topics that one panel follows at the same time. */
export const MOST_FOLLOWED = 50;
/** Questions that a panel can ask at once, and how many more each second. */
export const CALL_BURST = 200;
export const CALLS_A_SECOND = 50;

export type PanelMethod = keyof typeof panelRequests;
export type PanelParams<M extends PanelMethod> = z.input<(typeof panelRequests)[M]['params']>;
export type PanelResult<M extends PanelMethod> = z.output<(typeof panelRequests)[M]['result']>;
export type PanelReply<M extends PanelMethod> = { ok: true; value: PanelResult<M> } | { ok: false; problem: Problem };

export type PanelEvent =
  /** The user clicked in it, so it has the keyboard. */
  | { type: 'focused'; panelId: string }
  /** The user pressed one of `keys` there. The window has the keyboard by now. */
  | ({ type: 'key'; panelId: string; code: string } & Key)
  /** The user has to see that this is text of a plugin. Add it to the reply box of this chat, or of a new one, and send nothing. */
  | { type: 'draft'; panelId: string; pluginId: string; chatId: string | null; text: string }
  /** The plugin put something on the clipboard. Say so, with its name. */
  | { type: 'copied'; panelId: string; pluginId: string }
  /** The browser of another device did not let the page put it on the clipboard. Offer a button that does, with the name of the plugin. */
  | { type: 'to-copy'; panelId: string; pluginId: string; text: string }
  /** Show a notification with the name of the plugin in front. */
  | { type: 'notice'; panelId: string; pluginId: string; text: string }
  /** Puffin ended it. Say so in its place, with a way to open it again. */
  | { type: 'ended'; panelId: string; problem: Problem };
