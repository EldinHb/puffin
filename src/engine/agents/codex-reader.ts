import { ProblemError, type Usage } from '../../protocol/index.ts';
import type { Step, TurnEvents } from './agent.ts';
import { asksItself, describeTool, isProposal, outputOf, PUSH_TOOL, type ToolInput } from './claude-tools.ts';
import { commandIn, filesInPatch } from './codex-commands.ts';
import { describePatch, withoutPrefix } from './agent-guard.ts';
import type { HookCall } from './codex-guard.ts';
import { dollarsFor, notSignedIn, type Tokens } from './codex-program.ts';
import { againAt, atLimit } from './subscription.ts';

/** A part of the work, as far as we use it. Each kind has some of these. */
export interface Item {
  type: string;
  id: string;
  text?: string;
  content?: { text?: string }[];
  status?: string;
  command?: string;
  aggregatedOutput?: string | null;
  exitCode?: number | null;
  changes?: { path: string; kind: { type: string } }[];
  server?: string;
  tool?: string;
  arguments?: unknown;
  result?: { content?: unknown } | null;
  error?: { message?: string } | null;
  query?: string;
  path?: string;
  kind?: string;
  model?: string | null;
  agentThreadId?: string;
  agentPath?: string;
}

/** How a turn of Codex ended. */
export interface CodexEnd {
  id: string;
  status: string;
  error: { message: string; codexErrorInfo?: string | Record<string, { httpStatusCode?: number | null }> | null } | null;
}

/** What Codex tells during a turn. */
export interface Note {
  threadId?: string;
  turnId?: string;
  itemId?: string;
  delta?: string;
  item?: Item;
  turn?: CodexEnd;
  tokenUsage?: { total: Tokens; last: Tokens };
  toModel?: string;
  targetItemId?: string | null;
  review?: { status: string; rationale: string | null };
}

const NOTHING: Tokens = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0 };
const FIELDS = Object.keys(NOTHING) as (keyof Tokens)[];
const each = (count: (field: keyof Tokens) => number) => Object.fromEntries(FIELDS.map((field) => [field, count(field)])) as unknown as Tokens;

/** Turns what Codex reports into text, steps, use and problems. Of a helper agent it shows the steps. */
export class CodexReader {
  threadId = '';
  /** The turn of Codex that runs now. */
  private turnId: string | undefined;
  private plan: string | null = null;
  private readonly streamed = new Set<string>();
  private readonly steps = new Map<string, Step>();
  /** Steps that Codex itself told about. Of a command that its sandbox stops it does not. */
  private readonly told = new Set<string>();
  private readonly helpers = new Map<string, { name: string; model: string | null }>();
  /** The model of each thread, when it is not the one that was chosen. */
  private readonly models = new Map<string, string>();
  /** What Codex counted up to now, by thread. */
  private readonly counted = new Map<string, Tokens>();
  private used = NOTHING;
  private dollars: number | null = 0;

  constructor(
    private readonly folder: string,
    /** The other repositories. */
    private readonly beside: string[],
    private readonly events: TurnEvents,
    private readonly modelId: string,
    private readonly nameOf: (model: string) => string,
  ) {
    events.chosenModel(nameOf(modelId));
  }

  helperName = (threadId: string) => this.helpers.get(threadId)?.name ?? 'helper agent';

  /** The plan of the turn that just ended. */
  takePlan(): string | null {
    const { plan } = this;
    this.plan = null;
    return plan;
  }

  detailOf = (id: string) => this.steps.get(id)?.detail ?? null;

  /** Our hook hears first of a tool. */
  before({ tool_use_id: id, tool_name: tool, tool_input: input, agent_id: helper }: HookCall) {
    const command = commandIn(input.command) ?? JSON.stringify(input);
    this.endSilent(helper ? this.helperName(helper) : null);
    if (tool === 'Bash') this.show(id, { ...describeTool(this.folder, 'Bash', { command: withoutPrefix(command) }, this.beside), helper: helper ? this.helperName(helper) : null });
    const files = tool === 'apply_patch' ? filesInPatch(command) : null;
    if (files) this.show(id, { action: 'edit', ...describePatch(files), helper: helper ? this.helperName(helper) : null });
  }

  refused(id: string, reason: string) {
    this.close(id, 'failed', reason);
  }

  after({ tool_use_id: id, tool_response: response }: HookCall) {
    if (!this.told.has(id) && this.steps.get(id)?.state === 'working') this.close(id, 'failed', typeof response === 'string' ? response : null);
  }

  note(method: string, { threadId = this.threadId, item, itemId = '', delta = '', tokenUsage, toModel, targetItemId, review, turn, turnId }: Note) {
    this.events.alive();
    // While a thread is opened, its own reports can come before its number does.
    const isOwn = this.threadId === '' || threadId === this.threadId;
    switch (method) {
      case 'turn/started':
        if (isOwn) this.turnId = turn!.id;
        return;
      case 'item/agentMessage/delta':
        if (!isOwn) return;
        this.streamed.add(itemId);
        this.endSilent(null);
        return this.events.text(itemId, delta);
      case 'item/started':
        return this.started(item!, threadId);
      case 'item/completed':
        return this.completed(item!, threadId);
      case 'thread/tokenUsage/updated':
        return this.count(threadId, tokenUsage!, !isOwn || turnId === this.turnId);
      case 'model/rerouted':
        this.models.set(threadId, toModel!);
        return this.events.model(this.nameOf(toModel!));
      case 'item/autoApprovalReview/completed':
        // The step is there already, and fails after this.
        if (review?.status === 'denied' && targetItemId && this.steps.has(targetItemId)) this.steps.get(targetItemId)!.output = `The model that judges for Codex did not allow this. ${review.rationale ?? ''}`.trim();
    }
  }

  /** A patch that does not fit the file fails without a word of Codex, but it goes on after it. */
  private endSilent(helper: string | null) {
    for (const [id, step] of this.steps) if (step.action === 'edit' && step.state === 'working' && step.helper === helper && !this.told.has(id)) this.close(id, 'failed', 'Codex could not make this change. Often the file is not as it thought.');
  }

  private started(item: Item, threadId: string) {
    this.told.add(item.id);
    if (item.type === 'subAgentActivity') return this.helper(item);
    if (this.steps.has(item.id)) return;
    const step = this.stepOf(item);
    if (step) this.show(item.id, { ...step, helper: threadId === this.threadId ? null : this.helperName(threadId) });
  }

  private completed(item: Item, threadId: string) {
    this.started(item, threadId);
    const isOwn = threadId === this.threadId;
    if (item.type === 'agentMessage' && isOwn && !this.streamed.has(item.id) && item.text) this.events.text(item.id, item.text);
    if (item.type === 'plan' && isOwn && item.text?.trim()) this.plan = item.text;
    if (!this.steps.has(item.id) || item.type === 'subAgentActivity') return;
    // A command can end well for Codex, and with an error for the user.
    const isDone = !['failed', 'declined'].includes(item.status ?? '') && !item.error && (item.exitCode ?? 0) === 0;
    this.close(item.id, isDone ? 'done' : 'failed', item.error?.message ?? outputOf(item.aggregatedOutput ?? item.result?.content ?? ''), typeof item.exitCode === 'number');
  }

  private stepOf(item: Item): Omit<Step, 'output' | 'state'> | null {
    const plain = (action: Step['action'], title: string, detail: string | null = null) => ({ action, title, detail });
    switch (item.type) {
      case 'commandExecution':
        return describeTool(this.folder, 'Bash', { command: item.command }, this.beside);
      case 'fileChange':
        return { action: 'edit', ...describePatch((item.changes ?? []).map(({ path, kind }) => ({ path, kind: kind.type as 'add' }))) };
      case 'mcpToolCall': {
        const name = `mcp__${item.server}__${item.tool}`;
        if (name === 'mcp__puffin__ask_user' || isProposal(name) || asksItself(name)) return null;
        const input = (item.arguments ?? {}) as ToolInput;
        return { ...describeTool(this.folder, name, input, this.beside), ...(name !== PUSH_TOOL && item.server !== 'puffin' && { detail: Object.keys(input).length ? JSON.stringify(input) : null }) };
      }
      case 'webSearch':
        return plain('web', 'Search the web', item.query || null);
      case 'imageView':
        return plain('read', 'Look at an image', item.path);
      case 'imageGeneration':
        return plain('other', 'Make an image');
      default:
        return null;
    }
  }

  private helper({ id, kind, agentThreadId, agentPath, model = null }: Item) {
    if (!agentThreadId || kind !== 'started' || this.helpers.has(agentThreadId)) return;
    const name = agentPath?.split('/').at(-1) || 'helper agent';
    this.helpers.set(agentThreadId, { name, model });
    if (model) this.models.set(agentThreadId, model);
    this.events.step(id, { action: 'other', title: `Ask the helper agent ${name}`, detail: null, output: null, state: 'done' });
  }

  private show(id: string, step: Omit<Step, 'output' | 'state'>) {
    const { action, title, detail, note = null, helper = null } = step;
    this.steps.set(id, { action, title, detail, note, helper, output: null, state: 'working' });
    this.events.step(id, this.steps.get(id)!);
  }

  private close(id: string, state: 'done' | 'failed', output: string | null, isEndKnown = true) {
    const step = this.steps.get(id);
    if (!step) return;
    const closed = { ...step, state, output: output || step.output };
    this.steps.set(id, closed);
    this.events.step(id, closed, isEndKnown);
  }

  /** Codex counts per thread and from its beginning. Of a thread that goes on it first tells what there was already. */
  private count(threadId: string, { total, last }: { total: Tokens; last: Tokens }, isNow: boolean) {
    const before = this.counted.get(threadId);
    this.counted.set(threadId, total);
    if (!isNow) return;
    const from = before ?? each((field) => total[field] - last[field]);
    const added = each((field) => Math.max(0, total[field] - from[field]));
    if (FIELDS.every((field) => added[field] === 0)) return;
    const model = this.models.get(threadId) ?? this.modelId;
    const dollars = dollarsFor(model, added);
    this.used = each((field) => this.used[field] + added[field]);
    this.dollars = dollars === null || this.dollars === null ? null : this.dollars + dollars;
    this.events.model(this.nameOf(model));
    const usage: Usage = { inputTokens: this.used.inputTokens, cachedTokens: this.used.cachedInputTokens, outputTokens: this.used.outputTokens, dollars: this.dollars };
    this.events.usage(usage);
  }

  /** Throws when the turn did not end well. */
  result({ status, error }: CodexEnd, wasStopped: boolean, freeAt: number | null = null, /** Puffin ended the turn, to give it a message. */ isCut = false) {
    if (status === 'completed') for (const name of [null, ...[...this.helpers.values()].map(({ name }) => name)]) this.endSilent(name);
    if (status === 'completed' || (isCut && status === 'interrupted' && !wasStopped)) return;
    if (wasStopped) throw new ProblemError('agent-failed', 'Codex stopped in the middle of its work.', 'Choose Continue to go on.');
    if (error) throw problemFor(error, freeAt);
    throw new ProblemError('agent-failed', 'Codex broke off its work by itself.', 'Choose Continue to go on.');
  }
}

/** The limit of a subscription, or one that the user set for their account. */
export const isAtLimit = ({ error }: CodexEnd) => {
  const kind = kindOf(error);
  return kind === 'usageLimitExceeded' || kind === 'sessionBudgetExceeded' || kind?.endsWith('SpendLimitExceeded') === true;
};
const kindOf = (error: CodexEnd['error']) => {
  const info = error?.codexErrorInfo;
  return typeof info === 'string' ? info : Object.keys(info ?? {})[0];
};

function problemFor(error: NonNullable<CodexEnd['error']>, freeAt: number | null): ProblemError {
  const { message, codexErrorInfo: info } = error;
  const kind = kindOf(error);
  const status = typeof info === 'object' && info ? Object.values(info)[0]?.httpStatusCode : null;
  if (kind === 'unauthorized' || status === 401) return notSignedIn();
  const failed = (text: string, fix: string) => new ProblemError('agent-failed', text, fix);
  if (kind === 'usageLimitExceeded') return atLimit('Codex', message, freeAt ?? againAt(message, new Date()));
  if (kind?.endsWith('SpendLimitExceeded') || kind === 'sessionBudgetExceeded') return new ProblemError('agent-at-limit', `A spending limit of your OpenAI account is reached. ${message}`, 'Raise it in your OpenAI account, then choose Continue.');
  if (kind === 'rateLimitExceeded' || kind === 'serverOverloaded' || status === 429) return failed('OpenAI is too busy for this at the moment.', 'Wait a minute, then choose Continue.');
  if (kind === 'contextWindowExceeded') return failed('This chat has become too long for the model.', 'Start a new chat, or choose a model with more room.');
  if (kind === 'modelNotFound') return failed('Codex cannot use this model with your account.', 'Choose another model, then choose Continue.');
  if (/^(http|response)/.test(kind ?? '')) return failed('Codex lost the connection with OpenAI.', 'Look at your internet connection, then choose Continue.');
  return failed(`Codex stopped: ${message}`, 'Choose Continue to try again.');
}
