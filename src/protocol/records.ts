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
    'mcp-server', // starts with the agent, and gives it tools; named with the program or address behind it
    'allow-rule', // lets the agent do something without a question
    'claude-settings', // a settings file for Claude Code, which can hold hooks
    'codex-settings',
    'antigravity-settings',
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

/** What an agent may do in this project without a question, because the user said "always" to an approval. */
export const AllowedAction = z.object({
  id,
  agentId: id,
  /** In words, as the approval said it. */
  rule: z.string(),
  /** As the agent itself writes them. */
  rules: z.array(z.string()),
  allowedAt: time,
});
export type AllowedAction = z.infer<typeof AllowedAction>;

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
  /** Why chats in this project work in the folder itself, without Accept. Null when each gets its own copy. */
  noWorktrees: Problem.nullable().default(null),
  /** Show these with the project, each with a way to take it back (forgetAddress). */
  addresses: z.array(AllowedAddress).default([]),
  /** Show these too, each with a way to take it back (forgetAllowed). */
  allowed: z.array(AllowedAction).default([]),
  /**
   * Whether commands of agents run in a sandbox, from the next turn on. Without it they can do what
   * they can do in the user's own terminal. Only with it is there a question for each network address.
   */
  sandbox: z.boolean().default(false),
  /** Run once in each new copy, such as `npm ci`. The user writes it, so it is not asked. */
  setup: z.string().nullable().default(null),
  /** Run after each turn that changed something. The result shows how it went. */
  test: z.string().nullable().default(null),
  /** Files that git ignores and that each new copy needs, such as `.env`. Paths from the project folder. */
  copies: z.array(z.string()).default([]),
});
export type Project = z.infer<typeof Project>;

/** A message the user sent while the agent was working, and that the agent does not have yet. */
export const WaitingMessage = z.object({ id, text: z.string(), createdAt: time });
export type WaitingMessage = z.infer<typeof WaitingMessage>;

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

/** The chat's own copy of the project, on a branch of its own. Agents never touch the user's folder. */
export const Worktree = z.object({
  folder: z.string(),
  branch: z.string(),
  /** The branch that Accept brings the work into. Null when the project was on no branch. */
  target: z.string().nullable(),
  /** How many files of the user had changes that were not committed, so that the agent does not have them. Say this once. */
  uncommitted: z.number().int(),
  /** False until the project's setup command has worked. */
  isReady: z.boolean(),
});
export type Worktree = z.infer<typeof Worktree>;

/** What the user decided for a new chat, in dollars. */
export const DEFAULT_LIMIT = 5;

export const Chat = z.object({
  id,
  projectId: id,
  title: z.string(),
  agentId: id,
  /** Used from the next turn on. */
  modelId: id,
  /** Null when the model has no choice of effort, or when the agent uses its own default. */
  effortId: id.nullable(),
  /** How much the agent asks: one of its modes. Null when the agent has none. Can change during a turn, also by the agent itself. */
  modeId: id.nullable().default('edits'),
  createdAt: time,
  /** When the user last sent something. */
  updatedAt: time,
  /**
   * In the order they were sent. They become text items when the agent gets them: during the turn
   * if it can, or else as a new turn after it. When a turn is stopped or fails they stay here
   * until the user sends something, continues, or asks to send them.
   */
  waiting: z.array(WaitingMessage).default([]),
  /**
   * Null when it works in the project's folder itself: a chat from before there were copies, or a
   * project with `noWorktrees`. Such a chat has no Accept, Throw away or Rewind. Also null until the
   * first turn has made the copy.
   */
  worktree: Worktree.nullable().default(null),
  /** Where the agent stops and the user is asked, in dollars. Null is no limit. Only counts for models with a price. */
  limit: z.number().positive().nullable().default(null),
  /** What all turns used together, also those that were rewound. Null when nothing was reported yet. */
  used: Usage.nullable().default(null),
  /** When the user rewound it. Until the next message, undoRewind brings back what was taken away. */
  rewoundAt: time.nullable().default(null),
  /** When the user removed it. Windows never see removed chats. */
  removedAt: time.nullable().default(null),
});
export type Chat = z.infer<typeof Chat>;

/** One message of the user and everything the agent does with it. */
export const Turn = z.object({
  id,
  chatId: id,
  /** Rises within the chat. A number is missing where turns were rewound. */
  number: z.number().int(),
  state: z.enum(['working', 'done', 'stopped', 'failed']),
  /** Who stopped it. "engine" means Puffin's engine itself went down during the turn, "limit" that the chat's limit was reached. */
  stoppedBy: z.enum(['user', 'engine', 'limit']).nullable(),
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
  /** When it was rewound. Windows never see rewound turns, nor what is in them. */
  removedAt: time.nullable().default(null),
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
  /**
   * What a yes for the project would allow from now on, in words. Then there is a third answer too: the
   * same `forProject`. Show this text with it. Null when there is no such answer, as for a push.
   */
  always: z.string().nullable().default(null),
  state: askState,
  allowed: z.boolean().nullable(),
  /** True when the yes was for the project, and not only for this turn. */
  forProject: z.boolean().default(false),
});
export type ApprovalItem = z.infer<typeof ApprovalItem>;

/** The agent made a plan and waits, while it changes nothing. The user chooses how to go on, or says what should differ. */
export const PlanItem = z.object({
  ...itemBase,
  kind: z.literal('plan'),
  /** Markdown. */
  text: z.string(),
  /** The name of the helper agent that made it. Null for the agent of the chat itself. */
  helper: z.string().nullable().default(null),
  state: askState,
  /** With a mode, the agent carries the plan out in that mode. Without one it plans on, with the text in mind. */
  answer: z.object({ modeId: id.nullable(), text: z.string().nullable() }).nullable(),
});
export type PlanItem = z.infer<typeof PlanItem>;

/** The chat reached its limit. It stays open after the turn, until the user allows more or stops here. */
export const LimitItem = z.object({
  ...itemBase,
  kind: z.literal('limit'),
  /** In dollars, both. What was used can be a little more. */
  limit: z.number(),
  used: z.number(),
  state: z.enum(['open', 'answered']),
  /** The new limit. Null when the user stopped here. */
  raisedTo: z.number().nullable(),
});
export type LimitItem = z.infer<typeof LimitItem>;

export const ChangedFile = z.object({
  path: z.string(),
  added: z.number().int(),
  removed: z.number().int(),
  change: z.enum(['added', 'changed', 'deleted']).default('changed'),
});
export type ChangedFile = z.infer<typeof ChangedFile>;

/** The project's test command in the chat's copy, after the turn. */
export const TestRun = z.object({
  command: z.string(),
  /** "stopped" when work went on before it ended, or the engine stopped. */
  state: z.enum(['running', 'passed', 'failed', 'stopped']),
  /** The last part of what it printed. */
  output: z.string(),
});
export type TestRun = z.infer<typeof TestRun>;

/** What changed. Comes last in a turn, and only when files changed. */
export const ResultItem = z.object({
  ...itemBase,
  kind: z.literal('result'),
  /** In a chat with its own copy: everything that Accept would bring into the project. Otherwise what this turn changed. */
  files: z.array(ChangedFile),
  /**
   * "shown": only tells what changed, because the chat works in the project's folder itself.
   * "open": the user can accept it or throw it away. "replaced": a later result holds everything.
   */
  state: z.enum(['shown', 'open', 'replaced', 'accepted', 'thrown-away']).default('shown'),
  /** Null when the project has no test command, or when the turn did not finish. */
  tests: TestRun.nullable().default(null),
  /** Work in the copy that Accept does not bring along. The same words as `turn.checkpointGaps`. */
  gaps: z.array(z.enum(['submodules', 'changing-files'])).default([]),
  /** The commit that Accept made, and the branch it is on. */
  accepted: z.object({ commit: z.string(), branch: z.string() }).nullable().default(null),
  /** It was thrown away and no message was sent since, so bringBackResult still works. */
  canBringBack: z.boolean().default(false),
});
export type ResultItem = z.infer<typeof ResultItem>;

/** One changed file of a result, as whole texts. */
export const FileDiff = z.object({
  /** Null when the file was not there before, or when `omitted` says why it is not here. */
  before: z.string().nullable(),
  /** Null when the file is deleted, or omitted. */
  after: z.string().nullable(),
  omitted: z.enum(['binary', 'too-large']).nullable(),
});
export type FileDiff = z.infer<typeof FileDiff>;

export const Item = z.discriminatedUnion('kind', [TextItem, StepItem, QuestionItem, ApprovalItem, PlanItem, LimitItem, ResultItem]);
export type Item = z.infer<typeof Item>;
/** What an agent waits for during its turn. */
export type AskItem = QuestionItem | ApprovalItem | PlanItem;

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
  /** False when Puffin cannot estimate dollars for it. Then a chat's limit does not work, so say that. */
  hasPrice: z.boolean().default(true),
  /** Modes of the agent that do not go with this model, each with the reason in words. Show them, but do not offer them. */
  withoutModes: z.array(z.object({ modeId: id, reason: z.string() })).default([]),
});
export type AgentModel = z.infer<typeof AgentModel>;

/** How much an agent asks. Each agent has modes of its own; take the names and texts from here. */
export const AgentMode = Choice.extend({
  description: z.string(),
  /**
   * What it comes down to, for an icon or a warning. "ask": edits and commands ask. "edits": edits in
   * the project go through. "plan": changes nothing. "auto": the agent judges by itself what to ask.
   * "full": nothing is asked.
   */
  kind: z.enum(['ask', 'edits', 'plan', 'auto', 'full']),
});
export type AgentMode = z.infer<typeof AgentMode>;

/** An agent on this computer. The id is "claude", "codex" or "antigravity". Not stored: the engine looks it up each time it starts. */
export const Agent = Choice.extend({
  models: z.array(AgentModel),
  defaultModelId: id.nullable(),
  /** From careful to free. Empty when the agent has none; then `chat.modeId` is null. */
  modes: z.array(AgentMode).default([]),
  /** For new chats. The user can choose another with setDefaultMode. */
  defaultModeId: id.nullable().default(null),
  /** Why it cannot be used now, such as not installed. Null when it is ready. */
  problem: Problem.nullable(),
  /** What the user should know although it works, such as a version that was not tested. Whole sentences. */
  warnings: z.array(z.string()).default([]),
  /** Whether a message reaches it while it works. If not, the message waits for the end of the turn. */
  takesMessages: z.boolean().default(true),
});
export type Agent = z.infer<typeof Agent>;
