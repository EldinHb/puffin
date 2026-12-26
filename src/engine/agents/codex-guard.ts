import { AgentGuard, NOT_ALONE, PASS, withoutPrefix, type Decision, type GuardTurn, type Known } from './agent-guard.ts';
import type { TurnEvents } from './agent.ts';
import type { ToolInput } from './claude-tools.ts';
import { filesInPatch, isPatchCommand } from './codex-commands.ts';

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
const ALONE_TOOL = /^(Bash|apply_patch|update_plan|mcp__puffin__propose_\w+)$/;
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
    const text = typeof input.command === 'string' ? input.command : '';
    const command = tool === 'Bash' && typeof input.command === 'string' ? withoutPrefix(text) : null;
    const known: Known = { command, cwd, helper: helper ? this.nameOf(helper) : null, isAgreed: false };
    return this.decide(id, known, async () => {
      if (this.turn.isAlone && !ALONE_TOOL.test(tool)) return { do: 'refuse', reason: NOT_ALONE };
      if (command !== null) return isPatchCommand(command) ? { do: 'refuse', reason: USE_PATCH_TOOL } : this.command(known, command);
      const files = tool === 'apply_patch' ? filesInPatch(text) : null; // Codex refuses what is not a patch.
      return files ? this.change(known, files, text.replace(/^\s*\*\*\* (Begin|End) Patch\s*$/gm, '').trim()) : PASS;
    });
  }

  /** Codex asks before a patch. The hook decided already, unless the patch leaves the sandbox. */
  async onPatch(id: string, files: string | null): Promise<boolean> {
    const call = this.calls.get(id);
    if (call?.isAgreed || (this.wall === null && call) || (this.modeId === 'full' && this.wall !== 'sandbox')) return true;
    return this.approve({ title: 'Change files outside the sandbox', detail: files ?? 'Codex does not say which files.', reason: 'The files are outside the project.', helper: call?.helper ?? null });
  }
}
