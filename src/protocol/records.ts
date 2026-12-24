import { z } from 'zod';
import { Problem } from './problem.ts';

// Stored records are read back through these schemas. A field that is added later
// needs a default, so that what is already stored keeps loading.

const id = z.string().min(1);
const time = z.number(); // milliseconds since 1970

export const Project = z.object({
  id,
  name: z.string(),
  folder: z.string(),
  createdAt: time,
});
export type Project = z.infer<typeof Project>;

export const Chat = z.object({
  id,
  projectId: id,
  title: z.string(),
  agentId: id,
  /** Used from the next turn on. */
  modelId: id,
  /** Null when the model has no choice of effort. */
  effortId: id.nullable(),
  createdAt: time,
  /** When the user last sent something. */
  updatedAt: time,
});
export type Chat = z.infer<typeof Chat>;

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
  output: z.string().nullable(),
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
  /** Exactly what will happen, such as the full command. */
  detail: z.string(),
  reason: z.string().nullable(),
  state: askState,
  allowed: z.boolean().nullable(),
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
