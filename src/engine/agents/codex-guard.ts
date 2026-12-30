import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { realPath } from '../paths.ts';
import { AgentGuard, NOT_ALONE, OWN_DATA, PASS, REFUSED, withoutPrefix, type Decision, type GuardTurn, type Known } from './agent-guard.ts';
import type { TurnEvents } from './agent.ts';
import { approvalDetail, type ToolInput } from './claude-tools.ts';
import { commandIn, filesInPatch, isPatchCommand } from './codex-commands.ts';
import { refusesFile } from './given-files.ts';
import { UNREADABLE } from './safeguarded.ts';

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
    'update_plan|request_user_input|tool_search|webrun|image_genimagegen|clock(curr_time|sleep)|(get|create|update)_goal|get_context_remaining|new_context',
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
    /** The name of a helper agent. */
    private readonly nameOf: (id: string) => string = () => 'helper agent',
  ) {
    super(turn, dataFolder, modeId, events);
  }

  before({ tool_name: tool, tool_input: input, tool_use_id: id, cwd, agent_id: helper }: HookCall): Promise<Decision> {
    const given = commandIn(input.command);
    const command = tool === 'Bash' && given !== null ? withoutPrefix(given) : null;
    const known: Known = { command, cwd, helper: helper ? this.nameOf(helper) : null, isAgreed: false };
    return this.decide(id, known, async () => {
      if (this.turn.isAlone && !ALONE_TOOL.test(tool)) return { do: 'refuse', reason: NOT_ALONE };
      // In Auto a patch in a command is Codex's own business. It still has to be read where a repository may only be read.
      const takesPatch = this.isOwnCheck && this.turn.repositories.every(({ access }) => access === 'change');
      if (command !== null) return isPatchCommand(command) && !takesPatch ? { do: 'refuse', reason: USE_PATCH_TOOL } : this.command(known, command);
      const files = tool === 'apply_patch' && typeof input.command === 'string' ? filesInPatch(input.command) : null;
      if (files) return this.change(known, files, (input.command as string).replace(/^\s*\*\*\* (Begin|End) Patch\s*$/gm, '').trim());
      if (tool === 'view_image' && typeof input.path === 'string') return this.look(known, input.path);
      return RUNS_NOTHING.test(tool) || OF_SERVER.test(tool) ? PASS : this.unreadable(known, tool, input);
    });
  }

  /**
   * Codex reads a picture itself, where no rule of a command holds, so what is closed to its commands is held
   * here. A leading `~` counts both ways: whether Codex reads it as the home folder or as a name.
   */
  private look({ cwd }: Known, given: string): Decision {
    for (const path of [given, given.replace(/^~(?=\/|$)/, homedir())].map((one) => realPath(resolve(cwd, one)))) {
      const closed = this.isOwnData(path) ? OWN_DATA : refusesFile(this.turn.files, path, false);
      if (closed) return { do: 'refuse', reason: closed };
    }
    return PASS;
  }

  /** Asks in every mode, also in Full access: what holds there too, such as a repository that agents may only read, could not be checked. */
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
