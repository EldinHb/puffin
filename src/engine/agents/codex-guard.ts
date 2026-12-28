import { AgentGuard, NOT_ALONE, PASS, REFUSED, UNREADABLE, withoutPrefix, type Decision, type GuardTurn, type Known } from './agent-guard.ts';
import type { TurnEvents } from './agent.ts';
import { approvalDetail, type ToolInput } from './claude-tools.ts';
import { commandIn, filesInPatch, isPatchCommand } from './codex-commands.ts';

/** What Codex tells our hook, as far as we use it. */
export interface HookCall {
  hook_event_name: string;
  tool_name: string;
  tool_input: ToolInput;
  tool_use_id: string;
  tool_response?: unknown;
  cwd: string;
  agent_id?: string;
}

/** What an agent has while Puffin runs it by itself. */
const ALONE_TOOL = /^(Bash|apply_patch|update_plan|mcp__puffin__(propose|team)_\w+)$/;
/**
 * Tools of Codex that start no program and change no file of a project, by the names that the hook gets: that of
 * the group and that of the tool, without anything between. What helper agents do comes by the hook too.
 */
const RUNS_NOTHING = new RegExp(
  `^(${[
    'update_plan|request_user_input|view_image|tool_search|webrun|image_genimagegen|clock(curr_time|sleep)|(get|create|update)_goal|get_context_remaining|new_context',
    'list_mcp_resources|list_mcp_resource_templates|read_mcp_resource|list_available_plugins_to_install',
    '(collaboration|multi_agent_v1)?(spawn_agent|wait_agent|send_message|followup_task|interrupt_agent|list_agents|send_input|resume_agent|close_agent|wait)',
  ].join('|')})$`,
);
/** Codex asks about these itself, and `onTool` answers. */
const OF_SERVER = /^mcp__/;
const USE_PATCH_TOOL = 'Use the tool apply_patch for this, not a command.';

/** The check of Codex, which does everything with commands and patches. */
export class CodexGuard extends AgentGuard {
  constructor(
    turn: GuardTurn,
    dataFolder: string,
    modeId: string,
    events: Pick<TurnEvents, 'approve'>,
    setReviewer: (reviewer: 'user' | 'auto_review') => Promise<void>,
    /** The name of a helper agent. */
    private readonly nameOf: (id: string) => string = () => 'helper agent',
  ) {
    super(turn, dataFolder, modeId, events, setReviewer);
  }

  before({ tool_name: tool, tool_input: input, tool_use_id: id, cwd, agent_id: helper }: HookCall): Promise<Decision> {
    const given = commandIn(input.command);
    const command = tool === 'Bash' && given !== null ? withoutPrefix(given) : null;
    const known: Known = { command, cwd, helper: helper ? this.nameOf(helper) : null, isAgreed: false };
    return this.decide(id, known, async () => {
      if (this.turn.isAlone && !ALONE_TOOL.test(tool)) return { do: 'refuse', reason: NOT_ALONE };
      if (command !== null) return isPatchCommand(command) ? { do: 'refuse', reason: USE_PATCH_TOOL } : this.command(known, command);
      const files = tool === 'apply_patch' && typeof input.command === 'string' ? filesInPatch(input.command) : null;
      if (files) return this.change(known, files, (input.command as string).replace(/^\s*\*\*\* (Begin|End) Patch\s*$/gm, '').trim());
      return RUNS_NOTHING.test(tool) || OF_SERVER.test(tool) ? PASS : this.unreadable(known, tool, input);
    });
  }

  /** Asks in every mode, also in Full access: what holds there too, such as Puffin's own data, could not be checked. */
  private async unreadable(call: Known, tool: string, input: ToolInput): Promise<Decision> {
    if (this.turn.isAlone) return { do: 'refuse', reason: NOT_ALONE };
    const title = tool === 'Bash' ? 'Run a command' : tool === 'apply_patch' ? 'Change files' : `Use the tool ${tool} of Codex`;
    call.wasAsked = true;
    if (!(await this.approve({ title, detail: approvalDetail(this.folder, input, null, this.beside), reason: UNREADABLE, helper: call.helper }, call.at))) return { do: 'refuse', reason: REFUSED };
    call.isAgreed = true;
    return PASS;
  }

  /** Codex asks before a patch. The hook decided already, unless the patch leaves the sandbox. */
  async onPatch(id: string, files: string | null): Promise<boolean> {
    const call = this.calls.get(id);
    if (call?.isAgreed || (this.wall === null && call) || (this.modeId === 'full' && this.wall !== 'sandbox')) return true;
    return this.approve({ title: 'Change files outside the sandbox', detail: files ?? 'Codex does not say which files.', reason: 'The files are outside the project.', helper: call?.helper ?? null });
  }
}
