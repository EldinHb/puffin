import { z } from 'zod';
import { Problem } from './problem.ts';
import { Agent, Brought, Chat, Item, Project, Turn } from './records.ts';

/** Raise this when messages change in a way an older client or engine cannot follow. */
export const PROTOCOL_VERSION = 7;

// ---- What the window can ask for ----

const id = z.string().min(1);
const text = z.string().trim().min(1, 'Write a message first.');
const nothing = z.object({});
/**
 * Made by the window, a new one for each message the user sends. The engine carries out the same one
 * only once, so after a lost connection the window can safely send it again.
 */
const messageId = z.string().min(1).max(100).optional();
const ask = { chatId: id, turnId: id, itemId: id };

export const requests = {
  /** Opening a folder that is already a project returns that project. */
  addProject: { params: z.strictObject({ folder: z.string().min(1) }), result: z.object({ projectId: id }) },
  /**
   * The user trusts the folder of this project. Send back the `brings` that was on screen. When the
   * folder brings something else by now, it is refused with "folder-changed" and the project is updated.
   */
  trustProject: { params: z.strictObject({ projectId: id, brings: z.array(Brought) }), result: nothing },
  /** A chat exists from its first message on, so there are no empty chats. */
  startChat: {
    params: z.strictObject({ projectId: id, agentId: id, modelId: id, effortId: id.nullable(), /** Without it: the default of the agent. */ modeId: id.optional(), text, messageId }),
    result: z.object({ chatId: id }),
  },
  /** Switches the sandbox for the project, from the next turn on. */
  updateProject: { params: z.strictObject({ projectId: id, sandbox: z.boolean() }), result: nothing },
  /** The mode that new chats with this agent start in. It comes back as `agent.defaultModeId`. */
  setDefaultMode: { params: z.strictObject({ agentId: id, modeId: id }), result: nothing },
  /**
   * A new title, or another model or effort from the next turn on. Another mode counts at once, also
   * during a turn; a question that is already open stays. When the agent refuses the mode, nothing
   * changes. A model that does not have the mode of the chat puts it on the most careful one it has.
   */
  updateChat: {
    params: z.strictObject({
      chatId: id,
      title: z.string().trim().min(1, 'A chat needs a title.').optional(),
      modelId: id.optional(),
      effortId: id.nullable().optional(),
      modeId: id.optional(),
    }),
    result: nothing,
  },
  /** Makes the engine send a "chat" message with all turns and items of this chat. */
  loadChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /** While the agent works, the message waits in `chat.waiting` until the agent can take it. */
  sendMessage: { params: z.strictObject({ chatId: id, text, messageId }), result: nothing },
  /** Takes a waiting message back and returns its text. Refused with "already-delivered" when it is too late. */
  takeBackMessage: { params: z.strictObject({ chatId: id, messageId: id }), result: z.object({ text: z.string() }) },
  /** Sends what is still waiting after a turn was stopped or failed. */
  sendWaiting: { params: z.strictObject({ chatId: id }), result: nothing },
  /** Goes on after a turn that was stopped or failed. */
  continueChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /** Stops the agent and takes the chat away. The user's files stay as they are. */
  removeChat: { params: z.strictObject({ chatId: id }), result: nothing },
  /** Brings a removed chat back. Possible for at least a day. */
  restoreChat: { params: z.strictObject({ chatId: id }), result: nothing },
  stopTurn: { params: z.strictObject({ chatId: id }), result: nothing },
  /** An answer names the chat, turn and item it is for, as they are in the item. */
  answerApproval: {
    /** `forProject` keeps a yes for later turns too. Only when the item has an `address` or `always`. */
    params: z.strictObject({ ...ask, allowed: z.boolean(), forProject: z.boolean().optional() }),
    result: nothing,
  },
  /** Takes back that an address was allowed for the project. It is asked again from the next turn on. */
  forgetAddress: { params: z.strictObject({ projectId: id, address: z.string().min(1) }), result: nothing },
  /** Takes back an “always” of the user (`project.allowed`). It is asked again from the next turn on. */
  forgetAllowed: { params: z.strictObject({ projectId: id, id }), result: nothing },
  /** Choices are labels of options. Text is the user's own answer, beside or instead of a choice. */
  answerQuestion: {
    params: z.strictObject({ ...ask, choices: z.array(z.string()), text: z.string().trim().min(1).nullable() }),
    result: nothing,
  },
  /**
   * With a mode: carry the plan out in it, and `chat.modeId` becomes that mode. Offer every mode of
   * the agent that does not plan and that the model has. Without one: plan on; `text` says what should differ.
   */
  answerPlan: {
    params: z.strictObject({ ...ask, modeId: id.nullable(), text: z.string().trim().min(1).nullable() }),
    result: nothing,
  },
} as const;

export type Method = keyof typeof requests;
export type Params<M extends Method> = z.input<(typeof requests)[M]['params']>;
export type Result<M extends Method> = z.output<(typeof requests)[M]['result']>;
export type Reply<M extends Method> = { ok: true; value: Result<M> } | { ok: false; problem: Problem };

// ---- From the window to the engine ----

export const Hello = z.strictObject({
  type: z.literal('hello'),
  protocol: z.number(),
  build: z.string(),
  /** The number of the last change this client saw, or null to start from nothing. */
  since: z.number().nullable(),
});
export type Hello = z.infer<typeof Hello>;

export const Request = z.strictObject({
  type: z.literal('request'),
  id: z.number(),
  method: z.string(),
  params: z.unknown(),
});
export type Request = z.infer<typeof Request>;

/** Asks for a sign of life. The engine answers with "pong", also while it is working. */
export const Ping = z.strictObject({ type: z.literal('ping') });

export type ClientMessage = Hello | Request | z.infer<typeof Ping>;

// ---- From the engine to the window ----

/** Everything needed to draw the app before a chat is opened. */
export const Snapshot = z.object({
  projects: z.array(Project),
  agents: z.array(Agent),
  chats: z.array(Chat),
  /** The last turn of each chat. */
  turns: z.array(Turn),
  /** The items that wait for the user, of every chat. */
  items: z.array(Item),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const Change = z.discriminatedUnion('type', [
  z.object({ type: z.literal('project'), project: Project }),
  z.object({ type: z.literal('agent'), agent: Agent }),
  z.object({ type: z.literal('chat'), chat: Chat }),
  z.object({ type: z.literal('chat-removed'), chatId: id }),
  /** With its last turn, as in the snapshot. */
  z.object({ type: z.literal('chat-restored'), chat: Chat, turns: z.array(Turn) }),
  z.object({ type: z.literal('turn'), turn: Turn }),
  /** A new item, or a new version of one. Streamed text does not come this way. */
  z.object({ type: z.literal('item'), item: Item }),
  /** Text to add at the end of a text item. */
  z.object({ type: z.literal('text'), chatId: id, itemId: id, text: z.string() }),
]);
export type Change = z.infer<typeof Change>;

export const NumberedChange = z.object({ seq: z.number(), change: Change });
export type NumberedChange = z.infer<typeof NumberedChange>;

export const EngineMessage = z.discriminatedUnion('type', [
  /** The answer to hello. Without a snapshot, the changes since the last one the client saw follow. */
  z.object({ type: z.literal('welcome'), seq: z.number(), snapshot: Snapshot.nullable() }),
  z.object({ type: z.literal('refused'), problem: Problem }),
  z.object({ type: z.literal('pong') }),
  z.object({ type: z.literal('change'), ...NumberedChange.shape }),
  /** One whole chat, sent after loadChat. */
  z.object({ type: z.literal('chat'), chatId: id, turns: z.array(Turn), items: z.array(Item) }),
  z.object({
    type: z.literal('reply'),
    id: z.number(),
    reply: z.union([
      z.object({ ok: z.literal(true), value: z.unknown() }),
      z.object({ ok: z.literal(false), problem: Problem }),
    ]),
  }),
]);
export type EngineMessage = z.infer<typeof EngineMessage>;
