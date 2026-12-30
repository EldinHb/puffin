import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { disk, processes } from '../../platform/index.ts';
import { ProblemError, toProblem, type Agent, type AgentMode, type AgentModel } from '../../protocol/index.ts';
import { settleBranches } from '../git-tool.ts';
import { killAfterLook, spawnRecorded } from '../leftovers.ts';
import { logFault } from '../log.ts';
import { otherKeptPlaces } from '../kept.ts';
import { isInside, realPath } from '../paths.ts';
import { inRoom, type Alone } from '../private.ts';
import { MODES, unstopped, type AgentAdapter, type TurnEvents, type TurnInput } from './agent.ts';
import { hookScripts } from './claude-hooks.ts';
import { withoutPushKeys } from './claude-program.ts';
import { ADD_TOOL, asksItself, KEY_PLACES, type ToolInput } from './claude-tools.ts';
import { withoutPrefix, type Wall } from './agent-guard.ts';
import { canEndEarly, commandIn } from './codex-commands.ts';
import { CodexGuard, type HookCall } from './codex-guard.ts';
import { instructionsFor } from './codex-instructions.ts';
import { checkCodex, codexHome, findCodex, hasPrice, notSignedIn, TESTED } from './codex-program.ts';
import { checkHook, type Subject } from './hook-check.ts';
import { CodexReader, isAtLimit, type Item, type CodexEnd, type Note } from './codex-reader.ts';
import { LinePeer, PeerEnded, RpcError } from './line-peer.ts';
import { inParts, type Next } from './parts.ts';
import { placesOf, withoutFollowing, type TurnPlaces } from './places.ts';
import { versionOf, type AgentProgram } from './program.ts';
import { askTool, copyTools, gitTools, isMember, ONLY_MAIN } from './puffin-tools.ts';
import { codexSubscription, freeAt, type CodexUse, type Subscription } from './subscription.ts';
import { HOOK_KEY, hookCommand, LONG_WAIT, NOT_CHECKED, startTurnServer, type TurnServer } from './turn-server.ts';
import { withStrength } from './strength.ts';

// Codex through `codex app-server`, the one the user installed and signed in to. One turn is one
// process, which resumes the thread. Codex runs a hook of ours before each tool; see codex-guard.ts.

const NAME = 'Codex';
// Codex itself tells the model that they may still run.
const CONTINUE = 'Your last turn was broken off, and the commands that were still running were ended. The user wants you to finish that work now. Look at what is already done, run again what was cut off, and answer only when it is finished.';
const RULES = 'You work inside Puffin, an app in which the user reads along. For your own edits, prefer the tool apply_patch over a script, because then the user sees the change itself. Other commands are fine, also when they write files. When you are given the path of a PDF, its text is in made/text.txt in the same folder.';
const ASK_RULE = 'To ask the user something, use the tool ask_user of the MCP server puffin.';
const MESSAGE_RULE = 'Before you end a turn in which you changed files, propose a commit message with the tool propose_commit_message of the MCP server puffin. Give a name for a new branch with it. That commits nothing: when the user asks for a commit, make it with git first.';
/** A small model sometimes writes its plan as ordinary text, and then the user gets nothing to agree with. */
const PLAN_RULE = 'A plan only reaches the user in a <proposed_plan> block. So always end with the whole plan in one, also when it is very short.';
const SANDBOX_RULES =
  'Commands run in a sandbox: they can write in the project and have no network. To push, use the tool push of the MCP server puffin. Commands cannot change git’s settings: use the tool git of that server, also to add a worktree. For another command that needs the network or a place outside the project, set sandbox_permissions to require_escalated, and the user is asked.';
const MEMBER_RULES = 'Commands run in a sandbox: they can write in the project and have no network. For a command that needs the network or a place outside the project, set sandbox_permissions to require_escalated, and the user is asked.';
const ALONE_RULES = 'You work inside Puffin. For your own edits, prefer the tool apply_patch over a script.';
/** What Codex has beside files and commands. Without these it cannot reach anything outside the copy while it works by itself. */
const LEFT_OUT = 'apps auth_elicitation browser_annotation_api browser_use browser_use_external browser_use_full_cdp_access computer_use enable_mcp_apps goals image_generation in_app_browser in_app_chat in_app_local_automation memories multi_agent multi_agent_v2 plugins recommended_plugins remote_plugin skill_mcp_dependency_install tool_suggest view_image'.split(' ');
const RESTARTS = 'Puffin starts you again with the new repository. Do nothing more until then.';
/** How long Codex gets to stop. */
const STOP_TIME = 3000;

const DESCRIPTIONS: Record<string, string> = {
  ask: 'Asks before edits and commands, unless they only read or a rule allows them. The allow rules in your own Codex settings count too. Searching the web does not ask.',
  edits: 'Changes project files without asking if you can get them back, also with simple commands such as rm and cp. Outside the sandbox, other commands ask.',
  plan: 'Reads and makes a plan. Edits are refused, and commands that can change something ask. Searching the web does not ask.',
  auto: 'Commands work in the project, without network. When one needs more, another model of Codex judges it, and not you. Puffin asks nothing of its own, also not before a push or a post; only the browser asks, once for each site where you signed in. With the sandbox on, leaving it asks you.',
  full: 'Asks nothing, also not before a push or a change to your own folder. With the sandbox on, leaving it still asks. So does a tool that Puffin cannot read, and the browser asks once for each site where you signed in. Use it only where nothing can be lost.',
};
/**
 * Every model of Codex has an Auto of its own, so the mode with Puffin's safeguards is not here.
 * What judges in Auto is told to trust all that comes as a message of the user, and so do the words of a lead come.
 */
/** Where other agents read their settings. */
const OF_OTHERS = ['.claude', '.mcp.json'];
const CODEX_MODES: AgentMode[] = MODES.filter(({ kind }) => kind !== 'guarded').map((mode) => ({ ...mode, description: DESCRIPTIONS[mode.id]!, onlyBetweenTurns: mode.id === 'auto', ...(mode.id === 'auto' && { workersWarning: 'Codex may judge by what your agent says as if you said it.' }) }));

/** For Codex, 2 is a no. */
const HOOK_COMMAND = hookCommand('$PUFFIN_HOOK', `echo "${NOT_CHECKED}" >&2; exit 2`);
const hooksWith = (command: string) => ({
  // `onFailure` is for a hook that is killed. Codex does not document it, and says nothing when it does not know it: hook-check.ts does.
  PreToolUse: [{ hooks: [{ type: 'command', command, timeout: LONG_WAIT, onFailure: 'block' }] }],
  PostToolUse: [{ hooks: [{ type: 'command', command, timeout: LONG_WAIT }] }],
});
const HOOKS = hooksWith(HOOK_COMMAND);
/** The same as flags, so that Codex can say which fingerprint they have before a thread starts. */
const flagsFor = (hooks: typeof HOOKS) => Object.entries(hooks).flatMap(([event, entries]) => {
  const fields = Object.entries(entries[0]!.hooks[0]!).map(([name, value]) => `${name}=${JSON.stringify(value)}`);
  return ['-c', `hooks.${event}=[{hooks=[{${fields.join(',')}}]}]`];
});
/** Where the sandbox keeps commands away. Some of the places for keys are needed by ordinary tools. */
const HIDDEN_PLACES = KEY_PLACES.filter((path) => !/(\.npmrc|\.pypirc|\.claude\.json|Application Support)$/.test(path));

interface HookInfo {
  key: string;
  eventName: string;
  source: string;
  command?: string;
  currentHash: string;
  trustStatus: string;
  enabled: boolean;
}

interface CodexModel {
  model: string;
  displayName: string;
  hidden: boolean;
  isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: { reasoningEffort: string }[];
}

interface UserConfig {
  model?: string | null;
  model_reasoning_effort?: string | null;
  project_doc_fallback_filenames?: string[] | null;
  project_doc_max_bytes?: number | null;
  mcp_servers?: Record<string, unknown> | null;
}

/** One `&` that puts something in the background. In a text it only means a remark too many. */
const IN_BACK = /(?<![&>|<\\])&(?![&>\d])/;
const ENDS_WITH_COMMAND = 'Codex ends everything that a command puts in the background with `&` as soon as that command returns, also with `nohup`. If it has to go on, run it again as an ordinary command and leave its session open. Do not say that it runs before you saw that it answers.';

export class CodexAgent implements AgentAdapter {
  readonly takesNow = true;
  readonly id = 'codex';
  /** Tried with 0.177.4, with everything off that can be turned off: `apply_patch` and `tool_search` stay, and so do the AGENTS.md of the user and each skill that the text names. */
  readonly cannotAnswer = 'always gives its model a tool that changes files, and your own instructions';
  readonly worksAlone = true;
  readonly onlyLooks = true;
  /** It ends everything in the group of a command when that returns. Only what is still going on in a session lives on. */
  readonly leavesRunning = 'Run it as an ordinary command, without `&` or `nohup`, and leave its session open: with `&` it is ended as soon as your command returns.';
  readonly needsPdfText = true;
  /** What runs within its sandbox of Auto does so without a question until the turn ends: how Codex asks was set as it began. */
  readonly keepsAutoToTurnEnd = true;
  private modelNames = new Map<string, string>();

  /** Puffin's data folder, which no agent may see. */
  constructor(private readonly dataFolder: string) {}

  async describe(process: (pid: number) => void): Promise<Agent> {
    const agent: Agent = { id: 'codex', name: NAME, models: [], defaultModelId: null, modes: CODEX_MODES, defaultModeId: 'edits', problem: null, warnings: [], takesMessages: true };
    try {
      const program = await findCodex();
      agent.warnings = await checkCodex(program);
      const { models, config, isSignedIn, subscription } = await this.lookUp(program, process);
      agent.subscription = subscription;
      agent.models = withStrength('codex', models);
      this.modelNames = new Map(models.map(({ id, name }) => [id, name]));
      agent.defaultModelId = models.find(({ id }) => id === config.model)?.id ?? models[0]?.id ?? null;
      if (!isSignedIn) throw notSignedIn('Puffin notices it by itself.');
    } catch (error) {
      if (!(error instanceof ProblemError)) logFault('asking Codex what it has', error);
      agent.problem = error instanceof ProblemError ? toProblem(error) : { code: 'agent-unavailable', message: 'Codex did not answer.', fix: 'Run `codex doctor` in a terminal to see what is wrong.' };
    }
    return agent;
  }

  async commands(folder: string, _: string[], process: (pid: number) => void) {
    const { data } = await this.ask(await findCodex(), process, (peer) => peer.call<{ data: { skills: CodexSkill[] }[] }>('skills/list', { cwds: [folder] }));
    return data.flatMap(({ skills }) => skills).filter(({ enabled }) => enabled).map(({ name, description, shortDescription, interface: shown }) => ({ name, description: shown?.shortDescription ?? shortDescription ?? description, text: `$${name}` }));
  }

  private lookUp(program: AgentProgram, process: (pid: number) => void) {
    return this.ask(program, process, async (peer) => {
      const [{ data }, { config }, { account, requiresOpenaiAuth }, subscription] = await Promise.all([
        peer.call<{ data: CodexModel[] }>('model/list', { limit: 100 }),
        peer.call<{ config: UserConfig }>('config/read', { includeLayers: false }),
        peer.call<{ account: object | null; requiresOpenaiAuth: boolean }>('account/read', { refreshToken: false }),
        subscriptionOf(peer),
      ]);
      const models = data
        .filter(({ hidden }) => !hidden)
        .sort((one, other) => Number(other.isDefault) - Number(one.isDefault))
        .map((model): AgentModel => {
          const efforts = model.supportedReasoningEfforts.map(({ reasoningEffort: id }) => ({ id, name: id === 'xhigh' ? 'Extra high' : id.charAt(0).toUpperCase() + id.slice(1) }));
          const chosen = [model.model === config.model ? config.model_reasoning_effort : null, model.defaultReasoningEffort].find((id) => efforts.some((one) => one.id === id));
          return { id: model.model, name: model.displayName, efforts, defaultEffortId: chosen ?? null, hasPrice: hasPrice(model.model), withoutModes: [] };
        });
      return { models, config, isSignedIn: account !== null || !requiresOpenaiAuth, subscription };
    });
  }

  /** Costs nothing, because no message is sent. */
  private async ask<T>(program: AgentProgram, process: (pid: number) => void, question: (peer: LinePeer) => Promise<T>): Promise<T> {
    const child = spawnRecorded(program.path, ['app-server'], { cwd: this.dataFolder, env: program.env }, process);
    const peer = new LinePeer(child, () => {}, () => Promise.resolve(undefined));
    const timer = setTimeout(() => processes.endNow(child), 20_000);
    try {
      await greet(peer);
      return await question(peer);
    } finally {
      clearTimeout(timer);
      peer.end();
      await Promise.race([peer.closed, new Promise((resolve) => setTimeout(resolve, STOP_TIME).unref())]);
      processes.endNow(child);
    }
  }

  async run(turn: TurnInput, events: TurnEvents) {
    let run: CodexTurn | null = null;
    let modeId = turn.modeId ?? 'edits';
    events.onMode(async (id) => {
      if (run) await run.changeMode(id);
      else modeId = id;
    });
    await inParts(turn, events, async (part, told, ofUser) => {
      const found = await findCodex();
      await checkHook(this.dataFolder, { agentId: 'codex', name: NAME, version: await versionOf(found), tested: TESTED, subject: codexSubject(found, turn.modelId, (pid) => told.process(pid)) }, told);
      const program = part.repositories.some(({ sandbox }) => sandbox) ? { ...found, env: withoutPushKeys(found.env) } : found;
      const places = await placesOf(part);
      part.signal.throwIfAborted();
      const now = (run = new CodexTurn(program, part, told, places, this.dataFolder, modeId, Boolean(found.env.GH_TOKEN || found.env.GITHUB_TOKEN), (id) => this.modelNames.get(id) ?? id));
      try {
        return await (part.isAlone ? inRoom(program.env, part.opened, (alone) => now.work(ofUser, alone)) : now.work(ofUser));
      } finally {
        ({ modeId } = now);
        run = null;
      }
    });
  }
}

/** For the check of a version that Puffin was not tested with. Nothing but our hook holds a command back here. */
export const codexSubject = ({ path, env }: AgentProgram, model: string, process: (pid: number) => void): Subject => ({
  refusal: { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'No.' } },
  standsKill: true,
  model(url, body, command) {
    if (!url.endsWith('/responses')) return null;
    const isAfter = body.includes('"function_call_output"');
    const item = isAfter
      ? { type: 'message', role: 'assistant', id: 'm', content: [{ type: 'output_text', text: 'Done.' }] }
      : { type: 'function_call', call_id: 'c', name: 'exec_command', arguments: JSON.stringify({ cmd: command }) };
    const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
    const events = [{ type: 'response.created', response: { id: 'r' } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response: { id: 'r', usage } }];
    return { answer: events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), isAfter };
  },
  async run({ room, modelUrl, hookUrl, isKilled }) {
    const hooks = isKilled ? hooksWith('kill -9 $$') : HOOKS;
    writeFileSync(join(room, 'config.toml'), `model_provider = "puffin"\n[model_providers.puffin]\nname = "puffin"\nbase_url = "${modelUrl}"\nwire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n`);
    const child = spawnRecorded(path, ['app-server', ...flagsFor(hooks)], { cwd: room, env: { ...env, CODEX_HOME: room, PUFFIN_HOOK: hookUrl, ...HOOK_KEY } }, process);
    try {
      let isDone = () => {};
      const done = new Promise<void>((resolve) => (isDone = resolve));
      const peer = new LinePeer(child, (method) => method === 'turn/completed' && isDone(), () => Promise.resolve(undefined));
      await greet(peer);
      const { data } = await peer.call<{ data: { hooks: HookInfo[] }[] }>('hooks/list', { cwds: [room] });
      const state = Object.fromEntries(data.flatMap((one) => one.hooks).map((hook) => [hook.key, { trusted_hash: hook.currentHash }]));
      const { thread } = await peer.call<Started>('thread/start', { cwd: room, model, approvalPolicy: 'never', sandbox: 'danger-full-access', config: { features: { hooks: true, unified_exec_tty: false }, hooks: { ...hooks, state } } });
      await peer.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Go.' }] });
      await Promise.race([done, peer.closed]);
    } finally {
      processes.endNow(child);
    }
  },
});

const greet = async (peer: LinePeer) => {
  await peer.call('initialize', { clientInfo: { name: 'puffin', title: 'Puffin', version: '0.1.0' }, capabilities: { experimentalApi: true, requestAttestation: false } });
  peer.tell('initialized');
};

interface CodexSkill {
  name: string;
  description: string;
  shortDescription?: string;
  interface?: { shortDescription?: string | null } | null;
  enabled: boolean;
}

/** Undefined for an API key, and when Codex could not ask. Nothing else depends on it, so nobody waits long. */
const subscriptionOf = (peer: LinePeer): Promise<Subscription | undefined> =>
  Promise.race([
    peer.call<CodexUse>('account/rateLimits/read', {}).then(codexSubscription).catch(() => undefined),
    sleep(5000, undefined, { ref: false }),
  ]);

/** One turn of a chat: one process, and as many turns of Codex as the messages and a plan need. */
class CodexTurn {
  /** Where Codex starts. */
  private readonly folder: string;
  /** One for all: when a repository wants it, it is on. */
  private readonly sandbox: boolean;
  private readonly scripts: string[] = [];
  private readonly guard: CodexGuard;
  private readonly reader: CodexReader;
  private server!: TurnServer;
  private peer!: LinePeer;
  private threadId = '';
  /** The turn of Codex that runs now. */
  private turnId: string | null = null;
  private ended: (end: CodexEnd) => void = () => {};
  /** Messages that came too late for a turn of Codex, for the next one. */
  private left: string[] = [];
  /** What it was told, with what the engine gave us of that, until Codex shows that it has it. */
  private readonly sent: { text: string; ofUser: string[] }[] = [];
  /** Done when the messages before are in, or are not going. */
  private giving: Promise<unknown> = Promise.resolve();
  /** Codex did not take one during this turn. What comes after it waits with it, or it would arrive first. */
  private isBehind = false;
  /** By call: tools that may be at work now, and whether each can be ended at any moment. */
  private readonly atWork = new Map<string, boolean>();
  /** We ended its turn, to give it a message at once. */
  private isCut = false;
  /** What to go on with after a new start, when the user added a repository. */
  private added: string | null = null;
  /** What of the user goes with it. */
  private addedOfUser: string[] = [];
  /** Whether the thread was opened so that Codex's own check can judge the tools of Puffin that ask by themselves. */
  private reviewsTools = false;
  private alone: Alone | undefined;
  /** The turn is over, and Codex only stays for a command that goes on. */
  private isLeft = false;
  /** Those of Puffin's tools that the reviewing model judges in Auto. */
  private judged: string[] = [];

  constructor(
    private readonly program: AgentProgram,
    private readonly turn: TurnInput,
    private readonly events: TurnEvents,
    private readonly places: TurnPlaces,
    private readonly dataFolder: string,
    modeId: string,
    hasToken: boolean,
    nameOf: (model: string) => string,
  ) {
    const [{ folder }, ...others] = turn.repositories;
    this.folder = folder;
    this.sandbox = turn.repositories.some((one) => one.sandbox);
    this.reader = new CodexReader(folder, others.map((one) => one.folder), events, turn.modelId, nameOf);
    const given = { repositories: [...turn.repositories], sandbox: this.sandbox, places, hookScripts: this.scripts, hasToken: hasToken && this.sandbox, isAlone: turn.isAlone, unattended: turn.unattended, files: turn.files };
    this.guard = new CodexGuard({ ...given, isSafeguardOn: turn.isSafeguardOn }, dataFolder, modeId, events, (id) => this.reader.helperName(id));
  }

  private get hasCopy() {
    return this.folder !== this.turn.repositories[0].origin;
  }

  get modeId() {
    return this.guard.modeId;
  }

  /** With `alone` when nobody is there: what it sees then. Returns what to go on with, when the user added a repository. */
  async work(ofUser: string[], alone?: Alone): Promise<Next | null> {
    this.alone = alone;
    const { signal, repositories } = this.turn;
    const { folder, sandbox } = this;
    const { isAlone } = this.turn;
    const tools = [
      ...(isAlone || isMember(this.turn) ? [] : [askTool(this.events)]),
      ...(this.turn.tools ?? []),
      ...(sandbox && !isAlone && !isMember(this.turn) ? gitTools(this.events, (path) => Promise.resolve(this.guard.addWorktree(path)), [...repositories]) : []),
      ...(!this.hasCopy
        ? []
        : copyTools(this.events, this.turn, ({ name, folder: copy, access }) => {
            this.added = `The user added the repository ${name}, and Puffin started you again with it. The user did not stop you. Your copy of it is ${copy}${access === 'read' ? ', only to read' : ''}. Go on with what you were doing.`;
            return `The user agreed. Your copy is ${copy}.`;
          })),
    ];
    // These ask the user by themselves, and in Auto the reviewing model judges them as well.
    this.judged = tools.map(({ name }) => name).filter((name) => asksItself(`mcp__puffin__${name}`));
    this.server = await startTurnServer(tools, (input) => this.onHook(input as unknown as HookCall));
    const own = sandbox || this.guard.modeId === 'auto' ? withoutFollowing(this.program.env) : this.program.env;
    const child = spawnRecorded(this.program.path, ['app-server', ...flagsFor(HOOKS)], { cwd: folder, env: { ...own, PUFFIN_HOOK: this.server.hookUrl, ...HOOK_KEY } }, (pid) => this.events.process(pid));
    this.peer = new LinePeer(child, (method, params) => this.onNote(method, params), (method, params) => this.onRequest(method, params));
    let killTimer: NodeJS.Timeout | undefined;
    const kill = () => killAfterLook(child, () => this.events.findStarted());
    const closeSoon = (time = STOP_TIME) => (killTimer ??= setTimeout(() => void kill(), time));
    const interrupt = async () => {
      await this.events.findStarted();
      if (this.turnId) await this.peer.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
    };
    const stop = () => {
      if (this.turnId) interrupt().catch(() => {});
      closeSoon(this.turnId ? STOP_TIME : 0);
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    try {
      await greet(this.peer);
      const { config } = await this.peer.call<{ config: UserConfig }>('config/read', { includeLayers: false });
      await this.open(Object.keys(config.mcp_servers ?? {}));
      const rules = [isAlone ? ALONE_RULES : RULES, ...(isAlone || isMember(this.turn) ? [] : [ASK_RULE]), ...(this.hasCopy && !isMember(this.turn) && !this.turn.isLook ? [MESSAGE_RULE] : []), ...(sandbox && !isAlone ? [isMember(this.turn) ? MEMBER_RULES : SANDBOX_RULES] : [])].join(' ');
      await this.talk(ofUser, instructionsFor(this.turn, rules, { names: config.project_doc_fallback_filenames ?? [], most: config.project_doc_max_bytes ?? undefined }));
      await this.events.findStarted();
      if (!signal.aborted && (await this.events.staysFor())) {
        this.isLeft = true; // A command that is still going on is a child of it.
        return this.added === null ? null : this.goOn();
      }
      // Then it writes the last of its memory, and exits.
      this.peer.end();
      closeSoon();
      await this.peer.closed;
      return this.added === null ? null : this.goOn();
    } catch (error) {
      if (error instanceof ProblemError) throw error;
      if (error instanceof RpcError) throw new ProblemError('agent-failed', `Codex stopped: ${error.message}`, 'Choose Continue to try again.');
      if (signal.aborted || error instanceof PeerEnded) throw new ProblemError('agent-failed', 'Codex stopped in the middle of its work.', 'Choose Continue to go on.');
      throw error;
    } finally {
      clearTimeout(killTimer);
      signal.removeEventListener('abort', stop);
      if (!this.isLeft) await kill();
      this.server.close();
    }
  }

  /** The user chose another mode during the turn. */
  async changeMode(id: string) {
    const { wall } = this.guard;
    if (id === 'auto' && wall === null) throw new ProblemError('agent-failed', 'Codex can only go to Auto between two turns.', 'Wait until it is done, or stop it, and choose Auto then.');
    if (wall === 'auto') {
      await this.setReviewer(id === 'auto' ? 'auto_review' : 'user').catch(() => {
        throw new ProblemError('agent-failed', 'Codex did not go to the other mode.', 'Stop the turn and try again.');
      });
    }
    this.guard.modeId = id;
  }

  private async setReviewer(approvalsReviewer: 'user' | 'auto_review') {
    if (this.turnId) await this.peer.call('turn/settings/update', { threadId: this.threadId, turnId: this.turnId, approvalsReviewer });
  }

  /** Starts the thread or goes on with it, and makes sure that our hook is in it. */
  private async open(servers: string[]) {
    const { folder, sandbox } = this;
    const { repositories, isAlone } = this.turn;
    // Asked by the flags, so that the user's MCP servers do not start for it.
    const flags = await this.hooks({ cwds: [folder] });
    const state = Object.fromEntries(flags.flatMap((hook): [string, object][] => (isOurs(hook) ? [[hook.key, { trusted_hash: hook.currentHash }]] : isAlone ? [[hook.key, { enabled: false }]] : [])));
    const { approvalPolicy, approvalsReviewer } = this.policy();
    // Also with a sandbox, where Auto can be chosen during the turn. Outside Auto a question about such a tool gets its yes by itself.
    this.reviewsTools = !isAlone && (this.guard.isOwnCheck || sandbox);
    const params = {
      cwd: folder,
      model: this.turn.modelId,
      approvalPolicy,
      approvalsReviewer,
      ...(this.guard.wall ? { permissions: PROFILE } : { sandbox: 'danger-full-access' }),
      config: {
        // Then the project's own settings, rules, hooks and servers for Codex do not count, and Codex
        // does not write in the user's settings that they trust this folder.
        projects: Object.fromEntries(repositories.flatMap((one) => [one.folder, one.origin, ...(one.repository ? [one.repository] : [])]).map((one) => [one, { trust_level: 'untrusted' }])),
        // Without a terminal, a command that runs cannot get more input, which no hook would see.
        features: { hooks: true, unified_exec_tty: false, ...(isAlone && Object.fromEntries(LEFT_OUT.map((name) => [name, false]))) },
        ...(isAlone && { web_search: 'disabled', skills: { include_instructions: false } }),
        hooks: { ...HOOKS, state },
        shell_environment_policy: { set: { PUFFIN_HOOK: '', ...this.alone?.room.env } },
        permissions: { [PROFILE]: { filesystem: this.files() } },
        mcp_servers: {
          ...(isAlone && Object.fromEntries(servers.map((name) => [name, { enabled: false }]))),
          puffin: {
            url: this.server.url,
            http_headers: { Authorization: this.server.authorization },
            tool_timeout_sec: LONG_WAIT,
            default_tools_approval_mode: 'approve',
            ...(this.reviewsTools && { tools: Object.fromEntries(this.judged.map((name) => [name, { approval_mode: 'auto' }])) }),
          },
        },
      },
    };
    // The thread, and the last turn in it that still counts.
    const [threadId, lastTurnId] = this.turn.session?.split('@') ?? [];
    const before = { ...params, threadId, excludeTurns: true };
    const started = await (
      !threadId ? this.peer.call<Started>('thread/start', params)
      : this.turn.isRewound ? this.peer.call<Started>('thread/fork', { ...before, lastTurnId })
      // Another Codex still writes in it when a command of an earlier turn goes on there, so this goes on beside that.
      : this.peer.call<Started>('thread/resume', before).catch((error: unknown) => {
          if (!(error instanceof RpcError) || !/active writer/i.test(error.message)) throw error;
          return this.peer.call<Started>('thread/fork', { ...before, lastTurnId });
        })
    ).catch((error: unknown) => {
      if (!threadId || !(error instanceof RpcError) || !/no rollout found|not found/i.test(error.message)) throw error;
      this.events.session(null);
      throw new ProblemError('agent-failed', 'Codex no longer has the memory of this chat.', 'Choose Continue to go on without it.');
    });
    this.threadId = started.thread.id;
    this.reader.threadId = started.thread.id;
    const hooks = await this.hooks({ threadId: this.threadId });
    const isReady = (event: string) => hooks.some((hook) => isOurs(hook) && hook.eventName === event && hook.enabled && hook.trustStatus === 'trusted');
    if (!isReady('preToolUse') || !isReady('postToolUse')) {
      throw new ProblemError('agent-unavailable', 'Codex does not run the check of Puffin before its tools, so it did not start.', 'Look in your Codex settings, or those of your organisation, for a rule about hooks.');
    }
    if (isAlone && hooks.some((hook) => !isOurs(hook) && hook.enabled && hook.trustStatus !== 'untrusted')) {
      throw new ProblemError('agent-unavailable', 'Codex runs a hook of its own that Puffin cannot turn off, so it does not work by itself here.', 'Look in your Codex settings, or those of your organisation, or choose another agent.');
    }
    if (sandbox && started.activePermissionProfile?.id !== PROFILE) throw new ProblemError('agent-unavailable', 'Codex could not use the sandbox, so it did not start.', 'Turn the sandbox off for this project, or see what `codex sandbox` says in a terminal.');
    const own = hooks.filter((hook) => !isOurs(hook) && hook.enabled && hook.trustStatus !== 'untrusted').map(({ command }) => ({ type: 'command', command }));
    this.scripts.push(...repositories.flatMap((one) => hookScripts({ all: [{ hooks: own }] }, one.folder, one.repository, this.program.env)));
  }

  private hooks = async (where: object) => (await this.peer.call<{ data: { hooks: HookInfo[] }[] }>('hooks/list', where)).data.flatMap(({ hooks }) => hooks);

  /** How Codex asks in the mode of this moment. The guard has to know what holds commands in. */
  private policy() {
    const { sandbox } = this;
    const wall: Wall = sandbox ? 'sandbox' : this.guard.modeId === 'auto' ? 'auto' : null;
    this.guard.wall = wall;
    return {
      // “untrusted” asks before every command that no rule of the user allows. Within a sandbox only leaving it asks.
      approvalPolicy: wall ? 'on-request' : 'untrusted',
      approvalsReviewer: this.guard.modeId === 'auto' && !sandbox ? 'auto_review' : 'user',
    };
  }

  /** What commands may do with files inside the sandbox. Without our own list, Codex keeps git closed, so that nothing can be committed. */
  private files(): Record<string, 'read' | 'write' | 'deny'> {
    const { gitFolders, closed } = this.places;
    // In its own Auto, Codex keeps closed what it also keeps closed in a terminal: git’s settings and its own folders.
    const isOwnAuto = this.guard.isOwnCheck && !this.sandbox;
    // Codex closes the folder that belongs to a worktree by itself, unless it is named.
    const ofWorktrees = gitFolders.map((one) => join(one, 'worktrees')).filter((one) => existsSync(one)).flatMap((one) => readdirSync(one).map((name) => join(one, name)));
    const system = disk.systemPlaces();
    const folders = this.turn.repositories.map(({ folder }) => folder);
    const writable = this.turn.repositories.flatMap(({ folder, access }) => (access === 'change' ? [folder] : []));
    const all = (paths: string[], access: 'read' | 'write' | 'deny') => paths.map((path) => [path, access] as const);
    return Object.fromEntries([
      // Alone, what nobody names is closed, but ":minimal" has more than we want. A "deny" also hides that a folder is there, so not for those around the copy: git stops then.
      ...(this.alone ? [...all([':minimal', ...system, ...this.alone.sight.open, ...this.places.gitToRead], 'read'), ...all(this.alone.sight.closed.filter((one) => ![...folders, this.alone!.room.folder, ...this.alone!.sight.open].some((path) => isInside(one, path))), 'deny')] : all([':root'], 'read')),
      ...all([...(this.alone ? [this.alone.room.folder] : [':tmpdir', ':slash_tmp']), ...writable, ...gitFolders, ...ofWorktrees], 'write'),
      ...all([...closed.filter((one) => !isOwnAuto || !OF_OTHERS.includes(basename(one))), ...(isOwnAuto ? [] : this.scripts), ...folders.flatMap((folder) => ['.codex', '.agents', ...(isOwnAuto ? [] : OF_OTHERS)].map((name) => join(folder, name)))], 'read'),
      // Of what is in another, the inner one counts.
      ...(this.turn.files ? [...all([this.turn.files.all], 'deny'), ...all([this.turn.files.folder], 'read')] : []),
      ...all([...(this.guard.seesOwnData ? [] : new Set([this.dataFolder, realPath(this.dataFolder), ...otherKeptPlaces(this.turn.repositories.map(({ origin }) => origin))])), ...(this.sandbox ? [...HIDDEN_PLACES, join(codexHome(this.program.env), 'auth.json')] : [])], 'deny'),
    ]);
  }

  private goOn(): Next {
    const ofUser = [...this.addedOfUser, ...this.unheard()];
    return { prompt: [this.added, ...ofUser].join('\n\n'), ofUser };
  }

  private async talk(ofUser: string[], instructions: string) {
    const { signal } = this.turn;
    let text = this.turn.prompt ?? CONTINUE; // With what other agents said in marks: see `apart`.
    for (;;) {
      const end = await this.say(text, ofUser, instructions);
      if (this.added !== null && !signal.aborted) return;
      const isCut = this.isCut;
      this.isCut = false;
      this.atWork.clear();
      this.reader.result(end, signal.aborted, isAtLimit(end) ? freeAt(await subscriptionOf(this.peer)) : null, isCut);
      const plan = this.reader.takePlan();
      const next: string[] = [];
      ofUser = [];
      if (plan !== null && !signal.aborted) {
        const answer = await this.events.plan({ text: plan });
        if (answer.text) ofUser.push(answer.text);
        if (answer.modeId === null) next.push(answer.text ?? 'I do not agree with the plan yet. Change it.');
        else {
          this.guard.modeId = answer.modeId;
          this.events.mode(answer.modeId);
          const agreed = 'I agree with the plan. Carry it out.';
          // Auto needs other settings than this thread was opened with: without them nobody would judge Puffin's tools.
          if (this.guard.isOwnCheck && !this.reviewsTools) {
            this.added = agreed;
            this.addedOfUser = ofUser;
            return;
          }
          next.push([agreed, answer.text].filter(Boolean).join('\n\n'));
        }
      }
      const messages = signal.aborted ? [] : [...this.unheard(), ...this.events.takeMessages()];
      next.push(...(isCut ? unstopped(messages) : messages));
      ofUser.push(...messages);
      if (!next.length) return;
      text = next.join('\n\n');
    }
  }

  /** One turn of Codex. Resolves when it ended. */
  private async say(given: string, ofUser: string[], instructions: string): Promise<CodexEnd> {
    const { own, others } = apart(given);
    const { modelId, effortId } = this.turn;
    const { approvalPolicy, approvalsReviewer } = this.policy();
    const settings = { model: modelId, reasoning_effort: effortId, developer_instructions: null };
    const end = new Promise<CodexEnd>((resolve) => (this.ended = resolve));
    const first = { text: own || READ_TEAM, ofUser };
    this.sent.push(first);
    const { turn } = await this.peer.call<{ turn: { id: string } }>('turn/start', {
      threadId: this.threadId,
      input: await this.partsOf(own || READ_TEAM, given),
      ...(effortId && { effort: effortId }),
      approvalPolicy,
      approvalsReviewer,
      ...(this.guard.wall ? { permissions: PROFILE } : { sandboxPolicy: { type: 'dangerFullAccess' } }),
      collaborationMode: { mode: this.guard.modeId === 'plan' ? 'plan' : 'default', settings },
      additionalContext: { puffin: { value: this.guard.modeId === 'plan' ? `${instructions} ${PLAN_RULE}` : instructions, kind: 'application' }, ...others },
    });
    this.turnId = turn.id;
    this.events.session(`${this.threadId}@${turn.id}`);
    // Only now that it has the prompt: a message must not get ahead of that.
    this.events.onNow({ stopsHelper: false, send: (stops) => void this.hurry(stops).catch((error: unknown) => logFault('giving Codex a message at once', error)) });
    if (this.turn.signal.aborted) await this.peer.call('turn/interrupt', { threadId: this.threadId, turnId: turn.id }).catch(() => {});
    try {
      return await Promise.race([end, this.peer.closed.then(() => Promise.reject(new PeerEnded()))]);
    } finally {
      this.turnId = null;
      if (this.sent.includes(first)) this.sent.splice(this.sent.indexOf(first), 1); // All of this turn was about it.
    }
  }

  private onNote(method: string, note: Note) {
    if (this.isLeft) return;
    if (method === 'turn/completed' && note.threadId === this.threadId) return this.ended(note.turn!);
    this.reader.note(method, note);
    if (method === 'item/completed' && note.item?.type === 'userMessage' && note.threadId === this.threadId) this.heard(note.item);
    // It only says what is different, so all of it is asked.
    if (method === 'account/rateLimits/updated') void subscriptionOf(this.peer).then((now) => now && !this.turn.signal.aborted && this.events.subscription(now));
    // The answer of our tool is in its memory now.
    if (this.added !== null && this.turnId && method === 'item/completed' && note.item?.type === 'mcpToolCall') this.peer.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
    if (method === 'item/completed') this.atWork.delete(note.item!.id);
  }

  private async onHook(call: HookCall): Promise<object> {
    const hookEventName = call.hook_event_name;
    if (hookEventName === 'PreToolUse') {
      this.reader.before(call);
      const decision = this.added !== null ? { do: 'refuse' as const, reason: RESTARTS } : call.agent_id && call.tool_name === ADD_TOOL ? { do: 'refuse' as const, reason: ONLY_MAIN } : await this.guard.before(call);
      const command = call.tool_name === 'Bash' ? commandIn(call.tool_input.command) : null;
      if (decision.do !== 'refuse') this.atWork.set(call.tool_use_id, command !== null && canEndEarly(withoutPrefix(command), this.folder));
      if (decision.do === 'pass') return {};
      if (decision.do === 'run') return { hookSpecificOutput: { hookEventName, permissionDecision: 'allow', updatedInput: { command: decision.command } } };
      this.reader.refused(call.tool_use_id, decision.reason);
      return { hookSpecificOutput: { hookEventName, permissionDecision: 'deny', permissionDecisionReason: decision.reason } };
    }
    this.reader.after(call);
    this.atWork.delete(call.tool_use_id);
    // Between two steps is the moment that the agent can take a message. Not inside a helper agent: the agent itself reads it only
    // after the helper is done, and until then the user can still take it back.
    if (this.added === null && !call.agent_id) await this.giveMessages();
    const command = this.guard.wall && call.tool_name === 'Bash' ? commandIn(call.tool_input.command) : null;
    const notes = command !== null ? (await Promise.all([...this.places.branches].map(([repository, branches]) => settleBranches(repository, branches, command).catch(() => [])))).flat() : [];
    // It says so before the agent tells the user that something runs.
    if (call.tool_name === 'Bash' && !this.turn.isAlone && !isMember(this.turn) && IN_BACK.test(commandIn(call.tool_input.command) ?? '')) notes.push(ENDS_WITH_COMMAND);
    return notes.length ? { hookSpecificOutput: { hookEventName, additionalContext: notes.join(' ') } } : {};
  }

  /** Codex tells each message when it is in its memory. */
  private heard({ content }: Item) {
    const index = this.sent.findIndex(({ text }) => content?.[0]?.text === text);
    if (index >= 0) for (const text of this.sent.splice(index, 1)[0]!.ofUser) this.events.got(text);
  }

  /** What it did not show to have when its turn ended. It goes with the next one. */
  private unheard(): string[] {
    this.isBehind = false;
    return [...this.sent.splice(0).flatMap(({ ofUser }) => ofUser), ...this.left.splice(0)];
  }

  /**
   * Codex takes a message at any moment of its turn: it drops what its model is saying or thinking then, and a command goes on to
   * its end first. So for a command that only reads or waits its turn is ended and it starts the next one, which leaves what runs alone.
   */
  async hurry(stops: 'command' | 'helper' | null) {
    if (this.turn.signal.aborted || !this.turnId || this.added !== null) return;
    if (stops !== 'command' || !this.atWork.size || ![...this.atWork.values()].every(Boolean)) return this.giveMessages();
    const messages = this.events.takeMessages();
    if (!messages.length) return;
    this.left.push(...messages);
    this.isCut = true;
    await this.peer.call('turn/interrupt', { threadId: this.threadId, turnId: this.turnId });
  }

  private async giveMessages() {
    const all = this.turnId ? this.events.takeMessages() : [];
    // During a turn Codex takes only words of the user. What other agents say goes with the next one.
    const messages = all.filter((one) => !apart(one).count);
    this.left.push(...all.filter((one) => !messages.includes(one)));
    if (!messages.length) return;
    if (this.isBehind) return void this.left.push(...messages);
    const said = { text: messages[0]!, ofUser: messages };
    this.sent.push(said);
    const parts = Promise.all(messages.map((one) => this.partsOf(one)));
    // One after the other: a picture takes a moment, and what was written after it must not arrive before it.
    const given = this.giving.then(async () => {
      const input = (await parts).flat();
      // Stopped, and then the engine still has them, or the turn of Codex ended and they went with the next one.
      if (this.turn.signal.aborted || !this.sent.includes(said)) return;
      const later = () => {
        if (!this.sent.includes(said)) return;
        // With those after it, of which none went yet.
        this.left.push(...this.sent.splice(this.sent.indexOf(said)).flatMap(({ ofUser }) => ofUser));
        this.isBehind = true;
      };
      await this.peer.call('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input }).catch(later);
    });
    this.giving = Promise.allSettled([given, parts]);
    await given;
  }

  private readonly partsOf = async (text: string, all = text) => {
    const files = (await this.turn.files?.namedIn(all)) ?? [];
    return [asInput(text), ...files.flatMap((file) => (file.kind === 'text' ? [asInput(`${file.label}\n${file.text}`)] : [asInput(file.label), { type: 'localImage', path: file.path }]))];
  };

  private async onRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = String(params.itemId);
    const decide = async (question: Promise<boolean>) => ({ decision: await question.then((allowed) => (allowed ? 'accept' : 'decline'), () => 'cancel') });
    switch (method) {
      case 'item/commandExecution/requestApproval':
        return decide(this.guard.onCommand(id, String(params.command), typeof params.reason === 'string' ? params.reason : null));
      case 'item/fileChange/requestApproval':
        return decide(this.guard.onPatch(id, this.reader.detailOf(id)));
      case 'mcpServer/elicitation/request': {
        const about = params._meta as { codex_approval_kind?: string; tool_name?: string; tool_params?: ToolInput } | null;
        if (about?.codex_approval_kind !== 'mcp_tool_call' || !about.tool_name) return { action: 'decline', content: null, _meta: null };
        // Puffin's own tools ask by themselves. Outside Auto Codex can only still ask when the mode changed during the turn.
        if (params.serverName === 'puffin' && !this.guard.isOwnCheck) return { action: 'accept', content: {}, _meta: null };
        const { decision } = await decide(this.guard.onTool(String(params.serverName), about.tool_name, about.tool_params ?? {}));
        return { action: decision, content: decision === 'accept' ? {} : null, _meta: null };
      }
      case 'item/tool/requestUserInput':
        return { answers: await this.answers(params.questions as AskedQuestion[]) };
      default:
        return undefined;
    }
  }

  private async answers(questions: AskedQuestion[]) {
    const given: Record<string, { answers: string[] }> = {};
    try {
      for (const { id, question, options, isSecret } of questions) {
        // Puffin would keep the answer.
        const { choices, text } = isSecret ? { choices: ['Puffin does not take secrets. Ask the user to set it up in a terminal.'], text: null } : await this.events.ask({ question, options: options ?? [], multiple: false });
        given[id] = { answers: [...choices, ...(text ? [text] : [])] };
      }
    } catch {
      // The user stopped the turn.
    }
    return given;
  }
}

/** Our name for the files that commands may write. */
const PROFILE = 'puffin';
const isOurs = ({ source, command }: HookInfo) => source === 'sessionFlags' && command === HOOK_COMMAND;
/**
 * What other agents say, apart from what the user says. The model that judges in Auto trusts all words of the
 * user, and does not know our marks. As “untrusted” Codex gives it to the agent as the output of a tool.
 */
function apart(text: string) {
  const others: Record<string, { value: string; kind: 'untrusted'; name: string }> = {};
  let count = 0;
  const own = text.replaceAll(/<teammate-message>\n([\s\S]*?)\n<\/teammate-message>/g, (_, value: string) => {
    others[`team-${++count}`] = { value, kind: 'untrusted', name: 'messages_of_your_team' };
    return '';
  });
  return { own: own.trim(), others, count };
}
const READ_TEAM = 'There are messages of your team. Read them, and go on with your work.';

const asInput = (text: string) => ({ type: 'text', text, text_elements: [] });

interface Started {
  thread: { id: string };
  activePermissionProfile?: { id: string } | null;
}

interface AskedQuestion {
  id: string;
  question: string;
  isSecret: boolean;
  options: { label: string; description: string }[] | null;
}
