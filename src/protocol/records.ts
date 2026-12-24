import { z } from 'zod';
import { Problem } from './problem.ts';

// Stored records are read back through these schemas. A field that is added later
// needs a default, so that what is already stored keeps loading.

const id = z.string().min(1);
const time = z.number(); // milliseconds since 1970

/**
 * Something in a project's folder that can run commands on this computer once the folder is trusted,
 * or a setting that Puffin leaves out for safety.
 * Names come from the folder, so show them as plain text.
 */
export const Brought = z.object({
  kind: z.enum([
    'claude-settings', // a settings file for Claude Code, which can hold hooks
    'git-hook',
    'git-filter',
    'git-fsmonitor',
    'git-program', // another git setting that names a program
    'ignored-setting', // in the Claude settings of the folder, but only the user may set it, so Puffin does not use it
  ]),
  /** A file, or the name of a git setting. */
  name: z.string(),
  /** Changes when it changes. Only for sending back in trustProject. */
  version: z.string(),
});
export type Brought = z.infer<typeof Brought>;

/** A network address that agents in this project may reach without a question. */
export const AllowedAddress = z.object({ address: z.string(), allowedAt: time });
export type AllowedAddress = z.infer<typeof AllowedAddress>;

export const Project = z.object({
  id,
  name: z.string(),
  folder: z.string(),
  createdAt: time,
  /** Null until the user trusts the folder. Until then nothing runs in it, and chats cannot start. */
  trustedAt: time.nullable().default(null),
  /** What to name when asking for trust. Empty when the folder brings nothing special. */
  brings: z.array(Brought).default([]),
  /** Why turns in this project have no checkpoint. Null when they do. */
  noCheckpoints: Problem.nullable().default(null),
  /** Show these with the project, each with a way to take it back (forgetAddress). */
  addresses: z.array(AllowedAddress).default([]),
});
export type Project = z.infer<typeof Project>;

/** A message the user sent while the agent was working, and that the agent does not have yet. */
export const WaitingMessage = z.object({ id, text: z.string(), createdAt: time });
export type WaitingMessage = z.infer<typeof WaitingMessage>;

export const Chat = z.object({
  id,
  projectId: id,
  title: z.string(),
  agentId: id,
  /** Used from the next turn on. */
  modelId: id,
  /** Null when the model has no choice of effort, or when the agent uses its own default. */
  effortId: id.nullable(),
  createdAt: time,
  /** When the user last sent something. */
  updatedAt: time,
  /**
   * In the order they were sent. They become text items when the agent gets them: during the turn
   * if it can, or else as a new turn after it. When a turn is stopped or fails they stay here
   * until the user sends something, continues, or asks to send them.
   */
  waiting: z.array(WaitingMessage).default([]),
  /** When the user removed it. Windows never see removed chats. */
  removedAt: time.nullable().default(null),
});
export type Chat = z.infer<typeof Chat>;

export const Usage = z.object({
  /** All tokens the model read, including the cached ones. */
  inputTokens: z.number(),
  /** The part of the input that came from the cache, which costs much less. */
  cachedTokens: z.number(),
  outputTokens: z.number(),
  /** An estimate, because a subscription is not billed per call. Null when no price is known. */
  dollars: z.number().nullable(),
});
export type Usage = z.infer<typeof Usage>;

/** One message of the user and everything the agent does with it. */
export const Turn = z.object({
  id,
  chatId: id,
  /** 1, 2, 3 within the chat. */
  number: z.number().int(),
  state: z.enum(['working', 'done', 'stopped', 'failed']),
  /** Who stopped it. "engine" means Puffin's engine itself went down during the turn. */
  stoppedBy: z.enum(['user', 'engine']).nullable(),
  /** Why it failed. */
  problem: Problem.nullable(),
  startedAt: time,
  endedAt: time.nullable(),
  /** The code as it was before this turn. */
  checkpointId: id.nullable(),
  /**
   * What the checkpoint may not hold: changes inside submodules, files that kept changing while it
   * was made, or which part was staged, because of a merge conflict.
   */
  checkpointGaps: z.array(z.enum(['submodules', 'changing-files', 'staged'])).default([]),
  /** Grows during the turn, if the agent reports it. Null until it does. */
  usage: Usage.nullable().default(null),
});
export type Turn = z.infer<typeof Turn>;

const itemBase = {
  id,
  chatId: id,
  turnId: id,
  /** The place in the chat; items are shown in this order. */
  number: z.number().int(),
  createdAt: time,
};

/** Something the user has to answer. It expires when its turn ends without an answer. */
const askState = z.enum(['open', 'answered', 'expired']);

export const TextItem = z.object({
  ...itemBase,
  kind: z.literal('text'),
  from: z.enum(['user', 'agent']),
  /** Markdown when it is from the agent. */
  text: z.string(),
});
export type TextItem = z.infer<typeof TextItem>;

export const StepItem = z.object({
  ...itemBase,
  kind: z.literal('step'),
  action: z.enum(['read', 'edit', 'command', 'search', 'web', 'other']),
  title: z.string(),
  /** The command, file or search it is about. */
  detail: z.string().nullable(),
  /** What the agent itself says about it. Not checked, so show it as the agent's words. */
  note: z.string().nullable().default(null),
  output: z.string().nullable(),
  /** The name of the helper agent that does this step. Null for the agent of the chat itself. */
  helper: z.string().nullable().default(null),
  state: z.enum(['working', 'done', 'failed', 'stopped']),
});
export type StepItem = z.infer<typeof StepItem>;

export const QuestionItem = z.object({
  ...itemBase,
  kind: z.literal('question'),
  question: z.string(),
  options: z.array(z.object({ label: z.string(), description: z.string().nullable() })),
  /** More than one option may be chosen. */
  multiple: z.boolean(),
  state: askState,
  answer: z.object({ choices: z.array(z.string()), text: z.string().nullable() }).nullable(),
});
export type QuestionItem = z.infer<typeof QuestionItem>;

export const ApprovalItem = z.object({
  ...itemBase,
  kind: z.literal('approval'),
  title: z.string(),
  /** Exactly what will happen, with everything that changes it. Always show all of it. */
  detail: z.string(),
  /** What the agent itself says about it. Not checked, so show it as the agent's words. */
  note: z.string().nullable().default(null),
  reason: z.string().nullable(),
  /** The name of the helper agent that wants this. Null for the agent of the chat itself. */
  helper: z.string().nullable().default(null),
  /**
   * The network address this is about. Then there is a third answer beside yes and no: allow it for
   * this project (`forProject`). `reason` says what each yes means. Null for every other approval.
   */
  address: z.string().nullable().default(null),
  state: askState,
  allowed: z.boolean().nullable(),
  /** True when the yes was for the project, and not only for this turn. */
  forProject: z.boolean().default(false),
});
export type ApprovalItem = z.infer<typeof ApprovalItem>;

/** What a turn changed. Comes last, and only when files changed. */
export const ResultItem = z.object({
  ...itemBase,
  kind: z.literal('result'),
  files: z.array(z.object({ path: z.string(), added: z.number().int(), removed: z.number().int() })),
});
export type ResultItem = z.infer<typeof ResultItem>;

export const Item = z.discriminatedUnion('kind', [TextItem, StepItem, QuestionItem, ApprovalItem, ResultItem]);
export type Item = z.infer<typeof Item>;
export type AskItem = QuestionItem | ApprovalItem;

export const Checkpoint = z.object({
  id,
  chatId: id,
  /** The hidden git commit that holds the files. */
  commit: z.string(),
  createdAt: time,
});
export type Checkpoint = z.infer<typeof Checkpoint>;

const Choice = z.object({ id, name: z.string() });

export const AgentModel = Choice.extend({
  /** Empty when the model has no choice of effort. */
  efforts: z.array(Choice),
  /** Null when there is no choice, or when the agent does not say. Then no effort is a choice too: its own default. */
  defaultEffortId: id.nullable(),
});
export type AgentModel = z.infer<typeof AgentModel>;

/** An agent on this computer. Not stored: the engine looks it up each time it starts. */
export const Agent = Choice.extend({
  models: z.array(AgentModel),
  defaultModelId: id.nullable(),
  /** Why it cannot be used now, such as not installed. Null when it is ready. */
  problem: Problem.nullable(),
});
export type Agent = z.infer<typeof Agent>;
