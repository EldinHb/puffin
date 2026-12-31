import { ProblemError } from '../../protocol/index.ts';
import type { Step, TurnEvents } from './agent.ts';
import { translated, type AgyCall } from './antigravity-guard.ts';
import { notSignedIn, usageOf, type Tokens } from './antigravity-program.ts';
import { ADD_TOOL, asksItself, describeTool, isOfBranches, isProposal, outputOf, type ToolInput } from './claude-tools.ts';
import { atLimit, restIn } from './subscription.ts';

/** What Antigravity tells during a turn, as far as we use it. */
export interface Update {
  sessionUpdate?: string;
  messageId?: string;
  content?: { type: string; text?: string };
  /** Of a helper agent, its conversation and a colon come before it. */
  toolCallId?: string;
  name?: string;
  status?: string;
  rawInput?: ToolInput;
  rawOutput?: string | { output?: string; exit_code?: number };
  _meta?: { antigravity?: { turnUsage?: Tokens } } | null;
}

export const bareId = (id: string) => id.slice(id.lastIndexOf(':') + 1);

/** Only for the agent itself, or shown in another way. */
const HIDDEN = new Set(['ask_question', 'define_subagent', 'list_resources', 'manage_subagents', 'read_resource', 'schedule', 'send_message', 'update_steps']);
/** An error of Antigravity comes as if the agent said it. */
const ERROR = /^\n⚠ ([\s\S]*)\n$/;
const NOTHING: Tokens = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0 };
const FIELDS = Object.keys(NOTHING) as (keyof Tokens)[];
const sum = (one: Tokens, other: Tokens) => Object.fromEntries(FIELDS.map((field) => [field, one[field] + (other[field] ?? 0)])) as unknown as Tokens;

/** Turns what Antigravity reports into text, steps, use and problems. */
export class AntigravityReader {
  /** The last thing that the agent said. A fork can start there. */
  messageId: string | null = null;
  private failure: string | null = null;
  private plan: string | null = null;
  private readonly begun = new Set<string>();
  private readonly steps = new Map<string, Step>();
  private readonly helpers = new Map<string, string>();
  /** Of the messages before this one, and of this one. */
  private before = NOTHING;
  private now = NOTHING;

  constructor(
    private readonly folder: string,
    /** The other repositories. One can come in later. */
    private readonly beside: string[],
    private readonly events: TurnEvents,
    private readonly modelId: string,
    private readonly modelName: string,
    private readonly isNote: (call: Pick<AgyCall, 'name' | 'args'>) => boolean,
  ) {
    events.chosenModel(modelName);
  }

  helperName = (conversation: string) => this.helpers.get(conversation) ?? 'helper agent';

  /** The plan that was written since the last time. */
  takePlan(): string | null {
    const { plan } = this;
    this.plan = null;
    return plan;
  }

  /** Our hook hears first of a tool. */
  start(call: AgyCall) {
    const { id, name, args, helper } = call;
    if (this.isNote(call)) {
      const { RequestFeedback: isPlan } = (args.ArtifactMetadata ?? {}) as { RequestFeedback?: boolean };
      if (isPlan && !helper && name === 'write_file' && typeof args.Content === 'string') this.plan = args.Content;
      return;
    }
    if (HIDDEN.has(name)) return;
    const { tool, input } = translated(call);
    if (isProposal(tool) || asksItself(tool)) return;
    const { action, title, detail, note } = name === 'manage_task' ? { action: 'other' as const, title: 'Look after a running command', detail: null, note: null } : describeTool(this.folder, tool, input, this.beside);
    const shown = tool.startsWith('mcp__') && tool !== ADD_TOOL && !isOfBranches(tool) && Object.keys(input).length ? JSON.stringify(input) : detail;
    this.put(id, { action, title, detail: shown, note: note || null, helper: helper && this.helperName(helper), output: null, state: 'working' });
  }

  refused(id: string, reason: string) {
    this.close(id, 'failed', reason);
  }

  /** The answer to a call for a helper has the name of its conversation. */
  helperStarted({ args }: AgyCall, result: string) {
    const conversation = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(result)?.[0];
    const name = args.Role ?? args.TypeName;
    if (conversation && typeof name === 'string') this.helpers.set(conversation, name);
  }

  update({ sessionUpdate, messageId, content, toolCallId, status, rawOutput, _meta }: Update) {
    this.events.alive();
    if (sessionUpdate === 'agent_message_chunk' && messageId && content?.text) this.text(messageId, content.text);
    if (sessionUpdate === 'usage_update' && _meta?.antigravity?.turnUsage) this.count(_meta.antigravity.turnUsage);
    if (!toolCallId || (status !== 'completed' && status !== 'failed')) return;
    this.failure = null;
    const output = typeof rawOutput === 'string' ? rawOutput : (rawOutput?.output ?? '');
    const hasFailed = status === 'failed' || (typeof rawOutput === 'object' && (rawOutput.exit_code ?? 0) !== 0);
    this.close(bareId(toolCallId), hasFailed ? 'failed' : 'done', outputOf(withoutFrame(output)), typeof rawOutput === 'object' && typeof rawOutput.exit_code === 'number');
  }

  private text(id: string, piece: string) {
    this.failure = this.begun.has(id) ? null : (ERROR.exec(piece)?.[1] ?? null);
    if (this.failure !== null) return;
    this.messageId = id;
    const isFirst = !this.begun.has(id);
    this.begun.add(id);
    this.events.text(id, isFirst ? piece.trimStart() : piece);
  }

  private put(id: string, step: Step, isEndKnown = true) {
    this.steps.set(id, step);
    this.events.step(id, step, isEndKnown);
  }

  private close(id: string, state: 'done' | 'failed', output: string | null, isEndKnown = true) {
    const step = this.steps.get(id);
    if (step) this.put(id, { ...step, state, output: output || step.output }, isEndKnown);
  }

  /** Antigravity counts for each message of ours from the beginning. */
  private count(tokens: Tokens) {
    if (FIELDS.reduce((total, field) => total + tokens[field] - this.now[field], 0) < 0) this.before = sum(this.before, this.now);
    this.now = tokens;
    this.events.model(this.modelName);
    this.events.usage(usageOf(this.modelId, sum(this.before, tokens)));
  }

  /** Antigravity is done with a message. Throws when that did not go well. */
  ended(stopReason: string, wasStopped: boolean) {
    this.before = sum(this.before, this.now);
    this.now = NOTHING;
    const { failure } = this;
    this.failure = null;
    if (wasStopped || stopReason === 'cancelled') throw new ProblemError('agent-failed', 'Antigravity stopped in the middle of its work.', 'Choose Continue to go on.');
    if (failure !== null) throw problemFor(failure);
    if (stopReason !== 'end_turn') throw new ProblemError('agent-failed', 'Antigravity broke off its work by itself.', 'Choose Continue to go on.');
  }
}

/** Around the output of a command Antigravity puts text that is only for the agent itself. */
const withoutFrame = (output: string) =>
  output
    .replace(/^A pre-tool hook changed the arguments[^\n]*\n\n/, '')
    .replace(/^Command exited with code \d+\.\n\n(Command output:\n|No output from the command\.$)/, '')
    .replaceAll('\r\n', '\n')
    // A progress bar writes over itself.
    .replace(/[^\n]*\r(?!\n)/g, '');

function problemFor(message: string): ProblemError {
  const status = Number(/Error (\d{3})\b/.exec(message)?.[1]);
  const isOfGoogle = /^agent executor error: (?:[^:]*: )?Error \d{3}, Message: /.test(message); // Not one that a tool or a server got.
  const said = /Message: ([\s\S]*?)(?:, Status: |$)/.exec(message)?.[1] ?? message.replace(/^agent executor error: /, '');
  const failed = (text: string, fix: string) => new ProblemError('agent-failed', text, fix);
  if (status === 401 && isOfGoogle) return notSignedIn();
  if (/quota|usage limit|limit reached|credits/i.test(said)) {
    const rest = restIn(message);
    return atLimit('Antigravity', said, rest && Date.now() + rest);
  }
  if (status === 429 || status === 503) return failed('Google is too busy for this at the moment.', 'Wait a minute, then choose Continue.');
  if (/token count|context (window|length)/i.test(said)) return failed('This chat has become too long for the model.', 'Start a new chat, or choose a model with more room.');
  if (status === 404) return failed('Antigravity cannot use this model with your account.', 'Choose another model, then choose Continue.');
  if (/network|connection/i.test(said)) return failed('Antigravity lost the connection with Google.', 'Look at your internet connection, then choose Continue.');
  return failed(`Antigravity stopped: ${said}`, 'Choose Continue to try again.');
}
