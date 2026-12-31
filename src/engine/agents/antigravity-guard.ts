import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isInside, realPath } from '../paths.ts';
import { AgentGuard, ONLY_PLANNING, OWN_DATA, PASS, REFUSED, type Decision, type GuardTurn, type Known } from './agent-guard.ts';
import type { TurnEvents } from './agent.ts';
import { ADD_TOOL, approvalDetail, asksItself, describeTool, isOfBranches, isProposal, readsKeys, type ToolInput } from './claude-tools.ts';
import { refusesFile } from './given-files.ts';
import { isAllowed, ruleAbout, type UserRules } from './antigravity-rules.ts';
import { commandIn, type PatchedFile } from './codex-commands.ts';
import { ONLY_MAIN } from './puffin-tools.ts';
import { UNREADABLE } from './safeguarded.ts';

/** What Antigravity tells our hook, as far as we use it. */
export interface AgyCall {
  id: string;
  name: string;
  args: ToolInput;
  cwd: string;
  /** The conversation of a helper agent, or null. */
  helper: string | null;
}

/**
 * What our hook answers. "ask" leaves it to the user's own rules, and else Antigravity asks us;
 * "force_ask" always asks us; "judge" leaves it to the model that judges in Auto.
 */
export type AgyAnswer = { do: 'ask' | 'force_ask' | 'judge'; outside?: boolean } | { do: 'refuse'; reason: string };

const NO_INPUT = 'Puffin cannot check what goes into a command that runs. Stop it, and start it again with everything it needs.';
const ONLY_LOOKS = 'You only look. Read files, and use commands that read files or git; everything else is refused, so do not try it another way.';
/** What it has while it looks. */
const LOOKS = new Set(['read_file', 'update_steps', 'list_resources', 'read_resource']);
const WORKFLOW = 'This script can do everything that you can do on this computer, without another question.';
/** They change nothing outside the conversation. */
const HARMLESS = new Set(['ask_question', 'define_subagent', 'invoke_subagent', 'list_resources', 'manage_subagents', 'manage_task', 'read_resource', 'schedule', 'search_web', 'send_message', 'swarm', 'update_steps']);

const text = (input: ToolInput, name: string) => (typeof input[name] === 'string' ? input[name] : '');

/** The names of Antigravity's tools in those that we have words for. */
export function translated({ name, args }: Pick<AgyCall, 'name' | 'args'>): { tool: string; input: ToolInput } {
  const path = text(args, 'Path');
  switch (name) {
    case 'run_command':
      return { tool: 'Bash', input: { command: text(args, 'CommandLine'), description: text(args, 'toolSummary') } };
    case 'read_file':
      return { tool: 'Read', input: { file_path: path } };
    case 'write_file':
      return { tool: 'Write', input: { file_path: path, content: text(args, 'Content') } };
    case 'edit_file': {
      const edits = Array.isArray(args.Edits) ? (args.Edits as ToolInput[]) : [args];
      return { tool: 'Edit', input: { file_path: path, old_string: edits.map((edit) => text(edit, 'Target')).join('\n…\n'), new_string: edits.map((edit) => text(edit, 'Replacement')).join('\n…\n') } };
    }
    case 'search_web':
      return { tool: 'WebSearch', input: { query: text(args, 'query') } };
    case 'invoke_subagent':
      return { tool: 'Agent', input: { subagent_type: text(args, 'Role') || text(args, 'TypeName'), prompt: text(args, 'Prompt') } };
    case 'call_mcp_tool':
      return { tool: `mcp__${text(args, 'ServerName')}__${text(args, 'ToolName')}`, input: (args.Arguments ?? {}) as ToolInput };
    case 'run_workflow':
      return { tool: 'Run a workflow', input: args };
    default:
      return { tool: `Use the tool ${name}`, input: args };
  }
}

/** The check of Antigravity. A "no" to a question of its own ends the turn, so we ask in the hook where we can. */
export class AntigravityGuard extends AgentGuard {
  private readonly seen = new Map<string, AgyCall>();
  /** Files with a plan or notes, which Antigravity keeps beside the conversation. */
  notesFolder: string | null = null;

  constructor(
    turn: GuardTurn,
    dataFolder: string,
    modeId: string,
    events: Pick<TurnEvents, 'approve'>,
    /**
     * Whether the user's own allow rules count. "rewritten": they do not count, because a hook
     * of the project can change a command after ours has seen it, so that everything has to come past us again.
     */
    private readonly allowRules: 'none' | 'count' | 'rewritten',
    private readonly rulesOfUser: Omit<UserRules, 'hasAllow'>,
    private readonly nameOf: (conversation: string) => string,
  ) {
    super(turn, dataFolder, modeId, events);
  }

  seenCall = (id: string) => this.seen.get(id);

  isNote = ({ name, args }: Pick<AgyCall, 'name' | 'args'>) =>
    this.notesFolder !== null && ['write_file', 'edit_file', 'read_file'].includes(name) && isInside(realPath(this.notesFolder), realPath(resolve(this.folder, text(args, 'Path'))));

  async before(call: AgyCall): Promise<AgyAnswer> {
    this.seen.set(call.id, call);
    const command = call.name === 'run_command' ? commandIn(call.args.CommandLine) : null;
    const known: Known = { command, cwd: call.cwd || this.folder, helper: call.helper && this.nameOf(call.helper), isAgreed: false };
    const decision = await this.decide(call.id, known, async () => {
      const denied = this.rulesAbout(this.rulesOfUser.deny, call);
      if (denied?.isCertain) return { do: 'refuse', reason: `The user’s Antigravity settings do not allow this: ${denied.rule}. Do not try to do it another way.` };
      const first = await this.check(known, call);
      if (first.do === 'refuse') return first;
      const reason = known.wasAsked ? null : this.whyAskByRule(call);
      if (reason) return (await this.askFor(call, known, reason)) ? first : { do: 'refuse', reason: REFUSED };
      if (this.allowRules === 'count' && this.modeId !== 'plan') known.isAgreed ||= isAllowed(this.rulesOfUser.allow, { ...call, cwd: call.cwd || this.folder }, this.turn.repositories);
      const isLater = known.isAgreed || this.isUnasked;
      return isLater || (await this.agree(call.id, known)) ? first : { do: 'refuse', reason: REFUSED };
    });
    if (decision.do === 'refuse') return decision;
    if (this.modeId !== 'auto') return { do: this.allowRules === 'rewritten' && this.modeId !== 'full' ? 'force_ask' : 'ask' };
    // A command is only agreed here when the user said yes. Its sandbox has no network, so that `gh` cannot even read there, and git does not work in it.
    const isAgreed = command !== null && known.isAgreed;
    return { do: isAgreed ? 'force_ask' : 'judge', outside: isAgreed || (command !== null && /\b(git|gh|glab)\b/.test(command)) };
  }

  /** Antigravity asks. True when it may go on. */
  async onAsk(id: string, args: ToolInput): Promise<boolean> {
    const call = this.seen.get(id);
    if (!call) return false;
    // Another hook made something else of it.
    if (!isDeepStrictEqual(withoutOurs(args), withoutOurs(call.args)) && (await this.before({ ...call, args })).do === 'refuse') return false;
    const known = this.calls.get(id)!;
    if (known.isAgreed) return true;
    // In Auto the model that judges leaves this to the user.
    return (this.modeId === 'auto' ? this.askFor(this.seen.get(id)!, known, null) : this.agree(id, known)).catch(() => false);
  }

  private rulesAbout = (rules: string[], call: AgyCall) => ruleAbout(rules, { ...call, cwd: call.cwd || this.folder }, this.turn.repositories);

  /** Why the user's own rules want a question, wherever our answer would take their place. */
  private whyAskByRule(call: AgyCall): string | null {
    if (this.modeId === 'full' || this.modeId === 'auto') return null; // There Antigravity still judges them itself.
    const { deny, denyElsewhere, ask } = this.rulesOfUser;
    // Only here we have to overrule Antigravity's own judgement of these.
    const denied = this.allowRules === 'rewritten' ? this.rulesAbout([...deny, ...denyElsewhere], call) : null;
    if (denied) return `Your Antigravity settings refuse ${denied.rule}, and Puffin cannot be certain whether this is that.`;
    const asks = this.rulesAbout(ask, call);
    return asks && `Your Antigravity settings ask about ${asks.rule}.`;
  }

  private async check(known: Known, call: AgyCall): Promise<Decision> {
    const { name, args } = call;
    if (this.turn.isLook) return this.look(known, call);
    if (known.command !== null) return this.command(known, known.command);
    if (isUnreadable(call)) return (await this.askFor(call, known, UNREADABLE)) ? agreed(known) : { do: 'refuse', reason: REFUSED };
    if (this.isNote(call)) return agreed(known);
    if (name === 'write_file' || name === 'edit_file') {
      const file: PatchedFile = { path: text(args, 'Path'), kind: name === 'edit_file' || args.Overwrite === true || args.Append === true ? 'update' : 'add' };
      const decision = await this.change(known, [file], approvalDetail(this.folder, translated(call).input, null, this.beside));
      return decision.do === 'pass' ? agreed(known) : decision;
    }
    if (name === 'read_file') return this.read(known, call);
    if (translated(call).tool === ADD_TOOL) return call.helper ? { do: 'refuse', reason: ONLY_MAIN } : agreed(known); // It asks the user itself.
    if (isProposal(translated(call).tool)) return agreed(known); // It changes nothing.
    if (asksItself(translated(call).tool)) return agreed(known); // It asks by itself what the mode wants.
    if (isOfBranches(translated(call).tool)) return agreed(known); // One changes nothing, and the other asks by itself.
    if (this.isUnasked) return PASS;
    if (name === 'manage_task' && args.Action === 'send_input') return { do: 'refuse', reason: NO_INPUT };
    if (name === 'run_workflow') return !this.asksUnreadable || (await this.askFor(call, known, WORKFLOW)) ? agreed(known) : { do: 'refuse', reason: REFUSED };
    return HARMLESS.has(name) ? agreed(known) : PASS;
  }

  /** Nobody is there to answer, so what would ask is refused. The wall around it does not close the network. */
  private async look(known: Known, call: AgyCall): Promise<Decision> {
    const no: Decision = { do: 'refuse', reason: ONLY_LOOKS };
    if (isUnreadable(call)) return no;
    if (known.command !== null) {
      if (this.does(known.command, known.cwd) !== 'reads') return no;
      const decision = await this.command(known, known.command);
      return decision.do === 'refuse' ? decision : agreed(known);
    }
    if (call.name === 'read_file') return this.read(known, call);
    return LOOKS.has(call.name) || this.isNote(call) || isProposal(translated(call).tool) ? agreed(known) : no;
  }

  private async read(known: Known, call: AgyCall): Promise<Decision> {
    const path = realPath(resolve(known.cwd, text(call.args, 'Path')));
    const closed = this.isOwnData(path) ? OWN_DATA : refusesFile(this.turn.files, path, false);
    if (closed) return { do: 'refuse', reason: closed };
    const isAsked = !this.isUnasked && (this.modeId !== 'guarded' || this.isOn('outside'));
    const reason = isAsked ? readsKeys(this.folder, 'Read', { path }) : null;
    if (reason && !(await this.askFor(call, known, reason))) return { do: 'refuse', reason: REFUSED };
    return agreed(known);
  }

  /** What only the mode decides. */
  private async agree(id: string, known: Known): Promise<boolean> {
    const call = this.seen.get(id)!;
    const { name, args } = call;
    if (known.command !== null) known.isAgreed = await this.onCommand(id, known.command, null);
    else if (name === 'call_mcp_tool') known.isAgreed = await this.onTool(text(args, 'ServerName'), text(args, 'ToolName'), translated(call).input, known.helper, known.at);
    else if (this.modeId === 'full' || !this.asksUnreadable) known.isAgreed = true;
    else await this.askFor(call, known, this.modeId === 'plan' ? ONLY_PLANNING : this.modeId === 'guarded' ? UNREADABLE : null);
    return known.isAgreed;
  }

  /** With the safeguards, a tool that Puffin does not know, and a script, ask as what it cannot read. */
  private get asksUnreadable() {
    return this.modeId !== 'guarded' || this.isOn('unreadable');
  }

  private async askFor(call: AgyCall, known: Known, reason: string | null): Promise<boolean> {
    const { tool, input } = isUnreadable(call) ? { ...translated(call), input: call.args } : translated(call);
    known.wasAsked = true;
    const allowed = await this.approve({ title: describeTool(this.folder, tool, input).title, detail: known.command ?? approvalDetail(this.folder, input, null, this.beside), reason, helper: known.helper, byAgent: reason === null, inAuto: !isUnreadable(call) }, known.at);
    known.isAgreed = allowed;
    return allowed;
  }
}

/** Then nothing could be checked, so it asks in every mode. */
const isUnreadable = ({ name, args }: AgyCall) => (name === 'run_command' ? commandIn(args.CommandLine) === null : ['write_file', 'edit_file', 'read_file'].includes(name) && typeof args.Path !== 'string');

function agreed(known: Known): Decision {
  known.isAgreed = true;
  return PASS;
}

/** Without what we set ourselves, and what only says something about a command. */
const withoutOurs = (args: ToolInput) => ({ ...args, BypassSandbox: null, toolSummary: null });
