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
  type SDKRateLimitInfo,
  type SDKMessage,
  type SDKResultMessage,
  type SDKSystemMessage,
  type SDKUserMessage,
  resolveSettings,
} from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { disk, shell } from '../../platform/index.ts';
import { ProblemError, toProblem, type Agent, type AgentModel, type Usage } from '../../protocol/index.ts';
import { settleBranches } from '../git-tool.ts';
import { isCertain, sendsSomething } from '../guard.ts';
import { choiceFor, isChosen } from './chat-choice.ts';
import { spawnRecorded } from '../leftovers.ts';
import { logFault } from '../log.ts';
import { namesKeptPlace, otherKeptPlaces } from '../kept.ts';
import { isInside, realPath } from '../paths.ts';
import { inRoom, secretNames, type Alone } from '../private.ts';
import { changesIn, changesOneOf, changesSomething, destroys, destroysFiles, needsGitTool, worksIn } from '../risks.ts';
import { ADDRESS_REASON, AUTO_TURNED_OFF, HAS_OWN_AUTO, MODES, OTHERS_REASON, SENDS_REASON, THEIRS_REASON, UNSTOPPED, unstopped, type AgentAdapter, type Always, type Answered, type Ask, type TurnEvents, type TurnInput, type TurnRepository } from './agent.ts';
import { namesOwnData, NOT_ALONE, OWN_DATA } from './agent-guard.ts';
import { canEndEarly, whatItDoes } from './codex-commands.ts';
import { gatherExtras, noExtras, removeOldExtras, type Extras } from './claude-extras.ts';
import { checkVersion, findClaude, isSignedIn, notSignedIn, withoutPushKeys, type ClaudeProgram } from './claude-program.ts';
import { hookScripts, hooksIn } from './claude-hooks.ts';
import { isAllowed, placedRules, placeOf } from './claude-rules.ts';
import { besideInstructions, checkedSettings, leftOutInstructions, modesTurnedOff, ownEmail, ownInstructions, ownServers, projectSettings, serversIn, settingsFolder, signInSettings } from './claude-settings.ts';
import {
  ADD_TOOL, approvalDetail, asksItself, changedFile, describeTool, GIT_TOOL, helperName, hostOf, isOfBranches, isProposal, leavesFolder, MESSAGE_TOOL, outputOf, pathOf, PUSH_TOOL, ruleInWords, ruleText, reaches, readsKeys, searchedBy, type ToolInput,
} from './claude-tools.ts';
import { inBase64, isGiven, refusesCommand, refusesFile } from './given-files.ts';
import { inParts, type Next } from './parts.ts';
import { gitPlaces, topOf, withoutFollowing, type GitPlaces } from './places.ts';
import { AutoCheck, UNCHECKED } from './auto-check.ts';
import { askedBy, commandConcerns, fileConcerns, NO_CHECKPOINT, SETTINGS_REASON, TOOL_REASON, UNREADABLE, WORKTREE_REASON, type Concern, type Surroundings } from './safeguarded.ts';
import { ONLY_MAIN, answer, copyTools, gitTools, isMember, type PuffinTool } from './puffin-tools.ts';
import { atLimit, claudeSubscription, type Subscription } from './subscription.ts';
import { withStrength } from './strength.ts';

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
const WROTE_JUST_NOW = 'The user wrote something just now. Read it first, and then go on with your work.';
/** Tools that leave nothing half done when they are cut off. A helper agent changes nothing by itself: what it does are calls of their own. */
const ENDS_EARLY = new Set(['Agent', 'Glob', 'Grep', 'LSP', 'Read', 'Task', 'ToolSearch', 'WebFetch', 'WebSearch']);
const endsEarly = (name: string, input: ToolInput, cwd: string) => (name === 'Bash' ? typeof input.command === 'string' && canEndEarly(input.command, cwd) : ENDS_EARLY.has(name));
/** How long it gets to begin on a message after its report. It does that at once. */
const BEGIN_TIME = 10_000;

// Tools for work in the project. Left out are the ones that schedule work, message other sessions,
// publish something, make their own worktrees or change the mode, which the user does. A tool that is new in `claude` is off until it is added.
const TOOLS = [
  'AskUserQuestion', 'Bash', 'Edit', 'ExitPlanMode', 'Glob', 'Grep', 'ListMcpResourcesTool', 'LSP', 'NotebookEdit', 'Read', 'ReadMcpResourceTool', 'Skill', 'Task',
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch', 'Write',
];

/** For a turn that Puffin runs by itself. */
const ALONE_TOOLS = ['Bash', 'Edit', 'Glob', 'Grep', 'NotebookEdit', 'Read', 'Task', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TodoWrite', 'ToolSearch', 'Write'];
const ALONE_RULES = 'You work inside Puffin.';

/** Puffin's modes by the name that `claude` has for them. */
const CLAUDE_MODES: Record<string, PermissionMode> = { ask: 'default', edits: 'acceptEdits', plan: 'plan', auto: 'auto', guarded: 'default', full: 'bypassPermissions' };
/** In Auto it goes by what the user asked. The words of a lead are marked, but no real model showed yet that it minds. */
const OWN_MODES = MODES.map((mode) => (mode.kind === 'auto' ? { ...mode, workersWarning: 'Claude Code may judge by what your agent says as if you said it.' } : mode));
/** An unknown one is the careful one. */
const claudeMode = (id: string): PermissionMode => CLAUDE_MODES[id] ?? 'default';
const modeNamed = (name: PermissionMode | undefined) => Object.keys(CLAUDE_MODES).find((id) => CLAUDE_MODES[id] === name);

export class ClaudeAgent implements AgentAdapter {
  readonly takesNow = true;
  readonly id = 'claude';
  readonly worksAlone = true;
  readonly onlyLooks = true;
  /** What `claude` calls its models, by the name that the model has for itself and by the one to choose it with. */
  private modelNames = new Map<string, string>();

  /** Puffin's data folder, which no agent may see, where it really is. */
  private readonly dataFolder: string;

  constructor(dataFolder: string) {
    this.dataFolder = realPath(dataFolder);
    removeOldExtras();
  }

  async describe(process: (pid: number) => void): Promise<Agent> {
    const agent: Agent = { id: 'claude', name: NAME, models: [], defaultModelId: null, modes: OWN_MODES, defaultModeId: 'edits', problem: null, warnings: [], takesMessages: true };
    try {
      const program = await findClaude();
      await checkVersion(program);
      let signedIn = await isSignedIn(program);
      // Without a sign-in it may not give its models, and that is not what is wrong.
      const found = await modelsOf(program, this.dataFolder, process).catch((error: unknown) => {
        if (signedIn) throw error;
        return null;
      });
      agent.models = withStrength('claude', found?.models ?? []);
      if (found) this.modelNames = found.names;
      signedIn ||= found?.hasKey ?? false; // Its short answer has been wrong. A session knows what it works with.
      agent.subscription = found?.subscription;
      agent.defaultModelId = agent.models[0]?.id ?? null;
      if (!signedIn) throw notSignedIn('Puffin notices it by itself.');
    } catch (error) {
      if (!(error instanceof ProblemError)) logFault('asking Claude Code what it has', error);
      agent.problem =
        error instanceof ProblemError
          ? toProblem(error)
          : { code: 'agent-unavailable', message: 'Claude Code did not answer.', fix: 'Run `claude` in a terminal to see what is wrong.' };
    }
    return agent;
  }

  async turnedOff() {
    const { off, noSafeguards } = await offFor(await findClaude(), this.dataFolder);
    return [...off, ...noSafeguards];
  }

  async commands(folder: string, settings: string[], process: (pid: number) => void) {
    const program = await findClaude();
    const extras = await gatherExtras(program, folder, settings, {});
    try {
      const found = await askClaude(program, this.dataFolder, process, (session) => session.supportedCommands(), extras);
      return found.map(({ name, description }) => ({ name, description, text: `/${name}` }));
    } finally {
      extras.remove();
    }
  }

  answer = (ask: Ask) => answerSealed(ask);

  async run(turn: TurnInput, events: TurnEvents) {
    const mode = new Mode(turn.modeId ?? 'edits');
    events.onMode((id) => mode.change(id));
    await inParts(turn, events, (part, told, ofUser) => this.runOnce(part, mode, told, ofUser));
  }

  /** Returns what to go on with, when the user added a repository. */
  private async runOnce(turn: TurnInput, mode: Mode, events: TurnEvents, ofUser: string[]): Promise<Next | null> {
    const input = workOf(turn);
    const { signal, repositories: [main, ...others] } = input;
    const found = await findClaude();
    const program = input.sandbox ? { ...found, env: withoutPushKeys(found.env) } : found;
    signal.throwIfAborted();

    const extras = input.isAlone ? noExtras() : await gatherExtras(program, main.origin, isStarted(main) ? main.settings : [], serversOf(input.repositories), main.folder, others.map(({ origin }) => origin));
    try {
      signal.throwIfAborted();
      const places = await placesFor(program.env, input, extras);
      const work = (alone?: Alone) => this.runWith(program, extras, places, mode, input, events, ofUser, Boolean(found.env.GH_TOKEN || found.env.GITHUB_TOKEN), alone);
      return await (input.isAlone ? inRoom(program.env, input.opened, work) : work());
    } finally {
      extras.remove();
    }
  }

  private async runWith(program: ClaudeProgram, extras: Extras, places: Places, mode: Mode, input: Work, events: TurnEvents, ofUser: string[], hasToken: boolean, alone?: Alone): Promise<Next | null> {
    const { signal } = input;
    const beside = besideOf(input);
    let added: string | null = null;
    const messages = new MessageQueue(input.files);
    /** What the user sent without waiting, and `claude` did not show to have yet. Meanwhile it begins nothing new. */
    const hurried = new Set<string>();
    let isHurrying = false;
    /** By call: tools that may be at work now, and whether each can be ended at any moment. */
    const atWork = new Map<string, boolean>();
    /** Words of the user that go to `claude` as the answer of a tool. */
    const inAnswers: string[] = [];
    const options = optionsFor(program, this.dataFolder, (pid) => events.process(pid), { ...input, modeId: mode.id, extras, places, alone });
    const autoCheck = new AutoCheck(events);
    const guard = new Guard({ ...input, modeId: mode.id }, this.dataFolder, places, events, mode, {
      hasToken: hasToken && input.sandbox,
      plans: join(settingsFolder(program.env), 'plans'),
      say: (text) => messages.add(text),
      told: (text) => inAnswers.push(text),
    }, autoCheck, program.env);
    const afterCommand: HookCallback = async (hook) => {
      const command = 'tool_name' in hook && hook.tool_name === 'Bash' ? (hook.tool_input as ToolInput).command : undefined;
      if (hook.hook_event_name !== 'PostToolUse' && hook.hook_event_name !== 'PostToolUseFailure') return {};
      if (typeof command !== 'string') return {};
      const notes = (await Promise.all([...places.branches].map(([repository, branches]) => settleBranches(repository, branches, command).catch(() => [])))).flat();
      return notes.length ? { hookSpecificOutput: { hookEventName: hook.hook_event_name, additionalContext: notes.join(' ') } } : {};
    };
    const ended: HookCallback = (hook) => {
      if (hook.hook_event_name === 'PostToolUse' || hook.hook_event_name === 'PostToolUseFailure') atWork.delete(hook.tool_use_id);
      return Promise.resolve({});
    };
    // Between two steps is the moment that `claude` can take a message. Not inside a helper agent: the agent itself reads it only
    // after the helper is done, and until then the user can still take it back, or not wait for it.
    const betweenSteps: HookCallback = (hook) => Promise.resolve('agent_id' in hook && hook.agent_id ? {} : pass(events, messages));
    const beforeTool: HookCallback = async (hook, id, options) => {
      if (hook.hook_event_name !== 'PreToolUse') return {};
      if (hurried.size) return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: WROTE_JUST_NOW } };
      atWork.set(hook.tool_use_id, endsEarly(hook.tool_name, hook.tool_input as ToolInput, hook.cwd));
      return guard.beforeTool(hook, id, options);
    };
    const addWorktree = async (path: string) => {
      places.worktrees.push(path);
      guard.agreed.add(path);
      const { permissions } = options.settings as { permissions: object };
      await turn.applyFlagSettings({ permissions: { ...permissions, additionalDirectories: [...beside, ...places.worktrees, ...(input.files ? [input.files.folder] : [])] } });
    };
    const tools = [
      ...(input.tools ?? []),
      // Without the sandbox commands can do all this by themselves.
      ...(input.sandbox && !input.isAlone && !isMember(input) ? gitTools(events, addWorktree, input.repositories) : []),
      ...(input.folder === input.origin
        ? []
        : copyTools(events, input, ({ name, folder, access }) => {
            added = `The user added the repository ${name}. Your copy of it is ${folder}${access === 'read' ? ', only to read' : ''}. Go on with what you were doing.`;
            return `The user agreed. Your copy is ${folder}.`;
          })),
    ];
    // The session, and the last message in it that still counts.
    const [session, lastMessage] = input.session?.split('@') ?? [];
    let reader: TurnReader | undefined;
    const lookAtUse: HookCallback = () => {
      void turn.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).then((now) => {
        reader?.live(now.session.model_usage, now.session.total_cost_usd);
        const subscription = claudeSubscription(now);
        if (subscription) events.subscription(subscription);
      }).catch(() => {}); // Then the price comes at the end.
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
        extraArgs: { 'replay-user-messages': null }, // Then it shows each message of ours when it has that.
        mcpServers: {
          ...(!input.isAlone && withoutNames(ownServers(program.env, input.origin), Object.keys(serversOf(input.repositories)))),
          ...(tools.length && { puffin: puffinServer(tools) }),
        },
        canUseTool: (name, given, context) => (hurried.size ? Promise.resolve({ behavior: 'deny', message: WROTE_JUST_NOW }) : guard.askUser(name, given, context)),
        hooks: {
          PreToolUse: [{ hooks: [beforeTool], onFailure: 'block' }],
          PreSkillShellCommand: [{ hooks: [guard.beforeSkillCommand], onFailure: 'block' }],
          PostToolUse: [{ hooks: [ended, afterCommand, lookAtUse, (...hook) => (added === null ? betweenSteps(...hook) : Promise.resolve({ continue: false, stopReason: 'The user added a repository.' }))] }],
          PostToolUseFailure: [{ hooks: [ended, afterCommand, (...hook) => (added === null ? betweenSteps(...hook) : Promise.resolve({}))] }],
        },
      },
    });

    mode.follow(async (id) => {
      const answer = await turn.setPermissionMode(claudeMode(id));
      return !answer || answer.mode === claudeMode(id); // Without an answer it was accepted as it is.
    });

    const close = async () => {
      await events.findStarted();
      turn.close();
    };
    let killTimer: NodeJS.Timeout | undefined;
    const closeSoon = () => (killTimer ??= setTimeout(() => void close(), STOP_TIME));
    const interrupt = async () => {
      await events.findStarted();
      await turn.interrupt();
    };
    const stop = () => {
      messages.hold();
      interrupt().catch(() => {});
      closeSoon();
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();

    let isFinished = false;
    /**
     * `claude` takes a message with "now" at once. What it was saying or thinking is dropped then. A command or an edit that is at
     * work goes on to its end, also inside a helper agent, only what was to follow is not begun, and the helper is ended then. So
     * to not wait for a command or a helper that only reads or waits, it is interrupted, when nothing else is at work.
     */
    const hurry = async (stops: 'command' | 'helper' | null) => {
      if (signal.aborted || isFinished || added !== null) return; // They wait, and go with what it is sent next.
      const isInterrupted = stops !== null && atWork.size > 0 && [...atWork.values()].every(Boolean);
      const texts = events.takeMessages();
      for (const text of texts) hurried.add(text);
      if (!texts.length) return;
      isHurrying = true;
      try {
        if (isInterrupted) await interrupt();
      } catch (error) {
        logFault('interrupting claude for a message', error);
      } finally {
        const given = unstopped(texts);
        // The note goes in the message that it is about.
        for (const text of texts) messages.add(given[given.indexOf(text) + 1] === UNSTOPPED ? `${text}\n\n${UNSTOPPED}` : text, [text], isInterrupted ? 'next' : 'now');
        isHurrying = false;
      }
    };

    /** Its last report called itself an error, and was none. Its exit code says the same again. */
    let isExitExpected = false;
    let isDeaf = false;
    let deafTimer: NodeJS.Timeout | undefined;
    let wasCut = false;
    try {
      // Before the agent gets to work, or a part of this turn would count as used before.
      const before = input.session === null ? NOTHING_USED : await usedBefore(turn, signal);
      signal.throwIfAborted();
      reader = new TurnReader(input.folder, beside, events, before, (id) => this.modelNames.get(id) ?? id);
      const chosen = this.modelNames.get(input.modelId);
      if (chosen !== undefined) events.chosenModel(chosen);
      messages.add(input.prompt ?? CONTINUE, ofUser);
      // Only now: a message must not get ahead of the prompt.
      events.onNow({ stopsHelper: true, send: (stops) => void hurry(stops).catch((error: unknown) => logFault('giving claude a message at once', error)) });
      for await (const message of untilExit(turn, () => isFinished && isExitExpected)) {
        events.alive();
        if (message.type === 'user' && 'isReplay' in message) {
          // One of our messages: it is in its memory now.
          for (const text of messages.read(message.uuid)) {
            hurried.delete(text);
            events.got(text);
          }
          clearTimeout(deafTimer); // It works on, and its next report looks again.
          continue;
        }
        if (message.type === 'user') for (const text of inAnswers.splice(0)) events.got(text);
        if (message.type === 'system' && message.subtype === 'init') events.session(message.session_id);
        // The mode it really has: it may not have given what we asked, or a finished plan changed it.
        const said = message.type === 'system' && (message.subtype === 'init' || message.subtype === 'status') ? message.permissionMode : undefined;
        // Two of our modes are one for `claude`, so what it says about the one it was given changes nothing.
        const now = said === claudeMode(mode.id) ? mode.id : modeNamed(said);
        if (now !== undefined && mode.took(now)) events.mode(now);
        if (message.type === 'stream_event') reader.stream(message);
        if (message.type === 'rate_limit_event') reader.limit(message.rate_limit_info);
        if (message.type === 'assistant') reader.assistant(message);
        if (message.type === 'user') reader.toolResults(message);
        if (message.type === 'user' && typeof message.message.content !== 'string') for (const block of message.message.content) if (block.type === 'tool_result') atWork.delete(block.tool_use_id); // Also of a tool that did not run.
        if ((message.type === 'assistant' || message.type === 'user') && !message.parent_tool_use_id && message.uuid) events.session(`${message.session_id}@${message.uuid}`);
        if (message.type !== 'result') continue;

        wasCut ||= signal.aborted; // Not when this report itself reaches the limit: then the work is done.
        autoCheck.refusedByItself(message.permission_denials.filter((one) => one.auto_mode_unchecked).length);
        // What we ended for a message of the user comes as a report of an error.
        const isCut = hurried.size > 0 && !signal.aborted && (message.terminal_reason === 'aborted_streaming' || message.terminal_reason === 'aborted_tools');
        reader.result(message, events, isCut);
        isExitExpected = message.is_error;
        if (!signal.aborted && isHurrying) continue; // The message is about to go.
        // A message that arrived too late for this answer starts another one by itself.
        if (!signal.aborted && (message.queued_turn_count || messages.isBusy)) continue;
        if (!signal.aborted && added === null && events.takeMessages().map((text) => messages.add(text)).length) continue;
        // Its report can come just as a message goes to it, and does not count that one. Then it begins on that by itself.
        if (!signal.aborted && messages.hasUnread) {
          clearTimeout(deafTimer);
          deafTimer = setTimeout(() => {
            isDeaf = true;
            void close();
          }, BEGIN_TIME);
          continue;
        }
        isFinished = true;
        await events.findStarted();
        messages.end(); // Then `claude` exits, and this loop ends.
        closeSoon();
      }
      if (isDeaf && !signal.aborted) throw new ProblemError('agent-failed', 'Claude Code ended without looking at your message.', 'Choose Continue to try again.');
      if (wasCut || !isFinished) throw new ProblemError('agent-failed', 'Claude Code stopped in the middle of its work.', 'Choose Continue to go on.');
      return added === null ? null : { prompt: added, ofUser: [] };
    } finally {
      reader = undefined; // What still comes in is too late to count.
      clearTimeout(killTimer);
      clearTimeout(deafTimer);
      signal.removeEventListener('abort', stop);
      await events.findStarted();
      messages.end();
      turn.close();
    }
  }
}

/** Its messages, and the error it ends with, unless that one is expected. */
async function* untilExit(messages: AsyncIterable<SDKMessage>, isExpected: () => boolean) {
  try {
    yield* messages;
  } catch (error) {
    if (!isExpected()) throw error;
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

/** A turn, with what counts for the whole process. The folder is where the agent starts. */
interface Work extends TurnInput, Pick<TurnRepository, 'folder' | 'origin' | 'hasCheckpoint' | 'sandbox'> {}

/** There is one sandbox and one mode for all, so the most careful repository decides. */
const workOf = (turn: TurnInput): Work => {
  const [{ folder, origin }] = turn.repositories;
  return { ...turn, folder, origin, hasCheckpoint: turn.repositories.every((one) => one.hasCheckpoint), sandbox: turn.repositories.some((one) => one.sandbox) };
};

const besideOf = ({ repositories }: Pick<Work, 'repositories'>) => repositories.slice(1).map(({ folder }) => folder);
/** Where the agent only reads, nothing of the project starts: no hooks and no servers. */
const isStarted = ({ access }: TurnRepository) => access === 'change';

/** The MCP servers of all projects. Those beside the first start in their own folder, as in a terminal. */
function serversOf([main, ...others]: TurnRepository[]): Record<string, unknown> {
  const all: Record<string, unknown> = isStarted(main!) ? serversIn(main!.servers) : {};
  for (const { name, folder, servers } of others.filter(isStarted)) {
    const inFolder = JSON.stringify(folder).slice(1, -1);
    const placed = JSON.parse(JSON.stringify(serversIn(servers)).replaceAll(/\$\{CLAUDE_PROJECT_DIR(:-[^}]*)?\}/g, () => inFolder)) as ReturnType<typeof serversIn>;
    for (const [key, server] of Object.entries(placed)) {
      const [command, args] = shell.script('cd "$0" && exec "$@"', folder, server.command as string, ...(Array.isArray(server.args) ? (server.args as string[]) : []));
      all[key in all ? `${key}-${name}` : key] = typeof server.command === 'string' ? { ...server, command, args } : server;
    }
  }
  return all;
}

/** What the agent has to know about the projects before it starts, and what changes during the turn. */
interface Places extends Pick<GitPlaces, 'worktrees' | 'closed' | 'hasFilters'> {
  /** The folders where git keeps the commits, which commands may write. */
  gitFolders: string[];
  /** Those of what it may only read. */
  gitToRead: string[];
  /** By the top of each repository. */
  branches: Map<string, NonNullable<GitPlaces['branches']>>;
  /** The closed files that a hook in the Claude settings starts. */
  hookScripts: string[];
}

/** Of these projects, and of the user's other projects inside them. The user's own hooks run in all of them. */
function scriptsOfHooks(env: Record<string, string>, extras: Extras, { repositories, innerProjects }: Work): string[] {
  const outer = repositories.map((one) => ({ folder: one.folder, repository: one.repository, settings: isStarted(one) ? one.settings : [] }));
  return [...outer, ...innerProjects.map((one) => ({ ...one, repository: null }))].flatMap(({ folder, repository, settings }) => {
    const checked = checkedSettings(env, settings);
    return hookScripts(merged(checked.hooks, extras.hooks), folder, repository, { ...env, ...checked.env });
  });
}

const merged = (one: Extras['hooks'], other: Extras['hooks']): Extras['hooks'] =>
  Object.fromEntries([...new Set([...Object.keys(one), ...Object.keys(other)])].map((event) => [event, [...(one[event] ?? []), ...(other[event] ?? [])]]));

async function placesFor(env: Record<string, string>, input: Work, extras: Extras): Promise<Places> {
  const { repositories, innerProjects } = input;
  const all = await Promise.all(repositories.map(async (one, index) => {
    const places = await gitPlaces({ ...one, innerProjects: innerProjects.filter(({ folder }) => isInside(one.folder, folder)) });
    // For the first one the sandbox gets the last two by their short names.
    return { ...places, ...one, closed: [...places.closed, ...(one.access === 'read' ? [one.repository ?? one.folder] : []), ...(index ? ['.claude', '.mcp.json'].map((name) => join(one.folder, name)) : [])] };
  }));
  const scripts = scriptsOfHooks(env, extras, input);
  return {
    gitFolders: all.flatMap(({ gitFolder, access }) => (gitFolder && access === 'change' ? [gitFolder] : [])),
    gitToRead: all.flatMap(({ gitFolder, access }) => (gitFolder && access === 'read' ? [gitFolder] : [])),
    branches: new Map(all.flatMap(({ repository, branches }) => (repository && branches ? [[repository, branches]] : []))),
    worktrees: all.flatMap(({ worktrees }) => worktrees),
    closed: [...all.flatMap(({ closed }) => closed), ...scripts],
    hookScripts: scripts,
    hasFilters: all.some(({ hasFilters }) => hasFilters),
  };
}

type OfTurn = Pick<Work, 'repositories' | 'folder' | 'origin' | 'about' | 'notes' | 'hasCheckpoint' | 'sandbox' | 'modeId' | 'isAlone' | 'isLook' | 'nobodyAnswers' | 'unattended' | 'files'> & { extras: Extras; places: Places; alone?: Alone };

/** As in `AgentGuard`: in Auto and Full access the user lets agents at Puffin's own data and kept files. */
const seesOwnData = ({ modeId, sandbox, isAlone, isLook, unattended }: Pick<Work, 'modeId' | 'sandbox' | 'isAlone' | 'isLook' | 'unattended'>) => (modeId === 'auto' || modeId === 'full') && !sandbox && !isAlone && !isLook && !unattended;

function optionsFor({ path, env }: ClaudeProgram, dataFolder: string, process: (pid: number) => void, turn?: OfTurn, extras = turn?.extras): Options {
  const [main, ...others] = turn?.repositories ?? [];
  const { permissions, sandbox, limits, ...settings } = checkedSettings(env, main?.settings ?? []);
  const beside = others.map((one) => ({ ...one, ...projectSettings(env, one.settings) }));
  // A yes for good is a rule like the ones in the settings. With several repositories the guard judges both.
  const isAlone = turn?.isAlone ?? false;
  const allow = isAlone ? [] : beside.length ? checkedSettings(env, []).permissions.allow : [...permissions.allow, ...(main?.allowRules ?? [])];
  const strict = (kind: 'deny' | 'ask') => [...permissions[kind], ...beside.flatMap((one) => placedRules(one.folder, one.permissions[kind]))];
  const placed = (kind: 'denyRead' | 'denyWrite') => [...limits.filesystem[kind], ...beside.flatMap((one) => one.limits.filesystem[kind].map((path) => (/^[/~]/.test(path) ? path : join(one.folder, path))))];
  const hasSandbox = turn?.sandbox ?? false;
  const modeId = turn?.modeId ?? 'ask';
  const instructions = [
    ...(isAlone ? [ALONE_RULES] : hasSandbox ? [RULES] : []),
    ...(hasSandbox && turn?.places.hookScripts.length ? [HOOK_RULE(turn.places.hookScripts)] : []),
    ...(turn?.about ? [`# Where you work\n\n${turn.about}${turn.isLook ? '' : `\n\nBefore you end a turn in which you changed files, propose a commit message with the tool ${MESSAGE_TOOL}. Give a name for a new branch with it. That commits nothing: when the user asks for a commit, make it with git.`}`] : []),
    ...(turn?.notes ? [`# What the user says about this project\n\n${turn.notes}`] : []),
    ...[ownInstructions(env)].flatMap((text) => (text ? [`# The user's own instructions, for all projects\n\n${text}`] : [])),
    ...new Set([...(turn ? leftOutInstructions(turn.origin, isAlone ? null : turn.folder) : []), ...others.flatMap(({ origin, folder }) => besideInstructions(origin, folder))]),
  ];
  // From here `claude` would read the project's settings and extensions. There are only our copies.
  const hidden = turn && seesOwnData(turn) ? [] : [dataFolder, ...(turn ? otherKeptPlaces(turn.repositories.map(({ origin }) => origin)) : [])];
  const alone = turn?.alone;
  const root = extras?.root ?? join(dataFolder, 'no-settings');
  mkdirSync(root, { recursive: true });
  return {
    pathToClaudeCodeExecutable: path,
    // `claude` itself keeps the home of the user, for its login. Its commands get what this file says.
    env: { ...(hasSandbox ? withoutFollowing(env) : env), ...(alone && { CLAUDE_ENV_FILE: roomFile(alone), CLAUDE_CODE_TMPDIR: alone.room.folder }) },
    tools: isAlone ? ALONE_TOOLS : TOOLS,
    plugins: extras?.plugins.map((one) => ({ type: 'local' as const, path: one })),
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: instructions.join('\n\n'),
      snapshot: false, // What it says can change between turns. As long as it does not, it stays in the cache.
    },
    permissionMode: claudeMode(modeId), // Whatever the settings say.
    allowDangerouslySkipPermissions: !isAlone, // Or the user could not go to Full access during a turn.
    askWhenAutoModeCannotCheck: turn !== undefined && !turn.nobodyAnswers, // Where nobody answers it refuses, and tells the agent why.
    strictMcpConfig: !turn || isAlone, // Asking for the models needs no servers.
    settingsDelivery: 'initialize',
    // These two are needed for the project's CLAUDE.md. That comes from the folder itself. A copy with the work of
    // others can have another one, so by itself the agent only gets those in the user's own folder, from us.
    settingSources: isAlone ? [] : ['project', 'local'],
    projectConfigRoot: root,
    settings: {
      ...settings,
      env: hasSandbox ? withoutPushKeys(settings.env) : settings.env,
      ...(isAlone && { autoMemoryEnabled: false }),
      hooks: isAlone ? {} : turn ? allHooks(env, turn) : settings.hooks,
      ...(!hasSandbox && sandbox && { sandbox }),
      ...(turn?.places.hasFilters && { includeGitInstructions: false }),
      permissions: { ...permissions, allow: [...allow, ...(hasSandbox || !turn ? [] : readable(turn.folder, permissions.additionalDirectories))], ask: strict('ask'),
        // Here and not as an option: that would also take skills from there as they are, with all that they allow themselves.
        additionalDirectories: turn ? [...besideOf(turn), ...turn.places.worktrees, ...(turn.files ? [turn.files.folder] : [])] : [],
        deny: [...strict('deny'), ...hidden.flatMap((one) => [`Read(/${one}/**)`, `Edit(/${one}/**)`]), `Edit(/${root}/**)`] },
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
        enableWeakerNetworkIsolation: !isAlone,
        excludedCommands: [],
        network: {
          deniedDomains: [limits, ...beside.map((one) => one.limits)].flatMap(({ network }) => network.deniedDomains),
          // This also opens every port of this computer, and what listens there could pass something on.
          allowLocalBinding: !isAlone,
          ...(isAlone && { allowedDomains: [], strictAllowlist: true, allowUnixSockets: [], allowMachLookup: [] }),
        },
        filesystem: {
          denyRead: [...placed('denyRead'), ...hidden, ...(alone?.sight.closed ?? []), ...(turn?.files ? [turn.files.all] : [])],
          ...(turn && { allowRead: [...(turn.files ? [turn.files.folder] : []), ...(alone ? [...alone.sight.open, ...turn.repositories.map(turn.isLook ? topOf : ({ folder }) => folder), ...turn.places.gitFolders, ...turn.places.gitToRead, alone.room.folder] : [])] }),
          // Git's folder can be outside the project, for a part of a repository or a linked worktree.
          allowWrite: [...(turn?.places.gitFolders ?? []), ...(alone ? [alone.room.folder, CWD_FILES] : [])],
          // What git and `claude` would run later, outside the sandbox.
          denyWrite: [...placed('denyWrite'), ...hidden, ...(turn?.files ? [turn.files.all] : []), root, '.git/hooks', '.git/config', '.claude', '.mcp.json', ...(turn?.places.closed ?? [])],
        },
        credentials: {
          ...limits.credentials,
          files: [limits, ...beside.map((one) => one.limits)].flatMap(({ credentials }) => credentials.files),
          envVars: [...[limits, ...beside.map((one) => one.limits)].flatMap(({ credentials }) => credentials.envVars), ...(isAlone ? secretNames({ ...env, ...settings.env }).map((name) => ({ name, mode: 'deny' as const })) : [])],
        },
      },
    }),
    // The SDK takes NODE_OPTIONS out, without saying why. In a terminal the agent and its commands have it. What opens a debugger is not in it any more.
    spawnClaudeCodeProcess: ({ command, args, cwd, env: given, signal }) => spawnRecorded(command, args, { cwd, env: env.NODE_OPTIONS ? { ...given, NODE_OPTIONS: env.NODE_OPTIONS } : given, signal }, process),
  };
}

/** After each command `claude` has it write there in which folder it ended, wherever its other files are. */
const CWD_FILES = `${disk.temporary[0]}/claude-${disk.userId}/cwd-*`;

/** A script that `claude` runs before each command. */
function roomFile({ room }: Alone): string {
  const file = join(room.folder, 'env.sh');
  const quoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  writeFileSync(file, Object.entries(room.env).map(([name, value]) => (value ? `export ${name}=${quoted(value)}\n` : `unset ${name}\n`)).join(''));
  return file;
}

/** The user's own hooks count everywhere, and those of a project for the work in it. */
function allHooks(env: Record<string, string>, { repositories, folder, extras }: OfTurn) {
  const folders = repositories.map((one) => one.folder);
  const ofProjects = repositories.map((one, index) => {
    const only = folders.length < 2 ? null : index ? { inside: true, folders: [one.folder] } : { inside: false, folders: folders.slice(1) };
    return isStarted(one) ? hooksIn(one.folder, projectSettings(env, one.settings).hooks, only) : {};
  });
  return [hooksIn(folder, merged(checkedSettings(env, []).hooks, extras.hooks)), ...ofProjects].reduce(merged);
}

/** Folders that the user added in their own settings. The agent may read there, but a change is outside the project, so it asks. */
const readable = (folder: string, added: string[]) =>
  added.map((path) => resolve(folder, path.replace(/^~(?=\/|$)/, homedir()))).filter((path) => !/[*?[\]()!\\]/.test(path)).map((path) => `Read(/${path}/**)`);

/** Whether the sandbox lets commands run without a question, as this turn starts. */
const startsFree = ({ hasCheckpoint, modeId }: Pick<Work, 'hasCheckpoint' | 'modeId'>) => hasCheckpoint && !ASKS_COMMANDS.has(modeId ?? 'ask');

/** In these modes every command asks, also in the sandbox. */
const ASKS_COMMANDS = new Set(['ask', 'plan']);

/**
 * Modes that an organisation turned off with managed settings, by the name Puffin gives them. The SDK reads
 * those as `claude` does, without starting it: the managed file, the profile of the computer, and what was
 * fetched from the organisation the last time. `given` is for a test, in place of those.
 */
export async function modesTurnedOffByOrganisation(folder: string, given?: Record<string, unknown>): Promise<string[]> {
  // Without the settings of the user and of projects: those are not of the organisation.
  const { effective } = await resolveSettings({ cwd: folder, settingSources: [], ...(given && { managedSettingsOverride: given }) });
  return [
    ...(effective.disableAutoMode === 'disable' || effective.permissions?.disableAutoMode === 'disable' ? ['auto'] : []),
    ...(effective.permissions?.disableBypassPermissionsMode === 'disable' ? ['full'] : []),
  ];
}

/**
 * What the user or their organisation turned off, with why. `noSafeguards` says why nobody gets the mode with Puffin's
 * safeguards, which would be a way around an Auto that was turned off. So too when that of the organisation cannot be read.
 */
async function offFor(program: ClaudeProgram, dataFolder: string) {
  // `claude` holds to it itself. This is only to say why, so a failure takes nothing away.
  const byOrganisation = await modesTurnedOffByOrganisation(dataFolder).catch((error: unknown) => (logFault('looking what the organisation turned off in Claude Code', error), null));
  const off = [
    ...(byOrganisation ?? []).map((modeId) => ({ modeId, reason: 'Your organisation turned this off for Claude Code.' })),
    ...modesTurnedOff(program.env).filter((modeId) => !byOrganisation?.includes(modeId)).map((modeId) => ({ modeId, reason: 'You turned this off in your Claude settings.' })),
  ];
  const hasNoAuto = off.some(({ modeId }) => modeId === 'auto');
  const noSafeguards = hasNoAuto ? [AUTO_TURNED_OFF] : byOrganisation === null ? [{ modeId: 'guarded', reason: 'Puffin could not see whether your organisation turned Auto off.' }] : [];
  return { off, hasNoAuto, noSafeguards };
}

/** What `claude` offers this user. */
const modelsOf = (program: ClaudeProgram, dataFolder: string, process: (pid: number) => void) =>
  askClaude(program, dataFolder, process, async (session): Promise<{ models: AgentModel[]; names: Map<string, string>; subscription: Subscription | undefined; hasKey: boolean }> => {
    const [found, subscription, { tokenSource = 'none', apiKeySource = 'none' }] = await Promise.all([session.supportedModels(), subscriptionOf(session), session.accountInfo()]);
    const { off, hasNoAuto, noSafeguards } = await offFor(program, dataFolder);
    /** Why a model has no Auto, and whether it gets the mode with Puffin's safeguards instead. */
    const autoOf = (hasIt: boolean): AgentModel['withoutModes'] => {
      if (hasNoAuto) return noSafeguards;
      if (hasIt) return [HAS_OWN_AUTO];
      return [{ modeId: 'auto', reason: 'Claude Code does not offer Auto for this model.' }, ...noSafeguards];
    };
    const models = found.map((model) => ({
      id: model.value,
      name: model.displayName,
      hasPrice: true,
      efforts: (model.supportedEffortLevels ?? []).map((id) => ({ id, name: id === 'xhigh' ? 'Extra high' : capital(id) })),
      defaultEffortId: null, // `claude` does not say; without a choice it uses its own.
      withoutModes: [...off, ...autoOf(Boolean(model.supportsAutoMode))],
    }));
    // “Default” comes first, and is the same model as one with a name.
    const names = new Map(found.map((model) => [model.resolvedModel ?? model.value, model.displayName]));
    for (const { value, resolvedModel } of found) names.set(value, names.get(resolvedModel ?? value)!);
    return { models, names, subscription, hasKey: tokenSource !== 'none' || apiKeySource !== 'none' };
  });

/** The name of this call may change. Then nothing is shown, and nobody waits long for it. */
async function subscriptionOf(session: Query): Promise<Subscription | undefined> {
  try {
    return await Promise.race([session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }).then(claudeSubscription), sleep(USED_TIME, undefined, { ref: false })]);
  } catch {
    return undefined;
  }
}

/** Starting `claude` for a question costs nothing, because no message is sent. */
async function askClaude<T>(program: ClaudeProgram, dataFolder: string, process: (pid: number) => void, question: (session: Query) => Promise<T>, extras?: Extras): Promise<T> {
  const messages = new MessageQueue();
  const session = query({ prompt: messages.stream(), options: { ...optionsFor(program, dataFolder, process, undefined, extras), cwd: dataFolder, persistSession: false } });
  const timer = setTimeout(() => session.close(), 20_000);
  try {
    return await question(session);
  } finally {
    clearTimeout(timer);
    messages.end();
    session.close();
  }
}

// ---- One question, with nothing but the model ----

/** What `claude` adds to a message by itself: files that the text names, instructions, memory, and the folder and system of the user. */
const NOT_FOR_IT = ['ATTACHMENTS', 'FILE_MENTIONS', 'CLAUDE_MDS', 'AUTO_MEMORY', 'ORG_MEMORY', 'ENVIRONMENT_INFO'];

/**
 * What closes `claude` off for a question of a plugin. `tools: []` alone is not enough: without `restricted`, and without the variable
 * for attachments, `claude` itself reads each `@/path` in the text and sends that file along. A version that does not know
 * `restricted` does not start. Tried with 2.1.358: tests/real/plugin-asks.spec.ts.
 */
export function sealedOptions({ path, env }: ClaudeProgram, { instruction, modelId, folder }: Pick<Ask, 'instruction' | 'modelId' | 'folder'>, process: (pid: number) => void): Options {
  const settings = signInSettings(env);
  return {
    pathToClaudeCodeExecutable: path,
    cwd: folder,
    env: { ...env, ...Object.fromEntries(NOT_FOR_IT.map((name) => [`CLAUDE_CODE_DISABLE_${name}`, '1'])), ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '20000', CLAUDE_CODE_MAX_RETRIES: '2' },
    model: modelId,
    systemPrompt: instruction,
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    plugins: [],
    skills: [],
    settingSources: [],
    extraArgs: { restricted: null, 'disable-slash-commands': null },
    settingsDelivery: 'initialize',
    settings: { ...settings, hooks: {}, disableAllHooks: true, autoMemoryEnabled: false },
    permissionMode: 'dontAsk',
    canUseTool: () => Promise.resolve({ behavior: 'deny', message: 'There are no tools here.' }),
    maxTurns: 1,
    persistSession: false,
    title: 'Puffin', // Or it asks a model for one.
    spawnClaudeCodeProcess: ({ command, args, cwd, env: given, signal }) => spawnRecorded(command, args, { cwd, env: given, signal }, process),
  };
}

/** What `claude` says that it has. Null when that is nothing. Parts of `claude` itself are plugins too, and give its model nothing here. */
export function openIn({ tools, mcp_servers, plugins }: Pick<SDKSystemMessage, 'tools' | 'mcp_servers' | 'plugins'>): string | null {
  const added = plugins.filter(({ path }) => path !== 'builtin');
  const all = [...tools.map((name) => `the tool ${name}`), ...mcp_servers.map(({ name }) => `the server ${name}`), ...added.map(({ name }) => `the plugin ${name}`)];
  return all.length ? all.join(', ') : null;
}

/**
 * `claude` tells its model the email address of who is signed in, and nothing turns that off. So it is taken out of the answer, also with
 * other signs between the letters. When the question has it, the plugin knows it already. A model can still write it in a way that is not known here.
 */
export function withoutEmail(answer: string, email: string | undefined, question: string): string {
  if (!email || question.toLowerCase().includes(email.toLowerCase())) return answer;
  const between = '(?:[^\\p{L}\\p{N}]|\\bat\\b|\\bdot\\b){0,8}';
  return answer.replace(new RegExp((email.match(/[\p{L}\p{N}]/gu) ?? []).join(between), 'giu'), '(your email address)');
}

async function answerSealed(ask: Ask): Promise<Answered> {
  const program = await findClaude();
  await checkVersion(program);
  ask.signal.throwIfAborted();
  const { promise: isOver, resolve: over } = Promise.withResolvers<void>();
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield { type: 'user', message: { role: 'user', content: ask.text }, parent_tool_use_id: null };
    await isOver;
  }
  const session = query({ prompt: prompt(), options: sealedOptions(program, ask, ask.process) });
  const stop = () => session.close();
  ask.signal.addEventListener('abort', stop, { once: true });
  let text = '';
  let isChecked = false;
  let full: { until: number | null } | null = null;
  try {
    for await (const message of session) {
      if (message.type === 'system' && message.subtype === 'init') {
        const open = openIn(message);
        if (open) throw new ProblemError('agent-unavailable', `Claude Code did not close itself off: it still has ${open}. So Puffin does not use its answer.`, 'Look for an update of Puffin.');
        isChecked = true;
      } else if (message.type === 'rate_limit_event') {
        const { status, resetsAt } = message.rate_limit_info;
        if (status === 'rejected') full = { until: resetsAt === undefined ? null : resetsAt * 1000 };
      } else if (message.type === 'assistant') {
        const said = message.message.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('');
        // An answer that is too long is cut off, and what there is of it counts.
        if (message.error && message.error !== 'max_output_tokens') {
          const { code, message: why, until } = problemFor(message.error, said, full).problem;
          throw new ProblemError(code, why, code === 'agent-not-signed-in' ? 'Run `claude` in a terminal and sign in there.' : 'Try it again later.', until);
        }
        if (!message.error) text += said;
        if (!isChecked) throw new ProblemError('agent-unavailable', 'Claude Code did not say what it can do, so Puffin does not use its answer.');
      } else if (message.type === 'result') {
        if (!text) throw new ProblemError('agent-failed', 'Claude Code gave no answer.', 'Try it again.');
        const { dollars, inputTokens, cachedTokens, outputTokens } = totalsOf(message.modelUsage, message.total_cost_usd);
        const { email } = await session.accountInfo(); // Without an answer to this one there is none at all.
        const answer = [email, ownEmail(program.env)].reduce<string>((left, one) => withoutEmail(left, one, ask.text), text);
        return { text: answer.slice(0, ask.most), usage: { inputTokens, cachedTokens, outputTokens, dollars } };
      }
    }
    ask.signal.throwIfAborted();
    throw new ProblemError('agent-failed', 'Claude Code stopped before it answered.', 'Try it again.');
  } catch (error) {
    ask.signal.throwIfAborted();
    throw error;
  } finally {
    ask.signal.removeEventListener('abort', stop);
    over();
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

const puffinServer = (tools: PuffinTool[]) =>
  createSdkMcpServer({ name: 'puffin', alwaysLoad: true, tools: tools.map(({ name, description, input, call }) => tool(name, description, input, (request) => answer(name, () => call(request as never)))) });

/** In the sandbox these run without a question when there is a checkpoint, unless something in the call has to be asked. */
const FREE = new Set(['Bash', 'Edit', 'Glob', 'Grep', 'LSP', 'NotebookEdit', 'Read', 'Skill', 'Task', 'Agent', 'WebSearch', 'Write']);

interface Extra {
  /** The user signs in to GitHub with a variable that the sandbox does not get. */
  hasToken: boolean;
  /** Where `claude` lets the agent write its plan. */
  plans: string;
  /** Gives the agent a message. */
  say(text: string): void;
  /** These words of the user go with the answer of the tool. */
  told(text: string): void;
}


/**
 * Looks at every tool call, also those of helper agents and skills, before `claude` decides. Without
 * the sandbox `claude` decides by its mode and the rules in the settings, as in a terminal, and this
 * only adds a question before a push, a post and a change of what a hook starts. With the sandbox it
 * asks what the sandbox cannot stop, and lets the rest run. Full access asks nothing. Rules that deny
 * always hold.
 *
 * In the Auto of `claude` itself this asks nothing of its own and judges nothing: only what the user set
 * holds (`refusal`, and with the sandbox what keeps it closed), and what `claude` asks is shown. In
 * "guarded" its safeguards say what is asked, and the rest runs.
 */
export class Guard {
  /** Worktrees in which the user agreed to work without a checkpoint. */
  readonly agreed = new Set<string>();
  /** Why a call is asked and for which helper agent, by the id of the call. */
  private readonly asked = new Map<string, { reason: string | null; helper: string | null; cwd: string }>();
  /** Where the last command started. Of a network address nobody says which command wants it. */
  private lastFolder: string;
  private readonly folders: string[];
  /** What the user allowed for good in this turn, by folder. Only with several repositories. */
  private readonly allowed = new Map<string, string[]>();

  constructor(
    private readonly turn: Pick<Work, 'repositories' | 'folder' | 'hasCheckpoint' | 'sandbox' | 'modeId' | 'isAlone' | 'isLook' | 'unattended' | 'files' | 'isSafeguardOn'>,
    private readonly dataFolder: string,
    private readonly places: Places,
    private readonly events: TurnEvents,
    private readonly mode: Mode,
    private readonly extra: Extra,
    private readonly autoCheck: AutoCheck,
    env: Record<string, string>,
  ) {
    this.folders = turn.repositories.map(({ folder }) => folder);
    this.lastFolder = turn.folder;
    this.beganOpen = seesOwnData(turn);
    if (this.folders.length > 1) for (const { folder, settings, allowRules } of turn.repositories) this.allowed.set(folder, [...projectSettings(env, settings).permissions.allow, ...allowRules]);
  }

  /** The Auto of `claude`. A run that Puffin starts by itself is none that the user chose. */
  private get isOwnCheck() {
    return this.mode.id === 'auto' && !this.turn.isAlone;
  }

  private get seesOwnData() {
    return seesOwnData({ ...this.turn, modeId: this.mode.id });
  }

  /** Whether the turn began with Puffin's data open. Then `claude` has no rules of its own that keep a search out of it. */
  private readonly beganOpen: boolean;

  /** The repository that something belongs to: by the file, by where a command works, or else where it starts. */
  private repositoryFor(name: string, input: ToolInput, cwd: string): TurnRepository {
    const { repositories, folder } = this.turn;
    const file = changedFile(folder, name, input);
    const command = typeof input.command === 'string' ? placeOf(input.command, cwd, this.folders)?.folder : undefined;
    const place = file ?? command ?? realPath(cwd);
    return repositories.find((one) => isInside(one.folder, place)) ?? repositories[0];
  }

  beforeTool: HookCallback = async (hook) => {
    if (hook.hook_event_name !== 'PreToolUse') return {};
    const input = hook.tool_input as ToolInput;
    const name = hook.tool_name;
    const decide = (permissionDecision: 'allow' | 'ask' | 'deny', permissionDecisionReason?: string) => ({
      hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision, permissionDecisionReason },
    });
    const refused = name === ADD_TOOL && hook.agent_id ? ONLY_MAIN : this.refusal(name, input, hook.cwd);
    if (refused) return decide('deny', refused);
    this.asked.set(hook.tool_use_id, { reason: null, helper: hook.agent_id ? (hook.agent_type ?? 'helper agent') : null, cwd: hook.cwd });
    if (name === 'Bash') this.lastFolder = this.repositoryFor(name, input, hook.cwd).folder;
    if (this.mode.id === 'full' || name === 'ExitPlanMode' || name === 'AskUserQuestion') return {};
    const path = name === 'Read' ? pathOf(this.turn.folder, input) : null;
    if (path !== null && isGiven(this.turn.files, path)) return decide('allow');
    const reason = await this.mustAsk(name, input, hook.cwd, this.mode.id, Boolean(hook.agent_id)).catch((error: unknown) => {
      logFault('checking what an agent wants to do', error);
      return 'Puffin could not check what this changes.';
    });
    this.asked.get(hook.tool_use_id)!.reason = reason;
    if (reason) return decide('ask', reason);
    // In Auto the check of `claude` judges a tool of a plugin or of the browser too, so nothing is said here.
    if (isOurs(name)) return this.isOwnCheck && asksItself(name) ? {} : decide('allow');
    // What no safeguard is about runs. Deny and ask rules of the user count all the same.
    if (this.mode.id === 'guarded') return decide('allow');
    if (['ask', 'edits'].includes(this.mode.id) && this.isAllowed(name, input, hook.cwd)) return decide('allow');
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
    const reason = this.refusal('Bash', input, hook.cwd) ?? (this.mode.id === 'full' ? null : await this.mustAsk('Bash', input, hook.cwd));
    return reason ? { hookSpecificOutput: { hookEventName: 'PreSkillShellCommand', permissionDecision: 'deny', permissionDecisionReason: reason } } : {};
  };

  askUser: CanUseTool = async (name, given, { decisionReason, suggestions, toolUseID, autoModeUnchecked }) => {
    // A copy, so that what is shown is what runs.
    const input = structuredClone(given);
    const { folder, sandbox } = this.turn;
    const { events } = this;
    const beside = this.folders.slice(1);
    try {
      if (name === 'AskUserQuestion') return { behavior: 'allow', updatedInput: { ...input, answers: await answers(input, events) } };
      const { reason, helper, cwd } = this.asked.get(toolUseID) ?? { reason: null, helper: null, cwd: this.lastFolder };
      const where = this.repositoryFor(name, input, cwd);
      if (name === 'ExitPlanMode') return await this.showPlan(input, helper);
      // Those ask by themselves, with what they really do. In Auto `claude` can want a yes for one of a plugin too.
      if (this.mode.id === 'full' || (isOurs(name) && !(this.isOwnCheck && asksItself(name)))) return { behavior: 'allow', updatedInput: input };
      const isPlanning = this.mode.id === 'plan';
      if (isPlanning && changedFile(folder, name, input) !== null) return { behavior: 'deny', message: 'You are planning: change no files. Write the plan in the plan file, and use ExitPlanMode when it is ready.' };
      const refused = autoModeUnchecked ? this.autoCheck.refusal() : null;
      if (refused) return { behavior: 'deny', message: refused };
      const { title, note } = describeTool(folder, name, input, beside);
      const address = name === 'SandboxNetworkAccess' || (sandbox && name === 'WebFetch') ? (hostOf(input) ?? undefined) : undefined;
      const theirs = autoModeUnchecked ? UNCHECKED : /^This command requires approval\.?$/.test(decisionReason ?? '') ? null : (decisionReason ?? null);
      const why = address ? ADDRESS_REASON : (reason ?? (isPlanning && name === 'Bash' ? ONLY_PLANNING : theirs));
      // Not when Puffin itself had a reason to ask: it would ask again all the same. In Auto the model judges.
      const kept: PermissionUpdate[] = [];
      const offer = reason || address || isPlanning || this.mode.id === 'auto' ? null : ruleFrom(input, suggestions, beside.length ? where.name : null);
      const isSure = !beside.length || (offer !== null && isAllowed(offer.rules, where.folder, this.folders, name, input, cwd));
      const onChosen = () => void (beside.length ? this.allowed.get(where.folder)!.push(...offer!.rules) : kept.push({ ...offer!.update, destination: 'session' }));
      const always = offer && isSure ? { rule: offer.words, rules: offer.rules, onChosen } : null;
      const allowed = await events.approve({ title, detail: approvalDetail(folder, input, note, beside), note, reason: why, helper, address, always: always ?? undefined, repositoryId: where.id, inAuto: !address && !this.isOwnCheck && (await this.isForAuto(name, input, cwd)), byAgent: !reason && !address && !(isPlanning && name === 'Bash'), forChat: (helper === null && (await this.forChat(input, cwd, where))) || undefined });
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
    if (modeId === null && text) this.extra.told(text);
    if (modeId === null) return { behavior: 'deny' as const, message: `The user does not agree with the plan yet${text ? `, and says: ${text}` : '.'} Change the plan file, then use ExitPlanMode again.` };
    this.mode.id = modeId;
    if (text) this.extra.say(text);
    return { behavior: 'allow' as const, updatedInput: input, updatedPermissions: [{ type: 'setMode' as const, mode: claudeMode(modeId), destination: 'session' as const }] };
  }

  /** With several repositories: by a rule of the one where all of it happens. With one, `claude` has the rules itself. */
  private isAllowed(name: string, input: ToolInput, cwd: string): boolean {
    if (this.folders.length < 2) return false;
    const { folder } = this.repositoryFor(name, input, cwd);
    return isAllowed(this.allowed.get(folder)!, folder, this.folders, name, input, cwd);
  }

  /** What an agent does by itself stays in its copy, also what it reads: nobody sees it before it goes out. */
  private refusalAlone(name: string, input: ToolInput): string | null {
    if (!ALONE_TOOLS.includes(name) && name !== 'Agent' && name !== MESSAGE_TOOL && !isProposal(name)) return NOT_ALONE;
    const { folder, files } = this.turn;
    const isOwn = (path: string) => isGiven(files, path) || this.turn.repositories.some((one) => isInside(realPath(this.turn.isLook ? topOf(one) : one.folder), path));
    const isInCopy = [input.file_path, input.notebook_path, input.path].every((path) => typeof path !== 'string' || isOwn(realPath(resolve(folder, path.replace(/^~(?=\/|$)/, homedir())))));
    return isInCopy && !(name === 'Glob' && typeof input.pattern === 'string' && /^[/~]|\.\./.test(input.pattern)) ? null : 'Puffin lets you work by itself, so you can only read and change what is in your copy.';
  }

  /** A search that looks in Puffin's data or kept files. After a mode that was open, also one that would pass through them. */
  private searchesOwnData(name: string, input: ToolInput): boolean {
    const searched = searchedBy(this.turn.folder, name, input);
    if (searched === null) return false;
    const data = realPath(this.dataFolder);
    return namesKeptPlace(searched) || isInside(data, searched) || (this.beganOpen && [data, ...otherKeptPlaces([])].some((place) => isInside(searched, place)));
  }

  /** What never happens, whatever the user would say, with what the agent can do instead. */
  private refusal(name: string, input: ToolInput, cwd: string): string | null {
    const alone = this.turn.isAlone ? this.refusalAlone(name, input) : null;
    if (alone) return alone;
    const file = changedFile(this.turn.folder, name, input);
    const command = typeof input.command === 'string' ? input.command : null;
    const changes = (place: string) => (file !== null && isInside(place, file)) || (command !== null && changesIn(command, cwd, place));
    const closed = this.turn.repositories.find((one) => one.access === 'read' && changes(one.repository ?? one.folder));
    if (closed) return `The user lets you only read ${closed.name}. Change nothing in it.`;
    const path = pathOf(this.turn.folder, input);
    if (!this.seesOwnData && (reaches(realPath(this.dataFolder), this.turn.folder, input) || (command !== null && (namesKeptPlace(command) || namesOwnData(command, cwd, [realPath(this.dataFolder), this.dataFolder]))) || (path !== null && namesKeptPlace(path)) || this.searchesOwnData(name, input))) return OWN_DATA;
    const given = (path !== null && refusesFile(this.turn.files, path, file !== null)) || (command !== null && refusesCommand(this.turn.files, command, cwd));
    if (given) return given;
    if (input.isolation !== undefined) return 'Helper agents work in the same folder here. Leave out isolation.';
    if (!this.turn.sandbox || command === null) return null;
    if (input.dangerouslyDisableSandbox === true) return 'Commands cannot leave the sandbox here. Try it without that option.';
    if (this.extra.hasToken && /(^|[\s;&|(/])gh\s/.test(command)) return NO_TOKEN;
    const refused = sendsSomething(command)?.kind === 'push' ? NO_PUSH : needsGitTool(command);
    return refused && this.turn.isAlone ? NOT_ALONE : refused; // It has no tool for it either.
  }

  /** Why a call has to be asked, whatever `claude` itself thinks of it. */
  private async mustAsk(name: string, input: ToolInput, cwd: string, modeId = this.mode.id, isHelper = false): Promise<string | null> {
    const { folder, repositories, hasCheckpoint, sandbox } = this.turn;
    if (modeId === 'guarded') return this.safeguarded(name, input, cwd, isHelper);
    const inAny = (check: (one: string) => string | null) => (this.folders.some((one) => check(one) === null) ? null : check(folder));
    const { hookScripts, closed } = this.places;
    const file = changedFile(folder, name, input);
    // What the sandbox holds for commands, held for the tools that read and change files too.
    const pastSandbox = () =>
      (file && hookScripts.some((path) => isInside(path, file)) ? HOOK_REASON : null)
      ?? (file && modeId === 'plan' && isInside(this.extra.plans, file) ? null : (inAny((one) => leavesFolder(one, name, input)) ?? inAny((one) => readsKeys(one, name, input))));
    const isClosed = file !== null && closed.some((path) => isInside(path, file));
    // In the Auto of `claude` only what the user set holds: with the sandbox, what keeps it closed.
    if (modeId === 'auto' && !this.turn.isAlone) {
      if (!sandbox) return null;
      if (name === 'WebFetch' || name === 'SandboxNetworkAccess') return ADDRESS_REASON;
      return pastSandbox() ?? (isClosed ? SETTINGS_REASON : null);
    }
    const command = typeof input.command === 'string' ? input.command : null;
    const isOfOthers = command !== null && repositories.some((one) => one.isOfOthers) && whatItDoes(command, cwd, []) !== 'reads';
    if (file && hookScripts.some((path) => isInside(path, file))) return HOOK_REASON;
    if (!sandbox) {
      const sending = command === null ? null : sendsSomething(command);
      if (isCertain(sending)) return `${sending.reason} ${SENDS_REASON}`;
      if (sending?.kind === 'maybe') return sending.reason;
      if (command !== null && changesOneOf(hookScripts, command, cwd)) return HOOK_REASON;
      if (this.isTheirs(command, file, cwd)) return THEIRS_REASON;
      if (isOfOthers) return OTHERS_REASON;
      return this.losesWork(command, file, cwd);
    }

    if (name === 'WebFetch' || name === 'SandboxNetworkAccess') return ADDRESS_REASON;
    const agreed = [...this.agreed];
    if (command !== null) return sendsSomething(command)?.reason ?? (isOfOthers ? OTHERS_REASON : null) ?? (hasCheckpoint ? await firstOf(repositories, (repository) => destroys(command, cwd, repository, agreed)) : null);
    if (file && modeId === 'plan' && isInside(this.extra.plans, file)) return null;
    const reason = pastSandbox();
    if (reason) return reason;
    if (this.worktreeOf(name, input)) return WORKTREE_REASON;
    if (isClosed) return SETTINGS_REASON;
    return file && hasCheckpoint ? firstOf(repositories, (repository) => destroysFiles(repository, [file], agreed)) : null;
  }

  /** With Puffin's safeguards: why this asks, or null when it runs. */
  private async safeguarded(name: string, input: ToolInput, cwd: string, isHelper: boolean): Promise<string | null> {
    const { folder, repositories, sandbox, isSafeguardOn } = this.turn;
    if (name === 'WebFetch' || name === 'SandboxNetworkAccess') return sandbox ? ADDRESS_REASON : null;
    const around: Surroundings = { repositories, hookScripts: this.places.hookScripts, closed: this.places.closed, worktrees: this.places.worktrees, agreed: this.agreed };
    const concerns: Concern[] = [];
    const file = changedFile(folder, name, input);
    if (name === 'Bash') {
      if (typeof input.command !== 'string') return UNREADABLE; // Then nothing about it could be checked.
      // What the user allowed for this chat is for the agent they talk to.
      const isAllowedInChat = !isHelper && (await isChosen(this.chatRules, input.command, cwd, this.folders));
      concerns.push(...(await commandConcerns(input.command, cwd, around)).filter(({ id }) => !isAllowedInChat || (id !== 'push' && id !== 'post')));
    } else if (file) concerns.push(...(await fileConcerns([file], around)));
    else if (name.startsWith('mcp__') && !isOurs(name)) concerns.push({ id: 'tools', reason: TOOL_REASON });
    const keys = this.folders.some((one) => readsKeys(one, name, input) === null) ? null : readsKeys(folder, name, input);
    if (keys) concerns.push({ id: 'outside', reason: keys });
    return askedBy(concerns, isSafeguardOn);
  }

  /** What the user can allow for this chat, with a push or a post in "guarded". */
  private async forChat({ command }: ToolInput, cwd: string, { chatRules }: TurnRepository): Promise<Always | null> {
    if (this.mode.id !== 'guarded' || this.turn.sandbox || !chatRules || typeof command !== 'string') return null;
    const choice = await choiceFor(command, cwd, this.folders).catch(() => null);
    return choice && { rule: choice.words, rules: choice.rules, onChosen: () => void chatRules.push(...choice.rules) };
  }

  /** They are for the agent that the user talks to: a helper agent of it asks each time. */
  private get chatRules() {
    return this.turn.repositories.flatMap(({ chatRules }) => chatRules ?? []);
  }

  /** Whether this would not be asked in Auto, where the check of `claude` judges it. */
  private async isForAuto(name: string, input: ToolInput, cwd: string): Promise<boolean> {
    return (await this.mustAsk(name, input, cwd, 'auto').catch(() => 'not known')) === null;
  }

  /** Whether this changes the folder of the user, and not the copy. Only an Accept does that without a question. */
  private isTheirs(command: string | null, file: string | null, cwd: string): boolean {
    if (file !== null && this.folders.some((one) => isInside(one, file))) return false;
    return this.turn.repositories.some(({ folder, origin }) => folder !== origin && (file !== null ? isInside(realPath(origin), realPath(file)) : command !== null && worksIn(command, cwd, origin)));
  }

  /** Without the sandbox: why the user cannot get back what this changes in the project. The rest, also outside it, is up to `claude`. */
  private async losesWork(command: string | null, file: string | null, cwd: string): Promise<string | null> {
    const { repositories, hasCheckpoint } = this.turn;
    if (file !== null && !this.folders.some((one) => isInside(one, file))) return null;
    if (!hasCheckpoint || !repositories[0].repository) return (command !== null ? this.folders.some((one) => changesSomething(command, cwd, one)) : file !== null && existsSync(file)) ? NO_CHECKPOINT : null;
    const agreed = [...this.agreed];
    if (command !== null) return firstOf(repositories, (repository) => destroys(command, cwd, repository, agreed));
    if (file === null) return null;
    return this.places.worktrees.some((path) => isInside(path, file) && !this.agreed.has(path)) ? WORKTREE_REASON : firstOf(repositories, (repository) => destroysFiles(repository, [file], agreed));
  }

  /** The other worktree in which this changes a file, when the user did not agree with that yet. */
  private worktreeOf(name: string, input: ToolInput): string | undefined {
    const file = changedFile(this.turn.folder, name, input);
    return file === null ? undefined : this.places.worktrees.find((path) => isInside(path, file) && !this.agreed.has(path));
  }
}

/** These ask the user by themselves, with what they really do. */
const OURS = new Set([PUSH_TOOL, GIT_TOOL, ADD_TOOL]);
const isOurs = (tool: string) => OURS.has(tool) || isOfBranches(tool) || isProposal(tool) || asksItself(tool);

/** The first reason that one of the repositories gives. */
async function firstOf(repositories: TurnRepository[], reasonFor: (repository: string) => Promise<string | null>): Promise<string | null> {
  for (const { repository } of repositories) {
    const reason = repository && (await reasonFor(repository));
    if (reason) return reason;
  }
  return null;
}

/** The rule that `claude` offers for "always", as a terminal does. Null when it has none, or one that we cannot say exactly. */
function ruleFrom({ command }: ToolInput, suggestions: PermissionUpdate[] = [], repository: string | null) {
  const update = suggestions.find((one) => one.type === 'addRules' && one.behavior === 'allow');
  if (update?.type !== 'addRules' || !update.rules.length) return null;
  // For some commands `claude` puts the text of its own menu where the rule should be.
  if (typeof command === 'string' && !update.rules.every(({ ruleContent }) => command.includes((ruleContent ?? '').replace(/ \*$/, '')))) return null;
  const words = update.rules.map(ruleInWords);
  if (!words.every((one) => one !== null)) return null;
  return { update, words: `${words.join(' and ')}, in ${repository ?? 'this project'}`, rules: update.rules.map(ruleText) };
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
export class TurnReader {
  private messageId = '';
  /** Messages whose text came in pieces, so that it is not shown again as a whole. */
  private readonly streamed = new Set<string>();
  private readonly steps = new Map<string, ReturnType<typeof describeTool> & { helper: string | null; /** The call that asked the helper which does this. */ parent: string | null; /** It was not told how it ended. */ isOpen: boolean }>();
  /** The kind of helper agent, by the id of the call that started it. */
  private readonly helpers = new Map<string, string>();
  private readonly used = new Map<string, Omit<Usage, 'dollars'>>();
  private failure: { error: NonNullable<SDKAssistantMessage['error']>; text: string } | null = null;
  /** The subscription takes no more, until then when `claude` says it. */
  private full: { until: number | null } | null = null;
  /** What this turn costs up to now, when `claude` said so. */
  private dollars: number | null = null;

  constructor(
    private readonly folder: string,
    private readonly beside: string[],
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
      if (block.type === 'text' && error) this.failure = { error, text: block.text };
      else if (block.type === 'text' && !this.streamed.has(message.id)) this.events.text(message.id, block.text);
      if (block.type !== 'tool_use') continue;
      const step = describeTool(this.folder, block.name, block.input as ToolInput, this.beside);
      if (step.hidden) continue;
      if (block.name === 'Agent' || block.name === 'Task') this.helpers.set(block.id, helperName(block.input as ToolInput));
      this.steps.set(block.id, { ...step, helper, parent: parent_tool_use_id, isOpen: true });
      this.show(block.id, 'working', null);
    }
  }

  limit({ status, resetsAt }: SDKRateLimitInfo) {
    // Said again when it is free, such as after another model was chosen.
    this.full = status === 'rejected' ? { until: resetsAt ? resetsAt * 1000 : null } : null;
  }

  toolResults({ message }: Pick<SDKUserMessage, 'message'>) {
    if (typeof message.content === 'string') return;
    for (const block of message.content) {
      if (block.type !== 'tool_result') continue;
      this.show(block.tool_use_id, block.is_error ? 'failed' : 'done', outputOf(block.content));
      // A helper that was ended tells nothing more of what it was doing.
      if (this.helpers.has(block.tool_use_id)) for (const [id, step] of this.steps) if (step.parent === block.tool_use_id && step.isOpen) this.show(id, 'failed', 'The helper agent ended before this finished.');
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

  /** With `isCut`, Puffin ended what it was doing, to give it a message of the user. That is no failure. */
  result(result: SDKResultMessage, events: TurnEvents, isCut = false) {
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
    if (isCut) return;
    if (this.failure) throw problemFor(this.failure.error, this.failure.text, this.full);
    // It also says so when the check of Auto gave no verdict on a command. That one was refused, and its step says so; the turn itself ended well.
    // One is enough, whatever else was refused: a no of the user or of Puffin never makes a report an error. A real failure is the `failure` above, or says how it ended.
    const isRefusalOnly = result.subtype === 'success' && result.permission_denials.some((one) => one.auto_mode_unchecked);
    if (result.is_error && !isRefusalOnly) {
      const text = result.subtype === 'success' ? result.result : result.errors.join(' ');
      throw new ProblemError('agent-failed', `Claude Code stopped: ${text || 'it did not say why.'}`, 'Choose Continue to try again.');
    }
  }

  private show(id: string, state: 'working' | 'done' | 'failed', output: string | null) {
    const step = this.steps.get(id);
    if (!step) return;
    step.isOpen = state === 'working';
    this.events.step(id, { action: step.action, title: step.title, detail: step.detail, note: step.note, helper: step.helper, ...(this.helpers.has(id) && { isHelper: true }), output, state });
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

function problemFor(error: NonNullable<SDKAssistantMessage['error']>, text: string, full: { until: number | null } | null): ProblemError {
  if (error === 'authentication_failed') return notSignedIn();
  // The same error comes when the service only is too busy for a moment. Then nothing was said of the subscription.
  if (error === 'rate_limit' && full) return atLimit('Claude Code', text, full.until);
  if (error === 'rate_limit' || error === 'overloaded') return new ProblemError('agent-failed', `Anthropic is too busy for this at the moment. ${text}`, 'Wait a minute, then choose Continue.');
  if (error === 'billing_error') return atLimit('Claude Code', text, null);
  return new ProblemError('agent-failed', `Claude Code stopped: ${text}`, 'Choose Continue to try again.');
}

/** What the user says, as the stream that the SDK reads. */
class MessageQueue {
  private readonly waiting: { text: string; ofUser: string[]; priority: 'now' | 'next' }[] = [];
  /** What `claude` was given and did not show to have yet. */
  private readonly given = new Map<string, string[]>();
  private isHeld = false;
  private wake = () => {};
  private ended = false;

  constructor(private readonly files?: Work['files']) {}

  /** `claude` does not have everything yet: a picture takes a moment. */
  get isBusy() {
    return this.waiting.length > 0;
  }

  /** `claude` was given something, and did not show to have it. */
  get hasUnread() {
    return this.given.size > 0;
  }

  /** With what the engine gave us of it, each as it came. */
  add(text: string, ofUser = [text], priority: 'now' | 'next' = 'next') {
    this.waiting.push({ text, ofUser, priority });
    this.wake();
  }

  /** What was in this message. */
  read(id: string | undefined): string[] {
    const texts = this.given.get(id ?? '') ?? [];
    this.given.delete(id ?? '');
    return texts;
  }

  /** The user stopped the turn: what it does not have now, it does not get. */
  hold() {
    this.isHeld = true;
  }

  end() {
    this.ended = true;
    this.wake();
  }

  private async contentOf(text: string): Promise<SDKUserMessage['message']['content']> {
    const files = (await this.files?.namedIn(text)) ?? [];
    if (!files.length) return text;
    const parts = await Promise.all(files.map(async (file) => file.kind === 'text' ? [{ type: 'text' as const, text: `${file.label}\n${file.text}` }] : [
      { type: 'text' as const, text: file.label },
      { type: 'image' as const, source: { type: 'base64' as const, media_type: file.type as 'image/png' | 'image/jpeg', data: await inBase64(file) } },
    ]));
    return [{ type: 'text', text }, ...parts.flat()];
  }

  async *stream(): AsyncGenerator<SDKUserMessage> {
    while (!this.ended) {
      const next = this.isHeld ? undefined : this.waiting[0];
      if (next !== undefined) {
        const content = await this.contentOf(next.text);
        if (this.isHeld || this.ended) continue;
        this.waiting.shift();
        const uuid = randomUUID();
        this.given.set(uuid, next.ofUser);
        yield { type: 'user', uuid, message: { role: 'user', content }, parent_tool_use_id: null, priority: next.priority };
      } else await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }
}

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
