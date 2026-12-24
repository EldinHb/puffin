import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { sendsSomething } from '../guard.ts';
import { logFault } from '../log.ts';
import { isInside, realPath } from '../paths.ts';
import { changesOneOf, changesSomething, destroys, destroysFiles, needsGitTool } from '../risks.ts';
import { SENDS_REASON, type Always, type TurnEvents, type TurnRepository } from './agent.ts';
import { approvalDetail, describeTool, type ToolInput } from './claude-tools.ts';
import { closedPlace, filesInPatch, isPatchCommand, ruleFor, whatItDoes, type PatchedFile } from './codex-commands.ts';
import type { GitPlaces } from './places.ts';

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

/**
 * What holds commands in while Codex runs them. "sandbox": the user turned it on. "auto": the one that
 * Codex wants for its own judgement; a command leaves it when the reviewing model agrees. Null: nothing.
 */
export type Wall = 'sandbox' | 'auto' | null;

export type Decision = { do: 'pass' } | { do: 'run'; command: string } | { do: 'refuse'; reason: string };

const PASS: Decision = { do: 'pass' };
export const REFUSED = 'The user did not allow this. Do not try to do it another way.';
const STOPPED = 'The user stopped the turn.';
const NO_PUSH = 'Commands cannot push here. Use the tool push of the MCP server puffin: Puffin shows the user what goes where, and pushes after their yes.';
const NO_TOKEN = 'In the sandbox `gh` cannot use the token in your environment (GH_TOKEN). Tell the user: run `gh auth login` in a terminal, or turn the sandbox off for this project.';
const USE_PATCH_TOOL = 'Use the tool apply_patch for this, not a command.';
const ONLY_PLANNING = 'The agent is planning and should change nothing. This can change something.';
const NO_CHECKPOINT = 'There is no checkpoint, so you cannot get back what this changes.';
const WORKTREE_REASON = 'This is another worktree, and checkpoints do not hold what is in it. A yes counts for all of it until the turn ends.';
const HOOK_REASON = 'A hook in the Codex settings starts this script by itself, outside any sandbox. After a yes, what is in it can do everything that you can do on this computer, without another question.';
const LEAVES = 'It runs outside the sandbox: after a yes it can do everything that you can do on this computer, also on the network.';
const AGAIN = 'The user allowed this command. Run exactly the same command again, with sandbox_permissions set to require_escalated. The user is not asked again.';
/** An allow rule of the user would take a command out of the sandbox. With this in front no rule fits. */
const STAY = ':>/dev/null;';

export const withoutPrefix = (command: string) => (command.startsWith(STAY) ? command.slice(STAY.length) : command);

interface Known {
  /** Null when it is not a command. */
  command: string | null;
  cwd: string;
  helper: string | null;
  /** The user said yes to exactly this call. */
  isAgreed: boolean;
}

export interface GuardTurn extends Pick<TurnRepository, 'folder' | 'repository' | 'hasCheckpoint' | 'sandbox' | 'allowRules'> {
  places: GitPlaces;
  /** Files that the user's own hooks start. */
  hookScripts: string[];
  /** The user signs in to GitHub with a variable that the sandbox does not get. */
  hasToken: boolean;
}

/**
 * Looks at every tool call of Codex, also those of helper agents, in a hook that runs before it. What
 * has to be asked in any mode is asked there, because a rule of the user can skip the question of
 * Codex itself. What only the mode decides, is decided when Codex asks, so that such a rule counts.
 */
export class CodexGuard {
  modeId: string;
  wall: Wall = null;
  private readonly calls = new Map<string, Known>();
  /** Worktrees in which the user agreed to work without a checkpoint. */
  private readonly worktrees = new Set<string>();
  private readonly rules: string[];
  /** Commands that the user agreed with in Auto, and that Codex still has to run outside its sandbox. */
  private readonly agreed = new Set<string>();

  constructor(
    private readonly turn: GuardTurn,
    private readonly dataFolder: string,
    modeId: string,
    private readonly events: Pick<TurnEvents, 'approve'>,
    /** Who answers when a command wants to leave the sandbox in Auto. */
    private readonly setReviewer: (reviewer: 'user' | 'auto_review') => Promise<void>,
    /** The name of a helper agent. */
    private readonly nameOf: (id: string) => string = () => 'helper agent',
  ) {
    this.modeId = modeId;
    this.rules = [...turn.allowRules];
  }

  /** A worktree that Puffin made in this turn, after the user agreed. */
  addWorktree(path: string) {
    this.turn.places.worktrees.push(path);
    this.worktrees.add(path);
  }

  async before(call: HookCall): Promise<Decision> {
    const { tool_name: tool, tool_input: input, tool_use_id: id, cwd } = call;
    const command = tool === 'Bash' && typeof input.command === 'string' ? withoutPrefix(input.command) : null;
    const known: Known = { command, cwd, helper: call.agent_id ? this.nameOf(call.agent_id) : null, isAgreed: false };
    this.calls.set(id, known);
    try {
      if (tool === 'apply_patch') return await this.patch(known, typeof input.command === 'string' ? input.command : '');
      return command === null ? PASS : await this.command(known, command);
    } catch (error) {
      if (error instanceof NotAllowed) return { do: 'refuse', reason: error.message };
      logFault('checking what an agent wants to do', error);
      return { do: 'refuse', reason: 'Puffin could not check what this changes, so it does not run.' };
    }
  }

  /** After a command ended. In Auto the reviewing model takes over again when nothing is left to do for the user. */
  async after(id: string, hasWorked: boolean) {
    const call = this.calls.get(id);
    if (call?.command == null || !hasWorked || !this.agreed.delete(keyOf(call)) || this.agreed.size || this.modeId !== 'auto') return;
    await this.setReviewer('auto_review');
  }

  private async command(call: Known, command: string): Promise<Decision> {
    const refused = this.refusal(call, command);
    if (refused) return { do: 'refuse', reason: refused };
    const run: Decision = this.turn.sandbox ? { do: 'run', command: STAY + command } : PASS;
    if (this.modeId === 'full') return run;
    if (this.agreed.has(keyOf(call))) {
      call.isAgreed = true;
      return run;
    }

    const sending = this.turn.sandbox ? null : sendsSomething(command);
    const sends = sending !== null && sending.kind !== 'unclear';
    const reason = sends ? `${sending.reason} ${SENDS_REASON}` : changesOneOf(this.turn.hookScripts, command, call.cwd) ? HOOK_REASON : await this.losesWork(call, command);
    if (reason) {
      await this.ask(call, command, reason);
      if (!sends || this.wall !== 'auto') return run;
      // Codex keeps commands off the network here, and its reviewing model would judge what the user just decided.
      this.agreed.add(keyOf(call));
      await this.setReviewer('user');
      return { do: 'refuse', reason: AGAIN };
    }
    const does = whatItDoes(command, call.cwd, this.turn.folder, this.modeId === 'plan' ? [] : this.rules);
    if (does === 'reads' || this.modeId === 'auto') return run;
    if (this.modeId === 'plan') await this.ask(call, command, ONLY_PLANNING);
    // Within the sandbox Codex does not ask, so it is done here.
    else if (this.modeId === 'ask' && this.wall !== null) await this.ask(call, command, null);
    return run;
  }

  /** What never happens, whatever the user would say, with what the agent can do instead. */
  private refusal({ cwd }: Known, command: string): string | null {
    if (isPatchCommand(command)) return USE_PATCH_TOOL;
    // The copies of the chats are beside it, with a longer name.
    const namesData = command.split(this.dataFolder).slice(1).some((rest) => !/^[\w-]/.test(rest));
    if (namesData && !isInside(this.dataFolder, cwd)) return 'This is Puffin’s own data. It is not for agents.';
    if (!this.turn.sandbox) return null;
    if (this.turn.hasToken && /(^|[\s;&|(/])gh\s/.test(command)) return NO_TOKEN;
    return sendsSomething(command)?.kind === 'push' ? NO_PUSH : needsGitTool(command);
  }

  /** Why the user cannot get back what this command changes in the project. */
  private async losesWork({ cwd }: Known, command: string): Promise<string | null> {
    const { folder, repository, hasCheckpoint } = this.turn;
    if (repository && hasCheckpoint) return destroys(command, cwd, repository, [...this.worktrees]);
    return changesSomething(command, cwd, folder) ? NO_CHECKPOINT : null;
  }

  private async patch(call: Known, patch: string): Promise<Decision> {
    const files = filesInPatch(patch);
    if (!files) return PASS; // Codex refuses it.
    const { folder } = this.turn;
    const paths = files.map(({ path }) => realPath(resolve(call.cwd, path)));
    if (paths.some((path) => isInside(this.dataFolder, path) && !isInside(folder, path))) return { do: 'refuse', reason: 'This is Puffin’s own data. It is not for agents.' };
    if (this.modeId === 'full') return PASS;
    if (this.modeId === 'plan') return { do: 'refuse', reason: 'You are planning: change no files. Give the plan, and the user decides.' };
    const reason = await this.whyAskPatch(paths);
    if (!reason && this.modeId !== 'ask') return PASS;
    const { title } = describePatch(files);
    if (!(await this.approve({ title, detail: patch.replace(/^\s*\*\*\* (Begin|End) Patch\s*$/gm, '').trim(), reason, helper: call.helper }))) return { do: 'refuse', reason: REFUSED };
    call.isAgreed = true;
    for (const worktree of this.turn.places.worktrees) if (paths.some((path) => isInside(worktree, path))) this.worktrees.add(worktree);
    return PASS;
  }

  private async whyAskPatch(paths: string[]): Promise<string | null> {
    const { folder, repository, hasCheckpoint, places, hookScripts } = this.turn;
    if (paths.some((path) => hookScripts.some((script) => isInside(path, script)))) return HOOK_REASON;
    for (const path of paths) {
      // In Auto the reviewing model judges what is outside the project.
      const reason = this.modeId === 'auto' && !isInside(folder, path) ? null : closedPlace(folder, path);
      if (reason) return reason;
    }
    const inside = paths.filter((path) => isInside(folder, path));
    if (inside.some((path) => places.closed.some((closed) => isInside(closed, path)))) return 'Git or another project reads its settings here, and those can run commands.';
    if (!repository || !hasCheckpoint) return inside.some((path) => existsSync(path)) ? NO_CHECKPOINT : null;
    if (inside.some((path) => places.worktrees.some((worktree) => isInside(worktree, path) && !this.worktrees.has(worktree)))) return WORKTREE_REASON;
    return destroysFiles(repository, inside, [...this.worktrees]);
  }

  /** Codex asks before a command. True when it may run. */
  async onCommand(id: string, shown: string, note: string | null): Promise<boolean> {
    const call = this.calls.get(id) ?? { command: null, cwd: this.turn.folder, helper: null, isAgreed: false };
    const command = call.command ?? shown;
    if (this.wall === 'sandbox') {
      // Also in Full access: the user turned the sandbox on to hold everything in.
      const sending = sendsSomething(command);
      return this.approve({ title: 'Run a command outside the sandbox', detail: command, note, reason: [sending && `${sending.reason} ${SENDS_REASON}`, LEAVES].filter(Boolean).join(' '), helper: call.helper });
    }
    if (call.isAgreed || this.modeId === 'full') return true;
    const rules = this.modeId === 'plan' ? [] : this.rules;
    const does = call.command === null ? 'other' : whatItDoes(command, call.cwd, this.turn.folder, rules);
    if (does === 'reads' || (does === 'edits' && this.modeId === 'edits')) return true;
    return this.approve({ title: 'Run a command', detail: command, note, reason: this.modeId === 'plan' ? ONLY_PLANNING : null, helper: call.helper, always: this.always(command) });
  }

  /** Codex asks before a patch. The hook decided already, unless the patch leaves the sandbox. */
  async onPatch(id: string, files: string | null): Promise<boolean> {
    const call = this.calls.get(id);
    if (call?.isAgreed || (this.wall === null && call) || (this.modeId === 'full' && this.wall !== 'sandbox')) return true;
    return this.approve({ title: 'Change files outside the sandbox', detail: files ?? 'Codex does not say which files.', reason: 'The files are outside the project.', helper: call?.helper ?? null });
  }

  /** Codex asks before a tool of the user's MCP servers. */
  async onTool(server: string, tool: string, input: ToolInput): Promise<boolean> {
    if (this.modeId === 'full') return true;
    const rule = `tool:${server}/${tool}`;
    const isPlanning = this.modeId === 'plan';
    if (!isPlanning && this.rules.includes(rule)) return true;
    const { title } = describeTool(this.turn.folder, `mcp__${server}__${tool}`, input);
    const always: Always = { rule: `the tool ${tool} of ${server}, in this project`, rules: [rule], onChosen: () => void this.rules.push(rule) };
    return this.approve({ title, detail: approvalDetail(this.turn.folder, input, null), reason: isPlanning ? ONLY_PLANNING : null, ...(!isPlanning && { always }) });
  }

  private always(command: string): Always | undefined {
    const found = this.modeId === 'plan' ? null : ruleFor(command);
    return found ? { rule: found.words, rules: [found.rule], onChosen: () => void this.rules.push(found.rule) } : undefined;
  }

  /** Asks about a command, and notes the yes. Throws at a no. */
  private async ask(call: Known, command: string, reason: string | null): Promise<void> {
    const allowed = await this.approve({ title: 'Run a command', detail: command, reason, helper: call.helper, ...(reason === null && { always: this.always(command) }) });
    if (!allowed) throw new NotAllowed(REFUSED);
    call.isAgreed = true;
  }

  private approve(ask: Parameters<TurnEvents['approve']>[0]): Promise<boolean> {
    return this.events.approve(ask).catch(() => {
      throw new NotAllowed(STOPPED);
    });
  }
}

/** The message is for the agent. */
class NotAllowed extends Error {}

const keyOf = ({ command, cwd }: Known) => JSON.stringify([command, cwd]);

export function describePatch(files: PatchedFile[]): { title: string; detail: string } {
  const [first] = files;
  const title = files.length !== 1 ? 'Change files' : first!.kind === 'add' ? 'Write a file' : first!.kind === 'delete' ? 'Delete a file' : 'Change a file';
  return { title, detail: files.map(({ path }) => path).join('\n') };
}
