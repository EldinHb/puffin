import {
  createSdkMcpServer,
  query,
  tool,
  type CanUseTool,
  type HookCallback,
  type ModelUsage,
  type Options,
  type PermissionMode,
  type PermissionUpdate,
  type Query,
  type SDKAssistantMessage,
  type SDKPartialAssistantMessage,
  type SDKResultMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { existsSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { ProblemError, toProblem, type Agent, type AgentModel, type Usage } from '../../protocol/index.ts';
import { branchesOf, GIT_ACTIONS, gitFolderOf, settleBranches, ofOtherWorktrees, worktreesIn } from '../git-tool.ts';
import { hasOwnFilters, settingsFilesOf, settingsOf } from '../git.ts';
import { sendsSomething } from '../guard.ts';
import { spawnRecorded } from '../leftovers.ts';
import { logFault } from '../log.ts';
import { isInside } from '../paths.ts';
import { changesOneOf, changesSomething, destroys, destroysFiles, needsGitTool } from '../risks.ts';
import { ADDRESS_REASON, MODES, SENDS_REASON, type AgentAdapter, type TurnEvents, type TurnInput, type TurnRepository } from './agent.ts';
import { gatherExtras, removeOldExtras, type Extras } from './claude-extras.ts';
import { checkVersion, findClaude, isSignedIn, notSignedIn, withoutPushKeys, type ClaudeProgram } from './claude-program.ts';
import { hookScripts, hooksIn } from './claude-hooks.ts';
import { checkedSettings, modesTurnedOff, leftOutInstructions, ownInstructions, ownServers, serversIn, settingsFolder } from './claude-settings.ts';
import {
  approvalDetail, changedFile, describeTool, GIT_TOOL, helperName, hostOf, leavesFolder, outputOf, PUSH_TOOL, ruleInWords, ruleText, reaches, readsKeys, type ToolInput,
} from './claude-tools.ts';

// Claude Code through the Agent SDK, which runs the `claude` the user installed and signed in to.
// Nothing outside this file knows the SDK. One turn is one process, which resumes the session.

const NAME = 'Claude Code';
const CONTINUE = 'Your last turn was broken off. Look at what is already done, and go on from there.';
const REFUSED = 'The user did not allow this. Do not try to do it another way.';
const NO_PUSH = `Commands cannot push here. Use the tool ${PUSH_TOOL}: Puffin shows the user what goes where, and pushes after their yes.`;
const RULES = `You work inside Puffin. ${NO_PUSH} Commands always run in a sandbox: they can write in the project, and the user is asked for each network address. They cannot change git’s settings: use the tool ${GIT_TOOL} for that, and to add a worktree.`;
const NO_TOKEN = 'In the sandbox `gh` cannot use the token in your environment (GH_TOKEN). Tell the user: run `gh auth login` in a terminal, or turn the sandbox off for this project.';
const ONLY_PLANNING = 'The agent is planning and should change nothing. This can change something.';
const HOOK_RULE = (scripts: string[]) =>
  `Commands cannot change, move or delete these files, because hooks in the Claude settings start them outside the sandbox: ${scripts.join(', ')}. To change one, use the edit tools; the user is asked.`;
const HOOK_REASON = 'A hook in the Claude settings starts this script by itself, outside any sandbox. After a yes, what is in it can do everything that you can do on this computer, without another question.';
/** How long `claude` gets to stop, or to save its session and exit after the last answer. */
const STOP_TIME = 3000;

// Tools for work in the project. Left out are the ones that schedule work, message other sessions,
// publish something, make their own worktrees or change the mode, which the user does. A tool that is new in `claude` is off until it is added.
const TOOLS = [
  'AskUserQuestion', 'Bash', 'Edit', 'ExitPlanMode', 'Glob', 'Grep', 'ListMcpResourcesTool', 'LSP', 'NotebookEdit', 'Read', 'ReadMcpResourceTool', 'Skill', 'Task',
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch', 'Write',
];

/** Puffin's modes by the name that `claude` has for them. */
const CLAUDE_MODES: Record<string, PermissionMode> = { ask: 'default', edits: 'acceptEdits', plan: 'plan', auto: 'auto', full: 'bypassPermissions' };
/** An unknown one is the careful one. */
const claudeMode = (id: string): PermissionMode => CLAUDE_MODES[id] ?? 'default';
const modeNamed = (name: PermissionMode | undefined) => Object.keys(CLAUDE_MODES).find((id) => CLAUDE_MODES[id] === name);

export class ClaudeAgent implements AgentAdapter {
  /** What `claude` calls its models, by the name that the model has for itself and by the one to choose it with. */
  private modelNames = new Map<string, string>();

  /** Puffin's data folder, which no agent may see. */
  constructor(private readonly dataFolder: string) {
    removeOldExtras();
  }

  async describe(process: (pid: number) => void): Promise<Agent> {
    const agent: Agent = { id: 'claude', name: NAME, models: [], defaultModelId: null, modes: MODES, defaultModeId: 'edits', problem: null, warnings: [], takesMessages: true };
    try {
      const program = await findClaude();
      await checkVersion(program);
      const signedIn = await isSignedIn(program);
      // Without a sign-in it may not give its models, and that is not what is wrong.
      const found = await modelsOf(program, this.dataFolder, process).catch((error: unknown) => {
        if (signedIn) throw error;
        return null;
      });
      agent.models = found?.models ?? [];
      if (found) this.modelNames = found.names;
      agent.defaultModelId = agent.models[0]?.id ?? null;
      if (!signedIn) throw notSignedIn();
    } catch (error) {
      if (!(error instanceof ProblemError)) logFault('asking Claude Code what it has', error);
      agent.problem =
        error instanceof ProblemError
          ? toProblem(error)
          : { code: 'agent-unavailable', message: 'Claude Code did not answer.', fix: 'Run `claude` in a terminal to see what is wrong.' };
    }
    return agent;
  }

  async run(turn: TurnInput, events: TurnEvents) {
    const [{ folder, origin, repository, hasCheckpoint, sandbox, settings, servers, allowRules }] = turn.repositories; // The engine gives it one.
    const input: Work = { ...turn, folder, origin, repository, hasCheckpoint, sandbox, projectSettings: settings, projectServers: servers, allowRules };
    const { signal } = input;
    const mode = new Mode(input.modeId ?? 'edits');
    events.onMode((id) => mode.change(id));
    const found = await findClaude();
    const program = input.sandbox ? { ...found, env: withoutPushKeys(found.env) } : found;
    signal.throwIfAborted();

    const extras = await gatherExtras(program, input.origin, input.projectSettings, serversIn(input.projectServers), input.folder);
    try {
      signal.throwIfAborted();
      const places = await placesFor(program.env, input, extras);
      await this.runWith(program, extras, places, mode, input, events, Boolean(found.env.GH_TOKEN || found.env.GITHUB_TOKEN));
    } finally {
      extras.remove();
    }
  }

  private async runWith(program: ClaudeProgram, extras: Extras, places: Places, mode: Mode, input: Work, events: TurnEvents, hasToken: boolean) {
    const { signal, repository } = input;
    const messages = new MessageQueue();
    const options = optionsFor(program, this.dataFolder, (pid) => events.process(pid), { ...input, modeId: mode.id, extras, places });
    const guard = new Guard({ ...input, modeId: mode.id }, this.dataFolder, places, events, mode, {
      hasToken: hasToken && input.sandbox,
      plans: join(settingsFolder(program.env), 'plans'),
      say: (text) => messages.add(text),
    });
    const afterCommand: HookCallback = async (hook) => {
      const command = 'tool_name' in hook && hook.tool_name === 'Bash' ? (hook.tool_input as ToolInput).command : undefined;
      if (hook.hook_event_name !== 'PostToolUse' && hook.hook_event_name !== 'PostToolUseFailure') return {};
      const notes = repository && places.branches && typeof command === 'string' ? await settleBranches(repository, places.branches, command).catch(() => []) : [];
      return notes.length ? { hookSpecificOutput: { hookEventName: hook.hook_event_name, additionalContext: notes.join(' ') } } : {};
    };
    const addWorktree = async (path: string) => {
      places.worktrees.push(path);
      guard.agreed.add(path);
      const { permissions } = options.settings as { permissions: object };
      await turn.applyFlagSettings({ permissions: { ...permissions, additionalDirectories: places.worktrees } });
    };
    // The session, and the last message in it that still counts.
    const [session, lastMessage] = input.session?.split('@') ?? [];
    let reader: TurnReader | undefined;
    const lookAtUse: HookCallback = () => {
      void turn.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).then(({ session: now }) => reader?.live(now.model_usage, now.total_cost_usd)).catch(() => {}); // Then the price comes at the end.
      return Promise.resolve({});
    };
    const turn = query({
      prompt: messages.stream(),
      options: {
        ...options,
        cwd: input.folder,
        model: input.modelId,
        effort: (input.effortId as Options['effort']) ?? undefined,
        resume: session,
        ...(input.isRewound && session && { forkSession: true, resumeSessionAt: lastMessage }),
        includePartialMessages: true,
        mcpServers: {
          ...withoutNames(ownServers(program.env, input.origin), Object.keys(serversIn(input.projectServers))),
          // Without the sandbox commands can do all this by themselves.
          ...(input.sandbox && { puffin: puffinServer(events, addWorktree) }),
        },
        canUseTool: guard.askUser,
        hooks: {
          PreToolUse: [{ hooks: [guard.beforeTool], onFailure: 'block' }],
          PreSkillShellCommand: [{ hooks: [guard.beforeSkillCommand], onFailure: 'block' }],
          // Between two steps is the moment that `claude` can take a message.
          PostToolUse: [{ hooks: [afterCommand, lookAtUse, () => Promise.resolve(pass(events, messages))] }],
          PostToolUseFailure: [{ hooks: [afterCommand] }],
        },
      },
    });

    mode.follow(async (id) => {
      const answer = await turn.setPermissionMode(claudeMode(id));
      return !answer || answer.mode === claudeMode(id); // Without an answer it was accepted as it is.
    });

    let killTimer: NodeJS.Timeout | undefined;
    const closeSoon = () => (killTimer ??= setTimeout(() => turn.close(), STOP_TIME));
    const stop = () => {
      turn.interrupt().catch(() => {});
      closeSoon();
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();

    let isFinished = false;
    let wasCut = false;
    try {
      // Before the agent gets to work, or a part of this turn would count as used before.
      const before = input.session === null ? NOTHING_USED : await usedBefore(turn, signal);
      signal.throwIfAborted();
      reader = new TurnReader(input.folder, events, before, (id) => this.modelNames.get(id) ?? id);
      const chosen = this.modelNames.get(input.modelId);
      if (chosen !== undefined) events.chosenModel(chosen);
      messages.add(input.prompt ?? CONTINUE);
      for await (const message of turn) {
        if (message.type === 'system' && message.subtype === 'init') events.session(message.session_id);
        // The mode it really has: it may not have given what we asked, or a finished plan changed it.
        const now = message.type === 'system' && (message.subtype === 'init' || message.subtype === 'status') ? modeNamed(message.permissionMode) : undefined;
        if (now !== undefined && mode.took(now)) events.mode(now);
        if (message.type === 'stream_event') reader.stream(message);
        if (message.type === 'assistant') reader.assistant(message);
        if (message.type === 'user') reader.toolResults(message);
        if ((message.type === 'assistant' || message.type === 'user') && !message.parent_tool_use_id && message.uuid) events.session(`${message.session_id}@${message.uuid}`);
        if (message.type !== 'result') continue;

        wasCut ||= signal.aborted; // Not when this report itself reaches the limit: then the work is done.
        reader.result(message, events);
        // A message that arrived too late for this answer starts another one by itself.
        if (!signal.aborted && message.queued_turn_count) continue;
        if (!signal.aborted && events.takeMessages().map((text) => messages.add(text)).length) continue;
        isFinished = true;
        messages.end(); // Then `claude` exits, and this loop ends.
        closeSoon();
      }
      if (wasCut || !isFinished) throw new ProblemError('agent-failed', 'Claude Code stopped in the middle of its work.', 'Choose Continue to go on.');
    } finally {
      reader = undefined; // What still comes in is too late to count.
      clearTimeout(killTimer);
      signal.removeEventListener('abort', stop);
      messages.end();
      turn.close();
    }
  }
}

const withoutNames = <T>(all: Record<string, T>, names: string[]) => Object.fromEntries(Object.entries(all).filter(([name]) => !names.includes(name)));

/** The mode of this moment. The user can change it before `claude` runs, and while it does. */
class Mode {
  private tell: ((id: string) => Promise<boolean>) | null = null;
  /** What the user wants and `claude` did not confirm yet. */
  private wanted: string | null = null;

  constructor(public id: string) {}

  follow(tell: (id: string) => Promise<boolean>) {
    this.tell = tell;
  }

  async change(id: string) {
    if (!this.tell) {
      this.id = id;
      return;
    }
    this.wanted = id;
    try {
      const { name } = MODES.find((one) => one.id === id)!;
      const done = await this.tell(id).catch(() => false);
      if (!done) throw new ProblemError('agent-failed', `Claude Code did not go to the mode ${name}.`, 'Stop the turn and try again, or choose another mode.');
      this.id = id;
    } finally {
      this.wanted = null;
    }
  }

  /** Takes over what `claude` says. True when that is new and nobody here asked for it. */
  took(id: string): boolean {
    if (id === this.id || this.wanted !== null) return false;
    this.id = id;
    return true;
  }
}

/** A turn in one repository. */
interface Work extends TurnInput, Pick<TurnRepository, 'folder' | 'origin' | 'repository' | 'hasCheckpoint' | 'sandbox' | 'allowRules'> {
  projectSettings: string[];
  projectServers: string[];
}

/** What the agent has to know about the project before it starts, and what changes during the turn. */
interface Places {
  /** The folder with the commits and settings. */
  gitFolder: string | null;
  /** Other worktrees inside the project. */
  worktrees: string[];
  branches: Awaited<ReturnType<typeof branchesOf>> | null;
  /** Files that say where git's things are or start programs. No command may write them. */
  closed: string[];
  /** Those of them that a hook in the Claude settings starts. */
  hookScripts: string[];
  /** The repository itself names a program that git starts for files. `claude` looks at the status of git outside the sandbox. */
  hasFilters: boolean;
}

/** Of this project, and of the user's other projects inside it. The user's own hooks run in all of them. */
function scriptsOfHooks(env: Record<string, string>, extras: Extras, { repository, folder, projectSettings, innerProjects }: Work): string[] {
  return [{ folder, settings: projectSettings }, ...innerProjects].flatMap((one) => {
    const checked = checkedSettings(env, one.settings);
    return hookScripts(merged(checked.hooks, extras.hooks), one.folder, one.folder === folder ? repository : null, { ...env, ...checked.env });
  });
}

const merged = (one: Extras['hooks'], other: Extras['hooks']): Extras['hooks'] =>
  Object.fromEntries([...new Set([...Object.keys(one), ...Object.keys(other)])].map((event) => [event, [...(one[event] ?? []), ...(other[event] ?? [])]]));

async function placesFor(env: Record<string, string>, input: Work, extras: Extras): Promise<Places> {
  const scripts = scriptsOfHooks(env, extras, input);
  const places = await gitPlaces(input);
  return { ...places, closed: [...places.closed, ...scripts], hookScripts: scripts };
}

async function gitPlaces({ repository, folder, origin, innerProjects }: Work): Promise<Omit<Places, 'hookScripts'>> {
  const inside = innerProjects.map((one) => one.folder);
  const closed = inside.map((inner) => join(inner, '.claude'));
  for (const inner of [folder, ...inside]) {
    // Without a folder of git here, one could be made, or a file that points to one elsewhere.
    if (!lstatSync(join(inner, '.git'), { throwIfNoEntry: false })?.isDirectory()) closed.push(join(inner, '.git'));
    else if (inner !== folder) closed.push(...closedInGit(join(inner, '.git')));
  }
  if (!repository) return { gitFolder: null, worktrees: [], branches: null, closed, hasFilters: false };
  const [gitFolder, worktrees, branches, files, settings] = await Promise.all([
    gitFolderOf(repository), worktreesIn(repository, folder), branchesOf(repository), settingsFilesOf(repository), settingsOf(repository),
  ]);
  return { gitFolder, worktrees, branches, closed: [...closed, ...closedInGit(gitFolder), ...files, ...(folder === origin ? [] : await ofOtherWorktrees(repository, gitFolder))], hasFilters: hasOwnFilters(settings) };
}

/** The rest of git's folder is for commands, or they could not commit. */
function closedInGit(gitFolder: string): string[] {
  const inside = (name: string) => (existsSync(join(gitFolder, name)) ? readdirSync(join(gitFolder, name), { withFileTypes: true }).filter((one) => one.isDirectory()).map((one) => join(name, one.name)) : []);
  // A submodule can have a name with slashes, and submodules of its own.
  const modules = (name: string, depth = 0): string[] => (depth > 8 ? [] : inside(name).flatMap((one) => (existsSync(join(gitFolder, one, 'HEAD')) ? [one, ...modules(join(one, 'modules'), depth + 1)] : modules(one, depth + 1))));
  const folders = ['', ...inside('worktrees'), ...modules('modules')];
  return folders.flatMap((folder) => ['hooks', 'config', 'config.worktree', 'commondir', 'gitdir'].map((name) => join(gitFolder, folder, name)));
}

/** Commands cannot write which branch follows which, and git stops halfway when it tries. The engine does it after them. */
function withoutFollowing(env: Record<string, string>): Record<string, string> {
  const count = Number(env.GIT_CONFIG_COUNT) || 0;
  return { ...env, [`GIT_CONFIG_KEY_${count}`]: 'branch.autoSetupMerge', [`GIT_CONFIG_VALUE_${count}`]: 'false', GIT_CONFIG_COUNT: String(count + 1) };
}

type OfTurn = Pick<Work, 'folder' | 'origin' | 'about' | 'notes' | 'projectSettings' | 'hasCheckpoint' | 'sandbox' | 'modeId' | 'allowRules'> & { extras: Extras; places: Places };

function optionsFor({ path, env }: ClaudeProgram, dataFolder: string, process: (pid: number) => void, turn?: OfTurn): Options {
  // A yes for good is a rule like the ones in the settings.
  const { permissions, sandbox, limits, ...settings } = checkedSettings(env, turn?.projectSettings ?? []);
  const hasSandbox = turn?.sandbox ?? false;
  const modeId = turn?.modeId ?? 'ask';
  const gitFolder = turn?.places.gitFolder ?? null;
  const instructions = [
    ...(hasSandbox ? [RULES] : []),
    ...(hasSandbox && turn?.places.hookScripts.length ? [HOOK_RULE(turn.places.hookScripts)] : []),
    ...(turn?.about ? [`# Where you work\n\n${turn.about}`] : []),
    ...(turn?.notes ? [`# What the user says about this project\n\n${turn.notes}`] : []),
    ...[ownInstructions(env)].flatMap((text) => (text ? [`# The user's own instructions, for all projects\n\n${text}`] : [])),
    ...(turn ? leftOutInstructions(turn.origin, turn.folder) : []),
  ];
  // From here `claude` would read the project's settings and extensions. There are only our copies.
  const root = turn?.extras.root ?? join(dataFolder, 'no-settings');
  mkdirSync(root, { recursive: true });
  return {
    pathToClaudeCodeExecutable: path,
    env: hasSandbox ? withoutFollowing(env) : env,
    tools: TOOLS,
    plugins: turn?.extras.plugins.map((one) => ({ type: 'local' as const, path: one })),
    additionalDirectories: turn?.places.worktrees,
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: instructions.join('\n\n'),
    },
    permissionMode: claudeMode(modeId), // Whatever the settings say.
    allowDangerouslySkipPermissions: true, // Or the user could not go to Full access during a turn.
    askWhenAutoModeCannotCheck: true,
    strictMcpConfig: !turn, // Asking for the models needs no servers.
    settingsDelivery: 'initialize',
    // These two are needed for the project's CLAUDE.md. That comes from the folder itself.
    settingSources: ['project', 'local'],
    projectConfigRoot: root,
    settings: {
      ...settings,
      env: hasSandbox ? withoutPushKeys(settings.env) : settings.env,
      hooks: turn ? hooksIn(turn.folder, merged(settings.hooks, turn.extras.hooks)) : settings.hooks,
      ...(!hasSandbox && sandbox && { sandbox }),
      ...(turn?.places.hasFilters && { includeGitInstructions: false }),
      permissions: { ...permissions, allow: [...permissions.allow, ...(turn?.allowRules ?? []), ...(hasSandbox || !turn ? [] : readable(turn.folder, permissions.additionalDirectories))], additionalDirectories: [], deny: [...permissions.deny, `Read(/${dataFolder}/**)`, `Edit(/${dataFolder}/**)`, `Edit(/${root}/**)`] },
    } as Options['settings'],
    // When the user turned it on. Commands may write in the project; every network address is asked, and nothing leaves it.
    ...(hasSandbox && {
      sandbox: {
        enabled: true,
        failIfUnavailable: true,
        // Our hook runs first and asks what has to be asked. This also lets a skill run the commands in its text.
        autoAllowBashIfSandboxed: turn !== undefined && startsFree(turn),
        allowUnsandboxedCommands: false,
        // `gh` and other programs in Go check certificates through a service of macOS, which is closed otherwise.
        enableWeakerNetworkIsolation: true,
        excludedCommands: [],
        network: { ...limits.network, allowLocalBinding: true },
        filesystem: {
          denyRead: [...limits.filesystem.denyRead, dataFolder],
          // Git's folder can be outside the project, for a part of a repository or a linked worktree.
          allowWrite: gitFolder ? [gitFolder] : [],
          // What git and `claude` would run later, outside the sandbox.
          denyWrite: [...limits.filesystem.denyWrite, dataFolder, root, '.git/hooks', '.git/config', '.claude', '.mcp.json', ...(turn?.places.closed ?? [])],
        },
        credentials: limits.credentials,
      },
    }),
    spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => spawnRecorded(command, args, { cwd, env, signal }, process),
  };
}

/** Folders that the user added in their own settings. The agent may read there, but a change is outside the project, so it asks. */
const readable = (folder: string, added: string[]) =>
  added.map((path) => resolve(folder, path.replace(/^~(?=\/|$)/, homedir()))).filter((path) => !/[*?[\]()!\\]/.test(path)).map((path) => `Read(/${path}/**)`);

/** Whether the sandbox lets commands run without a question, as this turn starts. */
const startsFree = ({ hasCheckpoint, modeId }: Pick<Work, 'hasCheckpoint' | 'modeId'>) => hasCheckpoint && !ASKS_COMMANDS.has(modeId ?? 'ask');

/** In these modes every command asks, also in the sandbox. */
const ASKS_COMMANDS = new Set(['ask', 'plan']);

/** What `claude` offers this user. Starting it for this costs nothing, because no message is sent. */
async function modelsOf(program: ClaudeProgram, dataFolder: string, process: (pid: number) => void): Promise<{ models: AgentModel[]; names: Map<string, string> }> {
  const messages = new MessageQueue();
  const session = query({ prompt: messages.stream(), options: { ...optionsFor(program, dataFolder, process), cwd: dataFolder, persistSession: false } });
  const timer = setTimeout(() => session.close(), 20_000);
  try {
    const found = await session.supportedModels();
    const off = modesTurnedOff(program.env).map((modeId) => ({ modeId, reason: 'You turned this off in your Claude settings.' }));
    const withoutAuto: AgentModel['withoutModes'] = off.some(({ modeId }) => modeId === 'auto') ? [] : [{ modeId: 'auto', reason: 'Claude Code does not offer Auto for this model.' }];
    const models = found.map((model) => ({
      id: model.value,
      name: model.displayName,
      hasPrice: true,
      efforts: (model.supportedEffortLevels ?? []).map((id) => ({ id, name: id === 'xhigh' ? 'Extra high' : capital(id) })),
      defaultEffortId: null, // `claude` does not say; without a choice it uses its own.
      withoutModes: [...off, ...(model.supportsAutoMode ? [] : withoutAuto)],
    }));
    // “Default” comes first, and is the same model as one with a name.
    const names = new Map(found.map((model) => [model.resolvedModel ?? model.value, model.displayName]));
    for (const { value, resolvedModel } of found) names.set(value, names.get(resolvedModel ?? value)!);
    return { models, names };
  } finally {
    clearTimeout(timer);
    messages.end();
    session.close();
  }
}

type Totals = Omit<Usage, 'dollars'> & { dollars: number; models: Record<string, ModelUsage> };
const NOTHING_USED: Totals = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, dollars: 0, models: {} };
/** How long `claude` gets to say what earlier turns used. It takes a few tenths of a second. */
const USED_TIME = 5000;

const totalsOf = (models: Record<string, ModelUsage>, dollars: number): Totals => {
  const sum = (pick: (model: ModelUsage) => number) => Object.values(models).reduce((total, model) => total + pick(model), 0);
  return {
    inputTokens: sum((model) => model.inputTokens + model.cacheReadInputTokens + model.cacheCreationInputTokens),
    cachedTokens: sum((model) => model.cacheReadInputTokens),
    outputTokens: sum((model) => model.outputTokens),
    dollars,
    models,
  };
};

/**
 * What a session that goes on had used already. `claude` counts on from there, but not always: after a
 * hard stop it has lost the last part. Only it knows from where. Null when it does not say.
 */
async function usedBefore(turn: Query, signal: AbortSignal): Promise<Totals | null> {
  const late = sleep(USED_TIME, null, { signal, ref: false }).catch(() => null);
  try {
    // The name of this call may change. Then turns that go on have no price, instead of a wrong one.
    const asked = turn.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).then(({ session }) => totalsOf(session.model_usage, session.total_cost_usd));
    asked.catch(() => {});
    return await Promise.race([asked, late]);
  } catch (error) {
    if (!signal.aborted) logFault('asking what earlier turns used', error);
    return null;
  }
}

/** What commands cannot do in the sandbox. The engine does it, and asks the user. */
const puffinServer = (events: TurnEvents, addWorktree: (path: string) => Promise<void>) =>
  createSdkMcpServer({
    name: 'puffin',
    alwaysLoad: true,
    tools: [
      tool(
        'push',
        'Pushes one branch to its remote, after the user agreed. Commit first. Only sends commits, and the LFS files in them: no tags, and no pull request.',
        {
          branch: z.string().min(1).nullable().default(null).describe('The local branch. Leave out for the current one.'),
          remote: z.string().min(1).nullable().default(null).describe('The name of the remote. Leave out for the one that belongs to the branch.'),
          force: z.boolean().default(false).describe('Overwrites the branch on the remote. Only when the user asked for that.'),
        },
        (request) => answer('a push', () => events.push(request)),
      ),
      tool(
        'git',
        `Changes git's settings of this project, which commands cannot do. Actions:
- follow: lets the branch (or the current one) follow the remote branch in value, such as origin/main. A branch made from a remote one follows it by itself.
- rename-branch: gives the branch (or the current one) the new name.
- add-remote, change-remote: the remote name gets the address in value. remove-remote: removes the remote name.
- set: gives the setting name, such as user.email, the value.
- add-worktree: a worktree inside the project for the branch, which is made when it does not exist. The folder in value can be left out.
- remove-worktree: removes the worktree in the folder value.`,
        {
          action: z.enum(GIT_ACTIONS),
          name: z.string().min(1).nullable().default(null),
          branch: z.string().min(1).nullable().default(null),
          value: z.string().min(1).nullable().default(null),
        },
        (request) =>
          answer('a change of git’s settings', async () => {
            const { text, worktree } = await events.git(request);
            if (worktree) await addWorktree(worktree);
            return text;
          }),
      ),
    ],
  });

async function answer(what: string, work: () => Promise<string>) {
  try {
    return { content: [{ type: 'text' as const, text: await work() }] };
  } catch (error) {
    const { message, fix } = toProblem(error);
    if (!(error instanceof ProblemError)) logFault(what, error);
    return { isError: true, content: [{ type: 'text' as const, text: [message, fix].filter(Boolean).join(' ') }] };
  }
}

/** In the sandbox these run without a question when there is a checkpoint, unless something in the call has to be asked. */
const FREE = new Set(['Bash', 'Edit', 'Glob', 'Grep', 'LSP', 'NotebookEdit', 'Read', 'Skill', 'Task', 'Agent', 'WebSearch', 'Write']);

interface Extra {
  /** The user signs in to GitHub with a variable that the sandbox does not get. */
  hasToken: boolean;
  /** Where `claude` lets the agent write its plan. */
  plans: string;
  /** Gives the agent a message. */
  say(text: string): void;
}

const NO_CHECKPOINT = 'There is no checkpoint, so you cannot get back what this changes.';
const WORKTREE_REASON = 'This is another worktree, and checkpoints do not hold what is in it. A yes counts for all of it until the turn ends.';

/**
 * Looks at every tool call, also those of helper agents and skills, before `claude` decides. Without
 * the sandbox `claude` decides by its mode and the rules in the settings, as in a terminal, and this
 * only adds a question before a push, a post and a change of what a hook starts. With the sandbox it
 * asks what the sandbox cannot stop, and lets the rest run. Full access asks nothing. Rules that deny
 * always hold.
 */
class Guard {
  /** Worktrees in which the user agreed to work without a checkpoint. */
  readonly agreed = new Set<string>();
  /** Why a call is asked and for which helper agent, by the id of the call. */
  private readonly asked = new Map<string, { reason: string | null; helper: string | null }>();

  constructor(
    private readonly turn: Pick<Work, 'folder' | 'repository' | 'hasCheckpoint' | 'sandbox' | 'modeId'>,
    private readonly dataFolder: string,
    private readonly places: Places,
    private readonly events: TurnEvents,
    private readonly mode: Mode,
    private readonly extra: Extra,
  ) {}

  beforeTool: HookCallback = async (hook) => {
    if (hook.hook_event_name !== 'PreToolUse') return {};
    const input = hook.tool_input as ToolInput;
    const name = hook.tool_name;
    const decide = (permissionDecision: 'allow' | 'ask' | 'deny', permissionDecisionReason?: string) => ({
      hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision, permissionDecisionReason },
    });
    const refused = this.refusal(input);
    if (refused) return decide('deny', refused);
    this.asked.set(hook.tool_use_id, { reason: null, helper: hook.agent_id ? (hook.agent_type ?? 'helper agent') : null });
    if (this.mode.id === 'full' || name === 'ExitPlanMode' || name === 'AskUserQuestion') return {};
    const reason = await this.mustAsk(name, input, hook.cwd).catch((error: unknown) => {
      logFault('checking what an agent wants to do', error);
      return 'Puffin could not check what this changes.';
    });
    this.asked.get(hook.tool_use_id)!.reason = reason;
    if (reason) return decide('ask', reason);
    if (name === PUSH_TOOL || name === GIT_TOOL) return decide('allow');
    if (!this.turn.sandbox) return {};
    // The user may have gone to a stricter mode since the sandbox was told to let commands run.
    if (name === 'Bash' && ASKS_COMMANDS.has(this.mode.id)) return startsFree(this.turn) ? decide('ask') : {};
    if (this.mode.id !== 'edits' || !FREE.has(name)) return {};
    if (this.turn.hasCheckpoint) return decide('allow');
    if (name !== 'Bash' && changedFile(this.turn.folder, name, input) === null) return {};
    this.asked.get(hook.tool_use_id)!.reason = NO_CHECKPOINT;
    return decide('ask', NO_CHECKPOINT);
  };

  /** A skill can have commands in its text, which run before the agent reads it. There is no moment to ask. */
  beforeSkillCommand: HookCallback = async (hook) => {
    if (hook.hook_event_name !== 'PreSkillShellCommand') return {};
    const input = hook.tool_input as ToolInput;
    const reason = this.refusal(input) ?? (this.mode.id === 'full' ? null : await this.mustAsk('Bash', input, hook.cwd));
    return reason ? { hookSpecificOutput: { hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: reason } } : {};
  };

  askUser: CanUseTool = async (name, given, { decisionReason, suggestions, toolUseID, autoModeUnchecked }) => {
    // A copy, so that what is shown is what runs.
    const input = structuredClone(given);
    const { folder, sandbox } = this.turn;
    const { events } = this;
    try {
      if (name === 'AskUserQuestion') return { behavior: 'allow', updatedInput: { ...input, answers: await answers(input, events) } };
      const { reason, helper } = this.asked.get(toolUseID) ?? { reason: null, helper: null };
      if (name === 'ExitPlanMode') return await this.showPlan(input, helper);
      if (this.mode.id === 'full' || name === PUSH_TOOL || name === GIT_TOOL) return { behavior: 'allow', updatedInput: input }; // Those two ask by themselves, with what they really do.
      const isPlanning = this.mode.id === 'plan';
      if (isPlanning && changedFile(folder, name, input) !== null) return { behavior: 'deny', message: 'You are planning: change no files. Write the plan in the plan file, and use ExitPlanMode when it is ready.' };
      const { title, note } = describeTool(folder, name, input);
      const address = name === 'SandboxNetworkAccess' || (sandbox && name === 'WebFetch') ? (hostOf(input) ?? undefined) : undefined;
      const theirs = autoModeUnchecked ? 'Auto could not judge this one.' : /^This command requires approval\.?$/.test(decisionReason ?? '') ? null : (decisionReason ?? null);
      const why = address ? ADDRESS_REASON : (reason ?? (isPlanning && name === 'Bash' ? ONLY_PLANNING : theirs));
      // Not when Puffin itself had a reason to ask: it would ask again all the same. In Auto the model judges.
      const kept: PermissionUpdate[] = [];
      const offer = reason || address || isPlanning || this.mode.id === 'auto' ? null : ruleFrom(input, suggestions);
      const always = offer && { rule: offer.words, rules: offer.rules, onChosen: () => void kept.push({ ...offer.update, destination: 'session' }) };
      const allowed = await events.approve({ title, detail: approvalDetail(folder, input, note), note, reason: why, helper, address, always: always ?? undefined });
      if (!allowed) return { behavior: 'deny', message: REFUSED };
      const worktree = this.worktreeOf(name, input);
      if (worktree) this.agreed.add(worktree);
      return { behavior: 'allow', updatedInput: input, updatedPermissions: kept };
    } catch {
      return { behavior: 'deny', message: 'The user stopped the turn.', interrupt: true };
    }
  };

  private async showPlan(input: ToolInput, helper: string | null) {
    if (typeof input.plan !== 'string' || !input.plan.trim()) return { behavior: 'deny' as const, message: 'There is no plan in the plan file yet. Write it there first, then use ExitPlanMode again.' };
    const { modeId, text } = await this.events.plan({ text: input.plan, helper });
    if (modeId === null) return { behavior: 'deny' as const, message: `The user does not agree with the plan yet${text ? `, and says: ${text}` : '.'} Change the plan file, then use ExitPlanMode again.` };
    this.mode.id = modeId;
    if (text) this.extra.say(text);
    return { behavior: 'allow' as const, updatedInput: input, updatedPermissions: [{ type: 'setMode' as const, mode: claudeMode(modeId), destination: 'session' as const }] };
  }

  /** What never happens, whatever the user would say, with what the agent can do instead. */
  private refusal(input: ToolInput): string | null {
    if (reaches(this.dataFolder, this.turn.folder, input)) return 'This is Puffin’s own data. It is not for agents.';
    if (input.isolation !== undefined) return 'Helper agents work in the same folder here. Leave out isolation.';
    if (!this.turn.sandbox || typeof input.command !== 'string') return null;
    if (input.dangerouslyDisableSandbox === true) return 'Commands cannot leave the sandbox here. Try it without that option.';
    if (this.extra.hasToken && /(^|[\s;&|(/])gh\s/.test(input.command)) return NO_TOKEN;
    return sendsSomething(input.command)?.kind === 'push' ? NO_PUSH : needsGitTool(input.command);
  }

  /** Why a call has to be asked, whatever `claude` itself thinks of it. */
  private async mustAsk(name: string, input: ToolInput, cwd: string): Promise<string | null> {
    const { folder, repository, hasCheckpoint, sandbox } = this.turn;
    const { hookScripts, closed } = this.places;
    const file = changedFile(folder, name, input);
    if (file && hookScripts.some((path) => isInside(path, file))) return HOOK_REASON;
    const command = typeof input.command === 'string' ? input.command : null;
    if (!sandbox) {
      const sending = command === null ? null : sendsSomething(command);
      if (sending && sending.kind !== 'unclear') return `${sending.reason} ${SENDS_REASON}`;
      if (command !== null && changesOneOf(hookScripts, command, cwd)) return HOOK_REASON;
      return this.mode.id === 'auto' ? null : this.losesWork(command, file, cwd);
    }

    if (name === 'WebFetch' || name === 'SandboxNetworkAccess') return ADDRESS_REASON;
    const agreed = [...this.agreed];
    if (command !== null) return sendsSomething(command)?.reason ?? (repository && hasCheckpoint ? await destroys(command, cwd, repository, agreed) : null);
    if (file && this.mode.id === 'plan' && isInside(this.extra.plans, file)) return null;
    const reason = leavesFolder(folder, name, input) ?? readsKeys(folder, name, input);
    if (reason) return reason;
    if (this.worktreeOf(name, input)) return WORKTREE_REASON;
    if (file && closed.some((path) => isInside(path, file))) return 'Git or another project reads its settings here, and those can run commands.';
    return file && repository && hasCheckpoint ? destroysFiles(repository, [file], agreed) : null;
  }

  /** Without the sandbox: why the user cannot get back what this changes in the project. The rest, also outside it, is up to `claude`. */
  private async losesWork(command: string | null, file: string | null, cwd: string): Promise<string | null> {
    const { folder, repository, hasCheckpoint } = this.turn;
    if (file !== null && !isInside(folder, file)) return null;
    if (!repository || !hasCheckpoint) return (command !== null ? changesSomething(command, cwd, folder) : file !== null && existsSync(file)) ? NO_CHECKPOINT : null;
    const agreed = [...this.agreed];
    if (command !== null) return destroys(command, cwd, repository, agreed);
    if (file === null) return null;
    return this.places.worktrees.some((path) => isInside(path, file) && !this.agreed.has(path)) ? WORKTREE_REASON : destroysFiles(repository, [file], agreed);
  }

  /** The other worktree in which this changes a file, when the user did not agree with that yet. */
  private worktreeOf(name: string, input: ToolInput): string | undefined {
    const file = changedFile(this.turn.folder, name, input);
    return file === null ? undefined : this.places.worktrees.find((path) => isInside(path, file) && !this.agreed.has(path));
  }
}

/** The rule that `claude` offers for "always", as a terminal does. Null when it has none, or one that we cannot say exactly. */
function ruleFrom({ command }: ToolInput, suggestions: PermissionUpdate[] = []) {
  const update = suggestions.find((one) => one.type === 'addRules' && one.behavior === 'allow');
  if (update?.type !== 'addRules' || !update.rules.length) return null;
  // For some commands `claude` puts the text of its own menu where the rule should be.
  if (typeof command === 'string' && !update.rules.every(({ ruleContent }) => command.includes((ruleContent ?? '').replace(/ \*$/, '')))) return null;
  const words = update.rules.map(ruleInWords);
  if (!words.every((one) => one !== null)) return null;
  return { update, words: `${words.join(' and ')}, in this project`, rules: update.rules.map(ruleText) };
}

function pass(events: TurnEvents, messages: MessageQueue) {
  for (const text of events.takeMessages()) messages.add(text);
  return {};
}

interface AskedQuestion {
  question: string;
  options: { label: string; description?: string }[];
  multiSelect?: boolean;
}

async function answers(input: ToolInput, events: TurnEvents) {
  const given: Record<string, string> = {};
  for (const { question, options, multiSelect } of input.questions as AskedQuestion[]) {
    const { choices, text } = await events.ask({
      question,
      options: options.map(({ label, description }) => ({ label, description: description ?? null })),
      multiple: multiSelect ?? false,
    });
    given[question] = [...choices, ...(text ? [text] : [])].join(', ');
  }
  return given;
}

/** Turns what `claude` reports into text, steps, use and problems. Of a helper agent it shows the steps, and its answer in the step that asked it. */
class TurnReader {
  private messageId = '';
  /** Messages whose text came in pieces, so that it is not shown again as a whole. */
  private readonly streamed = new Set<string>();
  private readonly steps = new Map<string, ReturnType<typeof describeTool> & { helper: string | null }>();
  /** The kind of helper agent, by the id of the call that started it. */
  private readonly helpers = new Map<string, string>();
  private readonly used = new Map<string, Omit<Usage, 'dollars'>>();
  private problem: ProblemError | null = null;
  /** What this turn costs up to now, when `claude` said so. */
  private dollars: number | null = null;

  constructor(
    private readonly folder: string,
    private readonly events: TurnEvents,
    /** What the session had used before this turn. When that is not known, the turn has tokens and no price. */
    private readonly before: Totals | null,
    private readonly nameOf: (modelId: string) => string,
  ) {}

  stream({ event, parent_tool_use_id }: SDKPartialAssistantMessage) {
    if (parent_tool_use_id) return;
    if (event.type === 'message_start') {
      this.messageId = event.message.id;
      this.count(event.message.usage);
    }
    if (event.type === 'message_delta') this.count({ ...event.usage, input_tokens: null });
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      this.streamed.add(this.messageId);
      this.events.text(`${this.messageId}-${event.index}`, event.delta.text);
    }
  }

  assistant({ message, error, parent_tool_use_id }: SDKAssistantMessage) {
    if (!message.model.startsWith('<')) this.events.model(this.nameOf(message.model)); // Else `claude` itself says something.
    const helper = parent_tool_use_id === null ? null : (this.helpers.get(parent_tool_use_id) ?? 'helper agent');
    for (const block of message.content) {
      if (helper !== null && block.type === 'text') continue;
      if (block.type === 'text' && error) this.problem = problemFor(error, block.text);
      else if (block.type === 'text' && !this.streamed.has(message.id)) this.events.text(message.id, block.text);
      if (block.type !== 'tool_use') continue;
      const step = describeTool(this.folder, block.name, block.input as ToolInput);
      if (step.hidden) continue;
      if (block.name === 'Agent' || block.name === 'Task') this.helpers.set(block.id, helperName(block.input as ToolInput));
      this.steps.set(block.id, { ...step, helper });
      this.show(block.id, 'working', null);
    }
  }

  toolResults({ message }: Pick<SDKUserMessage, 'message'>) {
    if (typeof message.content === 'string') return;
    for (const block of message.content) {
      if (block.type === 'tool_result') this.show(block.tool_use_id, block.is_error ? 'failed' : 'done', outputOf(block.content));
    }
  }

  /** During the turn, for the limit of the chat. */
  live(models: Record<string, ModelUsage>, dollars: number) {
    if (!this.before || !Object.keys(models).length) return;
    const { used } = this.since(this.before, models, dollars);
    this.dollars = used.dollars;
    this.events.usage(used);
  }

  private since(before: Totals, models: Record<string, ModelUsage>, dollars: number) {
    const now = totalsOf(models, dollars);
    // It started to count again when it has less than before.
    const from = now.inputTokens < before.inputTokens || now.outputTokens < before.outputTokens ? NOTHING_USED : before;
    const used = {
      inputTokens: now.inputTokens - from.inputTokens,
      cachedTokens: now.cachedTokens - from.cachedTokens,
      outputTokens: now.outputTokens - from.outputTokens,
      dollars: Object.values(models).some((model) => model.costBasis === 'unknown') ? null : now.dollars - from.dollars,
    };
    return { now, from, used };
  }

  result(result: SDKResultMessage, events: TurnEvents) {
    if (Object.keys(result.modelUsage).length && this.before) {
      const { now, from, used } = this.since(this.before, result.modelUsage, result.total_cost_usd);
      this.dollars = used.dollars;
      events.usage(used);
      // Of a helper agent that only says something, `claude` does not pass on the message.
      for (const [id, { outputTokens }] of Object.entries(now.models)) if (this.helpers.size && outputTokens > (from.models[id]?.outputTokens ?? 0)) events.model(this.nameOf(id));
    }
    if (result.subtype !== 'success' && result.startup_failure_reason === 'resume_target_not_found') {
      events.session(null);
      throw new ProblemError('agent-failed', 'Claude Code no longer has the memory of this chat.', 'Choose Continue to go on without it.');
    }
    if (this.problem) throw this.problem;
    if (result.is_error) {
      const text = result.subtype === 'success' ? result.result : result.errors.join(' ');
      throw new ProblemError('agent-failed', `Claude Code stopped: ${text || 'it did not say why.'}`, 'Choose Continue to try again.');
    }
  }

  private show(id: string, state: 'working' | 'done' | 'failed', output: string | null) {
    const step = this.steps.get(id);
    if (step) this.events.step(id, { action: step.action, title: step.title, detail: step.detail, note: step.note, helper: step.helper, output, state });
  }

  /** Dollars follow at the end, when `claude` reports them. */
  private count(usage: { input_tokens: number | null; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
    const cached = usage.cache_read_input_tokens ?? 0;
    const before = this.used.get(this.messageId);
    this.used.set(this.messageId, {
      ...(usage.input_tokens === null && before
        ? before
        : { inputTokens: (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0), cachedTokens: cached }),
      outputTokens: usage.output_tokens,
    });
    const total = { inputTokens: 0, cachedTokens: 0, outputTokens: 0, dollars: this.dollars };
    for (const one of this.used.values()) {
      total.inputTokens += one.inputTokens;
      total.cachedTokens += one.cachedTokens;
      total.outputTokens += one.outputTokens;
    }
    this.events.usage(total);
  }
}

function problemFor(error: NonNullable<SDKAssistantMessage['error']>, text: string): ProblemError {
  if (error === 'authentication_failed') return notSignedIn();
  return new ProblemError('agent-failed', `Claude Code stopped: ${text}`, 'Choose Continue to try again.');
}

/** What the user says, as the stream that the SDK reads. */
class MessageQueue {
  private readonly waiting: SDKUserMessage[] = [];
  private wake = () => {};
  private ended = false;

  add(text: string) {
    this.waiting.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, priority: 'next' });
    this.wake();
  }

  end() {
    this.ended = true;
    this.wake();
  }

  async *stream(): AsyncGenerator<SDKUserMessage> {
    while (!this.ended) {
      const next = this.waiting.shift();
      if (next) yield next;
      else await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
