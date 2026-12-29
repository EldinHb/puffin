import { z } from 'zod';
import { FieldValue, Place, Strength } from '../protocol/index.ts';
import { contract } from './contract.ts';

const id = z.string().min(1);
const nothing = z.object({});
/** In characters, of one question to an agent. */
export const MOST_TO_ASK = 20_000;
/** With `!` begins what Puffin itself keeps of a plugin, such as its settings. */
const Key = z.string().min(1).max(100).refine((key) => !key.startsWith('!'), 'This name cannot begin with “!”.');

export const SomeChat = z.object({
  id,
  title: z.string(),
  /** "needs-you": the agent waits for an answer of the user. */
  state: z.enum(['working', 'needs-you', 'done', 'stopped', 'failed', 'new']),
  updatedAt: z.number(),
});
export type SomeChat = z.infer<typeof SomeChat>;

/**
 * What Puffin itself offers to plugins from outside, under the name of `CORE`. Here null means that no right is needed. All of it is
 * about the project in which the user opened the panel, and nothing else can be named.
 */
export const core = contract({
  calls: {
    /** Where it is. Without a project there are no places. */
    about: {
      permission: null,
      params: z.strictObject({}),
      result: z.object({ project: z.object({ id, name: z.string() }).nullable(), chatId: id.nullable(), /** What this tab is about, and the text of the code block that it was opened with. */ about: z.string().nullable().default(null), text: z.string().nullable().default(null), places: z.array(z.object({ place: Place, name: z.string(), mayChange: z.boolean() })) }),
    },
    /** What the plugin keeps, on this computer and in all projects. Null when there is nothing under this name. */
    kept: { permission: null, params: z.strictObject({ key: Key }), result: z.object({ value: z.unknown() }) },
    /** Null takes it away. All of a plugin together can be 5 MB. */
    keep: { permission: null, params: z.strictObject({ key: Key, value: z.unknown() }), result: nothing },
    /** The newest 200 texts, oldest first. What looks like a key is hidden. */
    messages: { permission: 'chats:read', params: z.strictObject({ chatId: id }), result: z.object({ messages: z.array(z.object({ from: z.enum(['user', 'agent']), text: z.string(), at: z.number() })) }) },
    /** Adds text to the reply box of a chat, or of a new one. The user sends it. Only from a panel in which the user is. */
    draft: { permission: 'chats:draft', params: z.strictObject({ chatId: id.nullable(), text: z.string().trim().min(1).max(20_000) }), result: nothing },
    /**
     * Asks the agent of the user one thing, and gives its answer. It belongs to no chat. The agent has only this text: no tools, files,
     * sites or memory of an earlier question. Only from a panel in which the user is, one at a time, 20 in an hour and two minutes for
     * each. The user reads the text and says yes first, unless they turned that off for this plugin. Then it needs a click or key of
     * the user in the panel, one for each. Until they answered, every other call of the panel is refused with "busy".
     */
    ask: {
      permission: 'agents:ask',
      params: z.strictObject({ text: z.string().min(1).max(MOST_TO_ASK).refine((text) => text.trim() !== '', 'This is empty.'), /** "strong" is for what is hard, and uses more of the subscription. */ strength: Strength.default('everyday') }),
      result: z.object({ /** 50,000 characters at most. What looks like a key is hidden. */ text: z.string() }),
    },
    /** Puts text on the clipboard, right after a click or key of the user in the panel. Puffin says that this plugin did it. There is no other way to write there. */
    copy: { permission: null, params: z.strictObject({ text: z.string().min(1).max(1_000_000) }), result: nothing },
    /** At most five in an hour. The name of the plugin comes first. */
    notify: { permission: 'notify', params: z.strictObject({ text: z.string().trim().min(1).max(200) }), result: nothing },
    /**
     * Asks one of the sites that it named, over https. A sign-in of the user only goes along when it names an `account` or `key`; then
     * anything but GET and HEAD also needs that the user just did something: a click in the panel, or a tool or command that they allowed. A redirect is only followed on the
     * same site, and only when nothing was sent. What the site says comes back also when that is an error, such as 404.
     */
    fetch: {
      permission: 'network',
      params: z.strictObject({
        /** With a `key` only what comes after the site, such as "/v1/forecast?days=3". */
        url: z.string().max(8000),
        /** One of `keys` in plugin.json, by its id. Puffin fills in its site and the key, which is never in the answer. */
        key: id.nullable().default(null),
        /** Or one of `accounts`, by its id, with a whole address on one of its `hosts`. Puffin adds the sign-in of the user, which is never in the answer. */
        account: id.nullable().default(null),
        method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
        /** Only `accept`, `accept-language`, `content-type` and those that begin with `if-` or `x-`. */
        headers: z.record(z.string().max(100), z.string().max(4000)).default({}),
        body: z.string().max(1_000_000).nullable().default(null),
        /** What it sends back, as text or for a picture. */
        as: z.enum(['text', 'base64']).default('text'),
      }),
      result: z.object({ status: z.number(), headers: z.record(z.string(), z.string()), body: z.string() }),
    },
    /**
     * Runs one of the commands that it named, exactly as written there, in the copy of a chat whose agent is not at work. In a
     * sandbox without network, that sees nothing else of the user. Ten minutes at most, one at a time.
     */
    run: { permission: 'commands', params: z.strictObject({ command: z.string(), chatId: id, /** Only when the chat has more than one. */ repositoryId: id.nullable().default(null) }), result: z.object({ hasWorked: z.boolean(), /** The end of what it printed. What looks like a key is hidden. */ output: z.string() }) },
    /**
     * Fills one of its `slots`, until its code stops. Null empties it. Only for its code. A badge has room for 4 characters
     * and no chat. A line has room for 80; at the reply box it is at every chat of the project when it names none.
     */
    show: {
      permission: null,
      params: z.strictObject({ slot: id, chatId: id.nullable().default(null), value: z.strictObject({ text: z.string().trim().max(80).default(''), icon: z.string().max(60).nullable().default(null), tone: z.enum(['plain', 'good', 'bad']).default('plain') }).nullable() }),
      result: nothing,
    },
  },
  topics: {
    /** What the user chose in Settings, by the ids of `settings` in the manifest. Again at every change. */
    settings: { permission: null, params: z.strictObject({}), value: z.object({ values: z.record(z.string(), FieldValue) }) },
    /** Of this project, the newest first. Again at every change. */
    chats: { permission: 'chats:status', params: z.strictObject({}), value: z.object({ chats: z.array(SomeChat) }) },
  },
});
