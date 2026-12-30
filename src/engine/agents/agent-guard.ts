import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { isCertain, sendsSomething } from '../guard.ts';
import { logFault } from '../log.ts';
import { folded, isInside, realPath } from '../paths.ts';
import { changesIn, changesOneOf, changesSomething, destroys, destroysFiles, needsGitTool, worksIn } from '../risks.ts';
import { OTHERS_REASON, SENDS_REASON, THEIRS_REASON, type Always, type TurnEvents, type TurnInput, type TurnRepository } from './agent.ts';
import { choiceFor, isChosen } from './chat-choice.ts';
import { placeOf } from './claude-rules.ts';
import { approvalDetail, describeTool, type ToolInput } from './claude-tools.ts';
import { namesKeptPlace } from '../kept.ts';
import { refusesCommand, refusesFile, type GivenFiles } from './given-files.ts';
import { closedPlace, isNothing, ruleFor, whatItDoes, type PatchedFile } from './codex-commands.ts';
import { askedBy, commandConcerns, fileConcerns, HOOK_REASON, NO_CHECKPOINT, SETTINGS_REASON, TOOL_REASON, WORKTREE_REASON, type Surroundings } from './safeguarded.ts';
import type { TurnPlaces } from './places.ts';

/**
 * What holds commands in while Codex runs them. "sandbox": the user turned it on. "auto": the one that
 * Codex wants for its own judgement; a command leaves it when the reviewing model agrees. Null: nothing.
 */
export type Wall = 'sandbox' | 'auto' | null;

export type Decision = { do: 'pass' } | { do: 'run'; command: string } | { do: 'refuse'; reason: string };

export const PASS: Decision = { do: 'pass' };
export const REFUSED = 'The user did not allow this. Do not try to do it another way.';
const STOPPED = 'The user stopped the turn.';
export const OWN_DATA = 'This is Puffin’s own data. It is not for agents.';
/** Said to an agent that Puffin runs by itself. */
export const NOT_ALONE = 'This is not there while Puffin lets you work by itself. Do it with the files and commands in your copy, or say what you could not do.';
const NO_PUSH = 'Commands cannot push here. Use the tool push of the MCP server puffin: Puffin shows the user what goes where, and pushes after their yes.';
const NO_TOKEN = 'In the sandbox `gh` cannot use the token in your environment (GH_TOKEN). Tell the user: run `gh auth login` in a terminal, or turn the sandbox off for this project.';
export const ONLY_PLANNING = 'The agent is planning and should change nothing. This can change something.';
const LEAVES = 'It runs outside the sandbox: after a yes it can do everything that you can do on this computer, also on the network.';
/** An allow rule of the user would take a command out of the sandbox. With this in front no rule fits. */
const STAY = ':>/dev/null;';

export const withoutPrefix = (command: string) => (command.startsWith(STAY) ? command.slice(STAY.length) : command);

export interface Known {
  /** Null when it is not a command. */
  command: string | null;
  cwd: string;
  helper: string | null;
  /** The user said yes to exactly this call. */
  isAgreed: boolean;
  /** The user saw a question about it. */
  wasAsked?: boolean;
  /** The repository in which it happens. */
  at?: GuardRepository;
}

export type GuardRepository = Pick<TurnRepository, 'id' | 'name' | 'folder' | 'origin' | 'repository' | 'access' | 'hasCheckpoint' | 'allowRules' | 'chatRules' | 'isOfOthers'>;

export interface GuardTurn {
  /** The agent starts in the first. One that is added later comes in here too. */
  repositories: GuardRepository[];
  /** For all of them. */
  sandbox: boolean;
  places: Pick<TurnPlaces, 'worktrees' | 'closed'>;
  /** Files that the user's own hooks start. */
  hookScripts: string[];
  /** The user signs in to GitHub with a variable that the sandbox does not get. */
  hasToken: boolean;
  /** As in `TurnInput`. */
  isAlone?: boolean;
  isLook?: boolean;
  unattended?: boolean;
  files?: Pick<GivenFiles, 'folder' | 'all'>;
  isSafeguardOn?: TurnInput['isSafeguardOn'];
}

/**
 * Looks at every tool call of an agent, also those of its helpers, in a hook that runs before it. What
 * Puffin asks is asked there, because a rule of the user can skip the question of the agent itself. What
 * only the mode decides, is decided when the agent asks, so that such a rule counts.
 *
 * In Full access and in the agent's own Auto, Puffin asks nothing and judges nothing: there only what the
 * user set holds (`refusal`), and what the agent itself hands to the user is shown.
 */
export abstract class AgentGuard {
  modeId: string;
  wall: Wall = null;
  protected readonly calls = new Map<string, Known>();
  /** Worktrees in which the user agreed to work without a checkpoint. */
  private readonly worktrees = new Set<string>();
  /** What the user allowed for good, by the id of the repository in which it counts. */
  private readonly rules = new Map<string, string[]>();
  /** Puffin's data folder where it really is, and as it was given. A command can name both. */
  private readonly ownFolders: string[];

  constructor(
    protected readonly turn: GuardTurn,
    dataFolder: string,
    modeId: string,
    private readonly events: Pick<TurnEvents, 'approve'>,
  ) {
    this.modeId = modeId;
    this.ownFolders = [...new Set([realPath(dataFolder), dataFolder])];
  }

  /** The agent's own Auto. A run that Puffin starts by itself is none that the user chose. */
  get isOwnCheck() {
    return this.modeId === 'auto' && !this.turn.isAlone;
  }

  protected get isUnasked() {
    return this.modeId === 'full' || this.isOwnCheck;
  }

  /** The user lets agents at Puffin's own data and kept files in Auto and Full access. Not in the sandbox, and not in work that Puffin began. */
  get seesOwnData() {
    return this.isUnasked && !this.turn.sandbox && !this.turn.isAlone && !this.turn.isLook && !this.turn.unattended;
  }

  protected isOn(id: Parameters<NonNullable<TurnInput['isSafeguardOn']>>[0]) {
    return this.turn.isSafeguardOn?.(id) ?? true;
  }

  private get surroundings(): Surroundings {
    const { repositories, hookScripts, places } = this.turn;
    return { repositories, hookScripts, closed: places.closed, worktrees: places.worktrees, agreed: this.worktrees };
  }

  /** Where the agent starts. */
  protected get folder() {
    return this.turn.repositories[0]!.folder;
  }

  /** The folders beside it. */
  protected get beside() {
    return this.turn.repositories.slice(1).map(({ folder }) => folder);
  }

  private get folders() {
    return [this.folder, ...this.beside];
  }

  /** What the user allowed for this chat. It is for the agent they talk to: a helper agent of it asks each time. */
  private get chatRules() {
    return this.turn.repositories.flatMap(({ chatRules }) => chatRules ?? []);
  }

  private repositoryAt = (path: string) => this.turn.repositories.find(({ folder }) => isInside(folder, path));

  /** The repository in which a command works, as far as that can be read in it. */
  private whereIs({ command, cwd }: Known): GuardRepository {
    const folder = command === null ? undefined : placeOf(command, cwd, [this.folder, ...this.beside])?.folder;
    return this.repositoryAt(folder ?? realPath(cwd)) ?? this.turn.repositories[0]!;
  }

  private rulesOf({ id, allowRules }: GuardRepository): string[] {
    if (!this.rules.has(id)) this.rules.set(id, [...allowRules]);
    return this.rules.get(id)!;
  }

  /** The rules that count for a command: those of the one repository in which all of it happens. */
  private rulesFor(command: string, cwd: string): string[] {
    if (this.modeId === 'plan') return [];
    if (!this.beside.length) return this.rulesOf(this.turn.repositories[0]!);
    const place = placeOf(command, cwd, [this.folder, ...this.beside]);
    return place ? this.rulesOf(this.repositoryAt(place.folder)!) : [];
  }

  /** Where the agent may change files. */
  private get writable() {
    return this.turn.repositories.filter(({ access }) => access === 'change');
  }

  protected does = (command: string, cwd: string) => whatItDoes(command, cwd, this.writable.map(({ folder }) => folder), this.rulesFor(command, cwd), this.turn.files?.folder);

  /** A worktree that Puffin made in this turn, after the user agreed. */
  addWorktree(path: string) {
    this.turn.places.worktrees.push(path);
    this.worktrees.add(path);
  }

  /** Notes a tool call, and does what is needed before it. A fault does not let it go on. */
  protected async decide(id: string, known: Known, work: () => Promise<Decision>): Promise<Decision> {
    this.calls.set(id, known);
    known.at ??= this.whereIs(known);
    try {
      return await work();
    } catch (error) {
      if (error instanceof NotAllowed) return { do: 'refuse', reason: error.message };
      logFault('checking what an agent wants to do', error);
      return { do: 'refuse', reason: 'Puffin could not check what this changes, so it does not run.' };
    }
  }

  protected async command(call: Known, command: string): Promise<Decision> {
    const refused = this.refusal(call, command);
    if (refused) return { do: 'refuse', reason: refused };
    const run: Decision = this.turn.sandbox ? { do: 'run', command: STAY + command } : PASS;
    if (this.isUnasked) return run;
    if (this.modeId === 'guarded') {
      const reason = await this.safeguarded(call, command);
      if (reason) await this.ask(call, command, reason);
      return run;
    }

    const sending = this.turn.sandbox ? null : sendsSomething(command);
    const sends = isCertain(sending) || sending?.kind === 'maybe';
    const isTheirs = !this.turn.sandbox && this.turn.repositories.some(({ folder, origin }) => folder !== origin && worksIn(command, call.cwd, origin));
    const reason = sends ? (isCertain(sending) ? `${sending.reason} ${SENDS_REASON}` : sending.reason) : isTheirs ? THEIRS_REASON : changesOneOf(this.turn.hookScripts, command, call.cwd) ? HOOK_REASON : this.runsOthers(call, command) ? OTHERS_REASON : await this.losesWork(call, command);
    if (reason) {
      await this.ask(call, command, reason);
      return run;
    }
    if (this.does(command, call.cwd) === 'reads') return run;
    if (this.modeId === 'plan') await this.ask(call, command, ONLY_PLANNING);
    // Within the sandbox Codex does not ask, so it is done here.
    else if (this.modeId === 'ask' && this.wall !== null) await this.ask(call, command, null);
    return run;
  }

  /** Why Puffin's safeguards ask about this command, or null. */
  private async safeguarded(call: Known, command: string): Promise<string | null> {
    // What the user allowed for this chat is for the agent they talk to.
    const isAllowed = call.helper === null && (await isChosen(this.chatRules, command, call.cwd, this.folders));
    const concerns = await commandConcerns(command, call.cwd, this.surroundings);
    return askedBy(isAllowed ? concerns.filter(({ id }) => id !== 'push' && id !== 'post') : concerns, (id) => this.isOn(id));
  }

  /** What never happens, whatever the user would say, with what the agent can do instead. */
  private refusal({ cwd }: Known, command: string): string | null {
    if (!this.seesOwnData && (namesKeptPlace(command) || namesOwnData(command, cwd, this.ownFolders))) return OWN_DATA;
    const given = refusesCommand(this.turn.files, command, cwd);
    if (given) return given;
    const closed = this.turn.repositories.find(({ access, folder, repository }) => access === 'read' && changesIn(command, cwd, repository ?? folder));
    if (closed) return onlyRead(closed);
    if (!this.turn.sandbox) return null;
    if (this.turn.hasToken && /(^|[\s;&|(/])gh\s/.test(command)) return NO_TOKEN;
    const refused = sendsSomething(command)?.kind === 'push' ? NO_PUSH : needsGitTool(command);
    return refused && this.turn.isAlone ? NOT_ALONE : refused; // It has no tool for it either.
  }

  private runsOthers = ({ cwd }: Known, command: string) => this.turn.repositories.some(({ isOfOthers }) => isOfOthers) && whatItDoes(command, cwd, []) !== 'reads';

  /** Why the user cannot get back what this command changes in the project. */
  private async losesWork({ cwd }: Known, command: string): Promise<string | null> {
    for (const { folder, repository, hasCheckpoint } of this.writable) {
      const reason = repository && hasCheckpoint ? await destroys(command, cwd, repository, [...this.worktrees]) : changesSomething(command, cwd, folder) ? NO_CHECKPOINT : null;
      if (reason) return reason;
    }
    return null;
  }

  /** A place of Puffin that is closed to the agent now. */
  protected isOwnData = (path: string) => !this.seesOwnData && (namesKeptPlace(path) || (isInside(this.ownFolders[0]!, path) && !this.repositoryAt(path)));

  /** `detail` is what the user sees of the change. */
  protected async change(call: Known, files: PatchedFile[], detail: string): Promise<Decision> {
    const paths = files.map(({ path }) => realPath(resolve(call.cwd, path)));
    if (paths.some(this.isOwnData)) return { do: 'refuse', reason: OWN_DATA };
    const given = paths.map((path) => refusesFile(this.turn.files, path, true)).find((reason) => reason !== null);
    if (given) return { do: 'refuse', reason: given };
    const closed = this.turn.repositories.find(({ access, folder, repository }) => access === 'read' && paths.some((path) => isInside(repository ?? folder, path)));
    if (closed) return { do: 'refuse', reason: onlyRead(closed) };
    call.at = this.repositoryAt(paths[0]!) ?? this.turn.repositories[0]!;
    if (this.isUnasked) return PASS;
    if (this.modeId === 'plan') return { do: 'refuse', reason: 'You are planning: change no files. Give the plan, and the user decides.' };
    const reason = this.modeId === 'guarded' ? askedBy(await fileConcerns(paths, this.surroundings), (id) => this.isOn(id)) : await this.whyAskChange(paths);
    if (!reason && this.modeId !== 'ask') return PASS;
    call.wasAsked = true;
    if (!(await this.approve({ title: describePatch(files).title, detail, reason, helper: call.helper, inAuto: true }, call.at))) return { do: 'refuse', reason: REFUSED };
    call.isAgreed = true;
    for (const worktree of this.turn.places.worktrees) if (paths.some((path) => isInside(worktree, path))) this.worktrees.add(worktree);
    return PASS;
  }

  private async whyAskChange(paths: string[]): Promise<string | null> {
    const { places, hookScripts } = this.turn;
    if (paths.some((path) => hookScripts.some((script) => isInside(path, script)))) return HOOK_REASON;
    if (paths.some((path) => !this.repositoryAt(path) && this.turn.repositories.some(({ origin }) => isInside(realPath(origin), path)))) return THEIRS_REASON;
    for (const path of paths) {
      const reason = closedPlace(this.repositoryAt(path)?.folder ?? this.folder, path);
      if (reason) return reason;
    }
    const inside = paths.filter((path) => this.repositoryAt(path));
    if (inside.some((path) => places.closed.some((closed) => isInside(closed, path)))) return SETTINGS_REASON;
    if (inside.some((path) => places.worktrees.some((worktree) => isInside(worktree, path) && !this.worktrees.has(worktree)))) return WORKTREE_REASON;
    for (const { folder, repository, hasCheckpoint } of this.writable) {
      const own = inside.filter((path) => isInside(folder, path));
      const reason = repository && hasCheckpoint ? await destroysFiles(repository, own, [...this.worktrees]) : own.some((path) => existsSync(path)) ? NO_CHECKPOINT : null;
      if (reason) return reason;
    }
    return null;
  }

  /** The agent asks before a command. True when it may run. */
  async onCommand(id: string, shown: string, note: string | null): Promise<boolean> {
    const call = this.calls.get(id) ?? { command: null, cwd: this.folder, helper: null, isAgreed: false };
    // Where the hook saw nothing to run and the agent shows something, that counts.
    const isOther = call.command === null || (isNothing(call.command) && !isNothing(shown));
    const command = isOther ? shown : call.command!;
    if (this.wall === 'sandbox') {
      // Also in Full access: the user turned the sandbox on to hold everything in.
      const sending = sendsSomething(command);
      return this.approve({ title: 'Run a command outside the sandbox', detail: command, note, reason: [sending && (isCertain(sending) ? `${sending.reason} ${SENDS_REASON}` : sending.reason), LEAVES].filter(Boolean).join(' '), helper: call.helper, byAgent: true }, call.at);
    }
    if (call.isAgreed || this.modeId === 'full') return true;
    // Where the hook saw it, it asked what a safeguard is about. Where it saw something else, that is judged here.
    if (this.modeId === 'guarded') {
      const reason = await this.safeguarded(call, command);
      return reason === null || this.approve({ title: 'Run a command', detail: command, note, reason, helper: call.helper }, call.at);
    }
    // In Auto the agent's own check hands it to the user, so Puffin does not read it.
    const does = isOther ? 'other' : isNothing(command) ? 'reads' : this.isOwnCheck ? 'other' : this.does(command, call.cwd);
    if (does === 'reads' || (does === 'edits' && this.modeId === 'edits')) return true;
    return this.approve({ title: 'Run a command', detail: command, note, reason: this.modeId === 'plan' ? ONLY_PLANNING : null, helper: call.helper, byAgent: true, always: this.always(command, call.cwd), inAuto: !this.isOwnCheck }, call.at);
  }

  /** The agent asks before a tool of the user's MCP servers. */
  async onTool(server: string, tool: string, input: ToolInput, helper: string | null = null, at = this.turn.repositories[0]!): Promise<boolean> {
    if (this.modeId === 'full' || (this.modeId === 'guarded' && !this.isOn('tools'))) return true;
    const rule = `tool:${server}/${tool}`;
    const isPlanning = this.modeId === 'plan';
    const rules = this.rulesOf(at);
    if (!isPlanning && rules.includes(rule)) return true;
    const { title } = describeTool(this.folder, `mcp__${server}__${tool}`, input);
    const always: Always = { rule: `the tool ${tool} of ${server}, in ${this.nameOfPlace(at)}`, rules: [rule], onChosen: () => void rules.push(rule) };
    const isGuarded = this.modeId === 'guarded';
    return this.approve({ title, detail: approvalDetail(this.folder, input, null, this.beside), reason: isPlanning ? ONLY_PLANNING : isGuarded ? TOOL_REASON : null, helper, byAgent: !isGuarded, ...(!isPlanning && { always }) }, at);
  }

  private nameOfPlace = ({ name }: GuardRepository) => (this.beside.length ? name : 'this project');

  /** With several repositories only when it is certain in which one it happens. */
  private always(command: string, cwd: string): Always | undefined {
    if (this.modeId === 'plan') return undefined;
    const place = this.beside.length ? placeOf(command, cwd, [this.folder, ...this.beside]) : { folder: this.folder, rest: command };
    const at = place && this.repositoryAt(place.folder)!;
    const found = place && at ? ruleFor(place.rest, this.nameOfPlace(at)) : null;
    return found && at ? { rule: found.words, rules: [found.rule], onChosen: () => void this.rulesOf(at).push(found.rule) } : undefined;
  }

  /** Asks about a command, and notes the yes. Throws at a no. */
  private async ask(call: Known, command: string, reason: string | null): Promise<void> {
    call.wasAsked = true;
    const { chatRules } = call.at ?? this.turn.repositories[0]!;
    // With the safeguards, a push or a post of one kind can be allowed for the chat.
    const choice = this.modeId === 'guarded' && !this.turn.sandbox && chatRules && call.helper === null ? await choiceFor(command, call.cwd, this.folders).catch(() => null) : null;
    const allowed = await this.approve({ title: 'Run a command', detail: command, reason, helper: call.helper, inAuto: true, ...(choice && { forChat: { rule: choice.words, rules: choice.rules, onChosen: () => void chatRules!.push(...choice.rules) } }), ...(reason === null && { always: this.always(command, call.cwd) }) }, call.at);
    if (!allowed) throw new NotAllowed(REFUSED);
    call.isAgreed = true;
  }

  protected approve(ask: Parameters<TurnEvents['approve']>[0], at = this.turn.repositories[0]!): Promise<boolean> {
    return this.events.approve({ ...ask, repositoryId: at.id }).catch(() => {
      throw new NotAllowed(STOPPED);
    });
  }
}

/**
 * Whether a command names Puffin's data folder, also in the code that it gives a program, as with `python3 -c`. It is no
 * lock: a script that finds the folder by itself is not seen. `own` is that folder as it is and as it was given.
 */
export function namesOwnData(command: string, cwd: string, own: string[]): boolean {
  if (own.some((folder) => isInside(folder, cwd))) return false;
  const plain = command.replace(/["'\\]/g, '').replace(/\$HOME\b|\$\{HOME\}|(?<![^\s=:(,])~(?=\/)/g, () => homedir());
  // The copies of the chats are beside it, with a longer name.
  return own.some((folder) => [command, plain].some((text) => folded(text).split(folded(folder)).slice(1).some((rest) => !/^[\w-]/.test(rest))));
}

/** The message is for the agent. */
class NotAllowed extends Error {}

const onlyRead = ({ name }: GuardRepository) => `The user lets you only read ${name}. Change nothing in it.`;

export function describePatch(files: PatchedFile[]): { title: string; detail: string } {
  const [first] = files;
  const title = files.length !== 1 ? 'Change files' : first!.kind === 'add' ? 'Write a file' : first!.kind === 'delete' ? 'Delete a file' : 'Change a file';
  return { title, detail: files.map(({ path }) => path).join('\n') };
}
