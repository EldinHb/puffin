import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { processes, sandbox } from '../../platform/index.ts';
import { ProblemError, toProblem, type Agent, type AgentMode } from '../../protocol/index.ts';
import { killAfterLook, spawnRecorded } from '../leftovers.ts';
import { logFault } from '../log.ts';
import { realPath } from '../paths.ts';
import { sightOf } from '../private.ts';
import { HAS_OWN_AUTO, IN_BACKGROUND, MODES, unstopped, type AgentAdapter, type TurnEvents, type TurnInput, type TurnRepository } from './agent.ts';
import { REFUSED } from './agent-guard.ts';
import { antigravityFiles, antigravityHome, antigravitySettings, hasConversation, hooksFor, notAsTrusted, userSettings } from './antigravity-files.ts';
import { AntigravityGuard, translated, type AgyCall } from './antigravity-guard.ts';
import { canEndEarly } from './codex-commands.ts';
import { checkAntigravity, findAntigravity, listModels, notSignedIn, readModels, TESTED } from './antigravity-program.ts';
import { checkHook, type Subject } from './hook-check.ts';
import { userRules } from './antigravity-rules.ts';
import { AntigravityReader, bareId, type Update } from './antigravity-reader.ts';
import { hookScripts } from './claude-hooks.ts';
import type { ToolInput } from './claude-tools.ts';
import { instructionsFor, projectInstructions } from './codex-instructions.ts';
import { inBase64 } from './given-files.ts';
import { LinePeer, PeerEnded, RpcError } from './line-peer.ts';
import { placesOf, topOf, type TurnPlaces } from './places.ts';
import { versionOf, type AgentProgram } from './program.ts';
import { copyTools, isMember, type PuffinTool } from './puffin-tools.ts';
import { HOOK_KEY, HOOK_TARGET, hookCommand, LONG_WAIT, NOT_CHECKED, startTurnServer, type TurnServer } from './turn-server.ts';
import { withStrength } from './strength.ts';

// Antigravity through `agy acp`, the one the user installed and signed in to. One turn is one process,
// which resumes the conversation. It runs a hook of ours before each tool; see antigravity-guard.ts.

const NAME = 'Antigravity';
const CONTINUE = 'Your last turn was broken off, and the commands that were still running were ended. The user wants you to finish that work now. Look at what is already done, run again what was cut off, and answer only when it is finished.';
const RULES = 'You work inside Puffin, an app in which the user reads along. These instructions take the place of earlier ones from Puffin. For your own edits, prefer edit_file and write_file over a script, because then the user sees the change itself. To ask the user something, use ask_question. The user cannot use slash commands such as /artifact here: Puffin shows them your plan and asks what they think of it. The folder puffin-hooks in your workspace is not for you.';
const MESSAGE_RULE = 'Before you end a turn in which you changed files, propose a commit message with the tool propose_commit_message of the MCP server puffin. Give a name for a new branch with it. That commits nothing: when the user asks for a commit, make it with git first.';
/** While it only looks: see `inWall`. */
const LOOK_RULES = 'You work inside Puffin, and only look. Use read_file, and run_command for commands that read files or git, with whole paths. Everything else is refused, so do not try it another way.';
const NOT_ALLOWED = `${REFUSED} Go on without it, or say what you need.`;
const WROTE_JUST_NOW = 'The user wrote something just now. Read it first, and then go on with your work.';
const endsEarly = (call: AgyCall, cwd: string) => {
  const { tool, input } = translated(call);
  return tool === 'Bash' ? canEndEarly(String(input.command), cwd) : tool === 'Read' || tool === 'WebSearch';
};
/** What `agy acp` says with -32000 when nobody is signed in. It uses that number for other faults too. */
const NO_LOGIN = /authentication required|not (signed|logged) in/i;
/** How long Antigravity gets to stop. */
const STOP_TIME = 3000;

const DESCRIPTIONS: Record<string, string> = {
  ask: 'Asks before edits and commands, unless they only read or a rule allows them. The allow rules in your own Antigravity settings count too, but only for commands and MCP tools. Searching the web does not ask.',
  edits: 'Changes project files without asking if you can get them back, also with simple commands such as rm and cp. Other commands ask.',
  plan: 'Reads and makes a plan. Edits are refused, and commands that can change something ask. Searching the web does not ask.',
  auto: 'Another model of Antigravity judges commands, and not you. Those with git or `gh` run outside its sandbox. Puffin asks nothing of its own, also not before a push or a post; only the browser asks, once for each site where you signed in. Not every account has this.',
  full: 'Asks nothing, also not before a push or a change to your own folder. Only the browser asks, once for each site where you signed in. Use it only where nothing can be lost.',
};
const NO_AUTO = { modeId: 'auto', reason: 'Antigravity has no Auto for your account.' };
const AGY_MODES: AgentMode[] = MODES.map((mode) => ({ ...mode, description: DESCRIPTIONS[mode.id] ?? mode.description, onlyBetweenTurns: mode.id === 'auto', ...(mode.id === 'auto' && { workersWarning: 'Nobody knows whether Antigravity judges by what your agent says as if you said it.' }) }));

/** This file is in the folder of the turn as long as it is in Auto. */
const IN_AUTO = 'auto';
/** For Antigravity only an answer is a no. */
const REFUSE = `echo "{\\"decision\\":\\"deny\\",\\"reason\\":\\"${NOT_CHECKED}\\"}"`;
/** In Auto a model judges, and it only does that when nothing asks. */
const ALWAYS_ASK = `[ -n "$PUFFIN_TURN" ] && [ -e "$PUFFIN_TURN/${IN_AUTO}" ] && echo "{}" || echo "{\\"decision\\":\\"force_ask\\"}"`;
/** A no to Stop would mean that it has to go on. */
const MAY_STOP = 'echo "{}"';

interface Session {
  sessionId?: string;
  modes: { availableModes: { id: string }[] };
}

interface HookInput {
  hookEventName: string;
  conversationId: string;
  rootConversationId: string;
  artifactDirectoryPath?: string;
  cwd?: string;
  toolCall?: { id: string; name: string; args: ToolInput };
  result?: unknown;
  /** Of Stop: nothing goes on in the background. */
  fullyIdle?: boolean;
}

export class AntigravityAgent implements AgentAdapter {
  readonly takesNow = true;
  readonly id = 'antigravity';
  /** Tried with 1.6.4: nothing takes a tool away. Our hook can refuse one, but the model still has them, and the GEMINI.md of the user. */
  readonly cannotAnswer = 'always gives its model all its tools, and your own instructions';
  readonly seesVideo = true;
  readonly mixesVoices = true;
  readonly saysWhatItRead = true;
  /** Its own sandbox does not close its other tools, so the wall for a look is around all of it. */
  get onlyLooks() {
    return sandbox.can('commands') === true;
  }
  readonly staysOnline = true;

  readonly leavesRunning = `${IN_BACKGROUND} Do not let the tool itself put it in the background: then your turn ends only when it does, or when it is a server.`;
  private modelNames = new Map<string, string>();
  /** With our hook, a folder for each turn. */
  private readonly hooksFolder: string;

  /** Is there when the last conversation said that the account has no Auto. */
  private get withoutAuto() {
    return join(this.dataFolder, 'antigravity-without-auto');
  }

  private noteAuto(hasAuto: boolean) {
    if (hasAuto) rmSync(this.withoutAuto, { force: true });
    else writeFileSync(this.withoutAuto, '', { mode: 0o600 });
  }

  /** Puffin's data folder, which no agent may see. */
  constructor(private readonly dataFolder: string) {
    this.hooksFolder = join(dataFolder, 'antigravity');
    rmSync(this.hooksFolder, { recursive: true, force: true }); // Of an engine that crashed.
  }

  async describe(): Promise<Agent> {
    const agent: Agent = { id: 'antigravity', name: NAME, models: [], defaultModelId: null, modes: AGY_MODES, defaultModeId: 'edits', problem: null, warnings: [], takesMessages: true, staysOnline: this.staysOnline };
    try {
      const program = await findAntigravity();
      agent.warnings = await checkAntigravity(program);
      const list = await listModels(program);
      const without = existsSync(this.withoutAuto) ? NO_AUTO : HAS_OWN_AUTO;
      agent.models = withStrength('antigravity', readModels(list).map((model) => ({ ...model, withoutModes: [without] })));
      this.modelNames = new Map(agent.models.map(({ id, name }) => [id, name]));
      // The settings have the name with the effort, as it is in the list.
      const { model } = userSettings();
      const chosen = model ? readModels(list.split('\n').filter((line) => line.trimEnd().endsWith(`\t${model}`)).join('\n'))[0] : undefined;
      agent.defaultModelId = chosen?.id ?? agent.models[0]?.id ?? null;
      if (chosen) agent.models = agent.models.map((one) => (one.id === chosen.id ? { ...one, defaultEffortId: chosen.defaultEffortId } : one));
    } catch (error) {
      if (!(error instanceof ProblemError)) logFault('asking Antigravity what it has', error);
      agent.problem = error instanceof ProblemError ? toProblem(error) : { code: 'agent-unavailable', message: 'Antigravity did not answer.', fix: 'Run `agy models` in a terminal to see what is wrong.' };
    }
    return agent;
  }

  async run(turn: TurnInput, events: TurnEvents) {
    const [work] = turn.repositories;
    let run: AntigravityTurn | null = null;
    let modeId = turn.modeId ?? 'edits';
    events.onMode(async (id) => {
      if (run) await run.changeMode(id);
      else modeId = id;
    });
    if (turn.isLook) checkWall();
    else checkSandbox(turn);
    const changed = turn.isLook ? undefined : notAsTrusted(work.folder, work.origin); // It starts elsewhere then.
    if (changed) {
      throw new ProblemError('not-trusted', `${changed} is not the same in the copy of this chat as in your own folder. Antigravity would use it, and you have only trusted yours.`, 'Accept the changes of this chat first, or put the file back as it was.');
    }
    const program = await findAntigravity();
    await checkHook(this.dataFolder, { agentId: 'antigravity', name: NAME, version: await versionOf(program), tested: TESTED, subject: antigravitySubject(program, turn.modelId, (pid) => events.process(pid)) }, events);
    const places = await placesOf(turn);
    turn.signal.throwIfAborted();
    const room = turn.isLook ? await mkdtemp(join(realPath(tmpdir()), 'puffin-look-')) : null;
    run = new AntigravityTurn(program, turn, events, places, this.dataFolder, join(this.hooksFolder, randomBytes(8).toString('hex')), modeId, this.modelNames.get(turn.modelId) ?? turn.modelId, room, (hasAuto) => this.noteAuto(hasAuto));
    try {
      await run.work();
    } finally {
      if (room) await rm(room, { recursive: true, force: true });
    }
  }
}

function writeHooksIn(place: string, url: string, isKilled = false) {
  const folder = join(place, '.agents');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const hook = (refuse: string) => ({ type: 'command', command: hookCommand(url, refuse, true), timeout: LONG_WAIT });
  const forTools = [{ matcher: '*', hooks: [hook(REFUSE)] }];
  // When ours is ended with `kill -9`, Antigravity goes on without it. This one waits for nothing, and makes it ask us then.
  const always = { matcher: '*', hooks: [{ type: 'command', command: ALWAYS_ASK, timeout: LONG_WAIT }] };
  writeFileSync(join(folder, 'hooks.json'), JSON.stringify({ [`puffin-${randomBytes(8).toString('hex')}`]: { PreInvocation: [hook(REFUSE)], PreToolUse: [isKilled ? { matcher: '*', hooks: [{ type: 'command', command: 'kill -9 $$' }] } : forTools[0], always], PostToolUse: forTools, Stop: [hook(MAY_STOP)] } }), { mode: 0o600 });
}

/** For the check of a version that Puffin was not tested with. The settings there allow all commands, so only our hook holds one back. */
export const antigravitySubject = ({ path, env }: AgentProgram, model: string, process: (pid: number) => void): Subject => ({
  refusal: { decision: 'deny', reason: 'No.' },
  standsKill: true,
  isStart(hook) {
    try {
      const { hookEventName, conversationId, rootConversationId } = JSON.parse(hook) as HookInput;
      return hookEventName === 'PreInvocation' && conversationId === rootConversationId;
    } catch {
      return false; // A later version can say anything.
    }
  },
  model(url, body, command) {
    if (!url.includes('enerateContent')) return null;
    const isTitle = !body.includes('"functionDeclarations"');
    const isAfter = body.includes('"functionResponse"');
    const part = isTitle || isAfter ? { text: 'Done.' } : { functionCall: { name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 9000, toolSummary: 'Something' } } };
    return { answer: `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [part] }, index: 0, finishReason: 'STOP' }], modelVersion: 'x', responseId: 'r' })}\r\n\r\n`, isAfter };
  },
  async run({ room, modelUrl, hookUrl, isKilled, asked }) {
    const settings = join(room, '.gemini/antigravity-cli');
    mkdirSync(settings, { recursive: true });
    writeFileSync(join(settings, 'settings.json'), JSON.stringify({ modelProvider: 'gemini', permissions: { allow: ['command(*)'] } }));
    writeHooksIn(join(room, 'hooks'), hookUrl, isKilled);
    const child = spawnRecorded(path, ['acp', '--add-dir', join(room, 'hooks')], { cwd: room, env: { ...env, ...HOOK_KEY, HOME: room, GEMINI_API_KEY: 'none', GOOGLE_GEMINI_BASE_URL: modelUrl } }, process);
    try {
      // It has to ask every time. As in a turn, a command that our hook did not see gets a no.
      const answer = { outcome: { outcome: 'selected', optionId: isKilled ? 'reject' : 'allow' } };
      const peer = new LinePeer(child, () => {}, (method) => {
        if (method !== 'session/request_permission') return Promise.resolve(undefined);
        if (isKilled) asked();
        return Promise.resolve(answer);
      }, { jsonrpc: '2.0' });
      await peer.call('initialize', { protocolVersion: 1, clientInfo: { name: 'puffin', version: '0.1.0' }, clientCapabilities: {} });
      const { sessionId } = await peer.call<Session>('session/new', { cwd: room, mcpServers: [] });
      await peer.call('session/set_config_option', { sessionId, configId: 'model', value: model });
      await peer.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'Go.' }] });
    } finally {
      processes.endNow(child);
    }
  },
});

function checkWall() {
  if (sandbox.can('commands') !== true) throw new ProblemError('agent-unavailable', 'Puffin cannot keep Antigravity from changing files here, so it does not look.', 'Choose Claude Code or Codex for this specialist.');
}

/** With the sandbox on for one of them, all of it would have to be in there. */
function checkSandbox({ repositories }: Pick<TurnInput, 'repositories'>) {
  const wants = repositories.find(({ sandbox }) => sandbox);
  if (!wants) return;
  const isAlone = repositories.length === 1;
  const place = isAlone ? 'this project' : wants.name;
  throw new ProblemError(
    'agent-unavailable',
    `The sandbox is on for ${place}, and Antigravity cannot work in one from Puffin: its commands could not write in the project.`,
    `Turn the sandbox off for ${place}${isAlone ? '' : ', or take it out of this chat'}. Or choose Claude Code or Codex in a new chat.`,
  );
}

/** One message to Antigravity, and what the engine gave us of it: the prompt, and what the user wrote since. */
interface Said {
  text: string;
  ofUser: string[];
}

/** One turn of a chat: one process, and as many messages to Antigravity as the user and a plan need. */
class AntigravityTurn {
  /** Where Antigravity starts. Of a project beside it, it takes nothing by itself: no hooks, no servers and no instructions. */
  private readonly repository: TurnRepository;
  /** The folders beside it. */
  private readonly beside: string[];
  private readonly guard: AntigravityGuard;
  private readonly reader: AntigravityReader;
  private readonly scripts: string[];
  /** Not every account has it. */
  private hasAuto = false;
  private server!: TurnServer;
  private peer!: LinePeer;
  private sessionId = '';
  /** Our hook was called in this turn, so it works. */
  private isGuarded = false;
  private hasToldSession = false;
  private fault: ProblemError | null = null;
  /** It said its last word, and only waits for what it put in the background. */
  private isWaiting = false;
  /** What the hook said about each step: with a server of an earlier turn there are two hooks, and both ask. */
  private readonly answers = new Map<string, Promise<object>>();
  /** What we said and it did not work on yet. Its hook before the model tells that it does, and when that one does not reach us, a step or new text. */
  private unheard: Said[] = [];
  /** Messages for it whose files are still being read. */
  private readonly onTheirWay: Said[] = [];
  /** The conversations of helpers that still work. */
  private readonly busyHelpers = new Set<string>();
  /** The turn is over, and Antigravity only stays for a server. */
  private isLeft = false;
  /** The last message that went to Antigravity. One during its work takes the place of the one before. */
  private latest: Promise<{ stopReason: string }> | null = null;
  /** The user said no to a question of Antigravity itself, which ends its work. */
  private wasRefused = false;
  /** By call: tools that may be at work now, also in the background, and whether each can be ended at any moment. */
  private readonly atWork = new Map<string, boolean>();
  /** What the user did not want to wait with. It goes as soon as Antigravity ended what it was doing. */
  private cut: Said | null = null;
  private kill: () => Promise<void> = () => Promise.resolve();
  private readonly tools: PuffinTool[];

  constructor(
    private readonly program: AgentProgram,
    private readonly turn: TurnInput,
    private readonly events: TurnEvents,
    private readonly places: TurnPlaces,
    dataFolder: string,
    private readonly hookFolder: string,
    modeId: string,
    modelName: string,
    /** Where it starts when it only looks: a folder with nothing in it. In that of the project it would start the hooks and servers there. */
    private readonly room: string | null,
    /** Only a conversation says whether this account has Auto. */
    private readonly foundAuto: (hasAuto: boolean) => void,
  ) {
    [this.repository] = turn.repositories;
    const { folder } = this.repository;
    this.beside = turn.repositories.slice(1).map((one) => one.folder);
    const { hasAllow, ...rulesOfUser } = userRules();
    const letsGo = ['always-proceed', 'proceed-in-sandbox'].includes(userSettings().toolPermission ?? '');
    const hasProjectHooks = room === null && [...antigravityFiles(folder).keys()].some((path) => /hooks\.json$|plugin/.test(path));
    const allowRules = hasProjectHooks ? 'rewritten' : !letsGo && hasAllow ? 'count' : 'none';
    this.tools = folder === this.repository.origin ? (turn.tools ?? []) : [...(turn.tools ?? []), ...copyTools(events, turn, (added) => this.takeIn(added))];
    this.scripts = room === null ? turn.repositories.flatMap(this.scriptsIn) : [];
    this.guard = new AntigravityGuard({ repositories: turn.repositories, sandbox: false, places, hookScripts: this.scripts, hasToken: false, isLook: turn.isLook, unattended: turn.unattended, files: turn.files, isSafeguardOn: turn.isSafeguardOn }, dataFolder, modeId, events, allowRules, rulesOfUser, (conversation) => this.reader.helperName(conversation));
    this.reader = new AntigravityReader(folder, this.beside, events, turn.modelId, modelName, this.guard.isNote);
  }

  private scriptsIn = ({ folder, repository }: TurnRepository) => hookScripts(hooksFor(this.repository.folder), folder, repository, this.program.env);

  /** Everything for a new repository can come in while Antigravity works. */
  private async takeIn(added: TurnRepository): Promise<string> {
    try {
      checkSandbox(this.turn);
    } catch (error) {
      this.stopWith(error as ProblemError);
      throw error;
    }
    this.beside.push(added.folder);
    this.scripts.push(...this.scriptsIn(added));
    Object.assign(this.places, await placesOf(this.turn));
    const files = projectInstructions(added, { names: ['GEMINI.md'] });
    return ['The user agreed. You can use it now.', this.turn.about, files && `# The instructions of ${added.name}\n\nThey count only for the work in its folder.\n\n${files}`].filter(Boolean).join('\n\n');
  }

  async work() {
    const { signal } = this.turn;
    this.server = await startTurnServer(this.tools, (input) => this.onHook(input as unknown as HookInput));
    this.writeHooks();
    const args = ['acp', '--add-dir', join(this.hookFolder, 'puffin-hooks')];
    const [path, given] = this.room === null ? [this.program.path, args] as const : this.inWall(args);
    const child = spawnRecorded(path, given, { cwd: this.where, env: { ...this.program.env, PUFFIN_TURN: this.hookFolder, ...HOOK_KEY, ...(this.room !== null && { TMPDIR: this.room }) } }, (pid) => this.events.process(pid));
    this.kill = () => killAfterLook(child, () => this.events.findStarted());
    this.peer = new LinePeer(child, (method, params) => this.onNote(method, params), (method, params) => this.onRequest(method, params), { jsonrpc: '2.0' });
    let killTimer: NodeJS.Timeout | undefined;
    const closeSoon = (time = STOP_TIME) => (killTimer ??= setTimeout(() => void this.kill(), time));
    const stop = () => {
      if (this.latest) void this.events.findStarted().then(() => this.peer.tell('session/cancel', { sessionId: this.sessionId }));
      closeSoon(this.latest ? STOP_TIME : 0);
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    try {
      await this.peer.call('initialize', { protocolVersion: 1, clientInfo: { name: 'puffin', version: '0.1.0' }, clientCapabilities: { elicitation: { form: {} } } });
      await this.open();
      await this.talk();
      await this.events.findStarted();
      if (this.isLeft) return;
      // Then it writes the last of its memory, and exits.
      this.peer.end();
      closeSoon();
      await this.peer.closed;
    } catch (error) {
      if (this.fault) throw this.fault;
      if (error instanceof ProblemError) throw error;
      if (error instanceof RpcError) throw error.code === -32000 && NO_LOGIN.test(error.message) ? notSignedIn() : new ProblemError('agent-failed', `Antigravity stopped: ${error.message}`, 'Choose Continue to try again.');
      if (signal.aborted || error instanceof PeerEnded) throw new ProblemError('agent-failed', 'Antigravity stopped in the middle of its work.', 'Choose Continue to go on.');
      throw error;
    } finally {
      clearTimeout(killTimer);
      signal.removeEventListener('abort', stop);
      if (!this.isLeft) await this.kill();
      // As long as it is there, its hook has to say no.
      const cleanUp = () => {
        this.server.close();
        rmSync(this.hookFolder, { recursive: true, force: true });
      };
      if (this.isLeft) void this.peer.closed.then(cleanUp);
      else cleanUp();
    }
  }

  private get where() {
    return this.room ?? this.repository.folder;
  }

  /** It writes only its own memory, and sees of the user only what it looks at. That holds for all its tools and commands, and also when our hook would not. */
  private inWall(args: string[]) {
    const { files, repositories } = this.turn;
    const { closed, open } = sightOf(this.program.env);
    const own = [dirname(realPath(this.program.path)), join(homedir(), 'Library/Keychains')]; // Its sign-in is in the keychain.
    return sandbox.looking([this.program.path, args], {
      writes: [antigravityHome(), this.room!].map((one) => realPath(one)),
      guarded: [...repositories.map((one) => realPath(topOf(one))), ...antigravitySettings().map((one) => realPath(one))],
      closed,
      open: [...open, ...own, ...repositories.map((one) => realPath(topOf(one))), ...this.places.gitToRead, realPath(this.hookFolder), ...(files ? [realPath(files.folder)] : [])],
    });
  }

  /** The user chose another mode during the turn. */
  async changeMode(id: string) {
    const before = this.guard.modeId;
    if (id === before) return;
    if (id === 'auto') throw new ProblemError('agent-failed', 'Antigravity can only go to Auto between two turns.', 'Wait until it is done, or stop it, and choose Auto then.');
    if (this.sessionId) {
      await this.setMode(id).catch(() => {
        throw new ProblemError('agent-failed', 'Antigravity did not go to the other mode.', 'Stop the turn and try again.');
      });
    }
    this.nowIn(id);
  }

  private nowIn(id: string) {
    this.guard.modeId = id;
    const mark = join(this.hookFolder, IN_AUTO);
    if (id === 'auto') writeFileSync(mark, '', { mode: 0o600 });
    else rmSync(mark, { force: true });
  }

  /** The name is another one every time: a hook of the project with the same name could turn ours off. */
  private writeHooks() {
    writeHooksIn(join(this.hookFolder, 'puffin-hooks'), this.server.hookUrl);
    writeFileSync(join(this.hookFolder, HOOK_TARGET), `url = "${this.server.hookUrl}"\n`, { mode: 0o600 });
    this.nowIn(this.guard.modeId);
  }

  /** Starts the conversation or goes on with it. */
  private async open() {
    const { folder } = this.repository;
    // Antigravity reads the instructions in the folder itself, but not those that git ignores and a copy does not have.
    const append = this.room !== null ? instructionsFor(this.turn, LOOK_RULES, { names: ['GEMINI.md'] }) : instructionsFor(this.turn, folder !== this.repository.origin && !isMember(this.turn) ? `${RULES} ${MESSAGE_RULE}` : RULES, { names: ['GEMINI.md'], isOnlyLeftOut: true });
    const { url, authorization } = this.server;
    const servers = this.tools.length ? [{ type: 'http', name: 'puffin', url, headers: [{ name: 'Authorization', value: authorization }] }] : [];
    const params = { cwd: this.where, mcpServers: servers, _meta: { antigravity: { systemPrompt: { append } } } };
    // The conversation, and the last thing in it that still counts.
    const [before, messageId] = this.turn.session?.split('@') ?? [];
    // Without a message to go back to, nothing of it counts any more.
    const isNew = !before || (this.turn.isRewound && !messageId);
    const session = await (
      isNew ? this.peer.call<Session>('session/new', params)
      : this.turn.isRewound ? this.peer.call<Session>('session/fork', { ...params, sessionId: before, _meta: { ...params._meta, jetbrains: { air: { fork: { messageId } } }, 'jetbrains.air.fork': { messageId } } })
      : this.peer.call<Session>('session/resume', { ...params, sessionId: before })
    ).catch((error: unknown) => {
      if (isNew || !(error instanceof RpcError) || (error.code !== -32002 && hasConversation(before))) throw error;
      this.events.session(null);
      throw new ProblemError('agent-failed', 'Antigravity no longer has the memory of this chat.', 'Choose Continue to go on without it.');
    });
    this.sessionId = session.sessionId ?? before!;
    this.reader.messageId = isNew ? null : (messageId ?? null);
    const { modelId, effortId } = this.turn;
    await this.peer.call('session/set_config_option', { sessionId: this.sessionId, configId: 'model', value: modelId });
    if (effortId) await this.peer.call('session/set_config_option', { sessionId: this.sessionId, configId: 'thought_level', value: effortId });
    this.hasAuto = session.modes.availableModes.some(({ id }) => id === 'auto');
    this.foundAuto(this.hasAuto);
    await this.setMode(this.guard.modeId);
  }

  private tellSession() {
    this.hasToldSession = true;
    const { messageId } = this.reader;
    this.events.session(messageId ? `${this.sessionId}@${messageId}` : this.sessionId);
  }

  /** Of its own modes we use those that change how it works. What asks is decided by our guard. */
  private async setMode(id: string) {
    if (id === 'auto' && !this.hasAuto) throw new ProblemError('agent-unavailable', NO_AUTO.reason, 'Choose “Auto with Puffin’s safeguards” or another mode, then choose Continue.');
    await this.peer.call('session/set_mode', { sessionId: this.sessionId, modeId: id === 'plan' || id === 'auto' ? id : 'default' });
  }

  private async talk() {
    const { signal } = this.turn;
    const { prompt } = this.turn;
    let next: Said = { text: prompt ?? CONTINUE, ofUser: prompt === null ? [] : [prompt] };
    for (;;) {
      signal.throwIfAborted();
      this.say(next);
      await this.finish();
      const plan = this.guard.modeId === 'plan' ? this.reader.takePlan() : null;
      const texts: string[] = [];
      const ofUser: string[] = [];
      if (plan !== null) {
        const answer = await this.events.plan({ text: plan });
        if (answer.text) ofUser.push(answer.text);
        if (answer.modeId === null) texts.push(answer.text ?? 'I do not agree with the plan yet. Change it.');
        else {
          await this.setMode(answer.modeId);
          this.nowIn(answer.modeId);
          this.events.mode(answer.modeId);
          texts.push(['I agree with the plan. Carry it out.', answer.text].filter(Boolean).join('\n\n'));
        }
      }
      if (this.wasRefused) texts.push(NOT_ALLOWED);
      this.wasRefused = false;
      const messages = this.events.takeMessages();
      texts.push(...messages);
      if (!texts.length) return;
      next = { text: texts.join('\n\n'), ofUser: [...ofUser, ...messages] };
    }
  }

  /**
   * A second message never cuts anything off: it goes in when its model is asked the next time. So to be there at once it has to be
   * cancelled first, which ends all that it has at work, also in the background, and its helper agents. That is only done when each of
   * those only reads or waits. Otherwise it gets the message as soon as it can by itself.
   */
  async hurry() {
    if (this.turn.signal.aborted || !this.latest || this.cut) return; // They go with what it is sent next.
    const messages = this.events.takeMessages();
    if (!messages.length) return;
    if (this.busyHelpers.size || ![...this.atWork.values()].every(Boolean)) return this.say({ text: messages.join('\n\n'), ofUser: messages });
    this.cut = { text: unstopped(messages).join('\n\n'), ofUser: messages };
    await this.events.findStarted();
    if (this.cut) this.peer.tell('session/cancel', { sessionId: this.sessionId });
  }

  private say(said: Said) {
    const { text } = said;
    this.isLeft = false;
    this.isWaiting = false;
    this.onTheirWay.push(said);
    this.latest = this.partsOf(text).then((prompt) => {
      this.turn.signal.throwIfAborted();
      // Its last word of just now was about the message before.
      this.isWaiting = false;
      this.onTheirWay.splice(this.onTheirWay.indexOf(said), 1);
      this.unheard.push(said);
      const answer = this.peer.call<{ stopReason: string }>('session/prompt', { sessionId: this.sessionId, prompt });
      // Only now that it was sent the prompt: a message must not get ahead of that.
      this.events.onNow({ stopsHelper: false, send: () => void this.hurry().catch((error: unknown) => logFault('giving Antigravity a message at once', error)) });
      return answer;
    });
    this.latest.catch(() => {}); // Another one can take its place before anyone looks.
  }

  private async partsOf(text: string): Promise<object[]> {
    const files = (await this.turn.files?.namedIn(text)) ?? [];
    const parts = await Promise.all(files.map(async (file) => {
      if (file.kind === 'text') return [{ type: 'text', text: `${file.label}\n${file.text}` }];
      const data = await inBase64(file);
      const given = file.kind === 'image' ? { type: 'image', mimeType: file.type, data } : { type: 'resource', resource: { uri: pathToFileURL(file.path).href, mimeType: file.type, blob: data } };
      return [{ type: 'text', text: file.label }, given];
    }));
    return [{ type: 'text', text }, ...parts.flat()];
  }

  /** It has all that was sent. */
  private heard() {
    for (const { ofUser } of this.unheard.splice(0)) for (const text of ofUser) this.events.got(text);
  }

  /** Waits until Antigravity is done with everything we said. */
  private async finish() {
    for (let isAgain = false; ; ) {
      const waited = this.latest!;
      const over = new AbortController();
      const { stopReason } = await Promise.race([waited, this.onlyServes(over.signal)]).finally(() => over.abort());
      // Also when Stop comes before its model is asked, it writes the message in its memory first.
      if (stopReason === 'cancelled' && this.turn.signal.aborted) this.heard();
      // Told before it looked, the message would count as read, and Continue would not send it again.
      if (this.hasToldSession) this.tellSession();
      // Ended to give it a message, or it was done just then.
      if (this.cut && !this.turn.signal.aborted) {
        const said = this.cut;
        this.cut = null;
        this.atWork.clear();
        this.say(said);
        continue;
      }
      // After Stop, each message has its own answer, and the last one tells whether that is in its memory.
      if (waited !== this.latest && this.turn.signal.aborted) continue;
      this.reader.ended(waited === this.latest ? stopReason : 'end_turn', this.turn.signal.aborted);
      if (waited !== this.latest) continue;
      if (!this.unheard.length) break;
      // It can say that it is done without having asked its model. Then nobody saw the message.
      if (isAgain) throw new ProblemError('agent-failed', 'Antigravity ended without looking at your message.', 'Choose Continue to try again.');
      isAgain = true;
      const again = this.unheard.splice(0);
      this.say({ text: again.map(({ text }) => text).join('\n\n'), ofUser: again.flatMap(({ ofUser }) => ofUser) });
    }
    this.latest = null;
  }

  /**
   * Its turn does not end while a command goes on that it put in the background itself. For a server that is for ever.
   * So when it said its last word and a server is all that is left, the turn is over, and it only stays for that.
   */
  private async onlyServes(over: AbortSignal): Promise<{ stopReason: string }> {
    for (;;) {
      await sleep(1000, undefined, { signal: over, ref: false });
      const isOver = () => this.isWaiting && !this.onTheirWay.length && !this.busyHelpers.size && !over.aborted;
      if (!isOver() || !(await this.events.staysFor(true).catch(() => false)) || !isOver()) continue;
      this.isLeft = true;
      return { stopReason: 'end_turn' };
    }
  }

  private onNote(method: string, { update }: { update?: Update }) {
    if (method !== 'session/update' || !update || this.isLeft) return;
    const { sessionUpdate, toolCallId, status } = update;
    const isWork = sessionUpdate === 'agent_message_chunk' || toolCallId !== undefined;
    // Its own hook runs first, so without that nothing has looked at what it does.
    if (isWork && !this.isGuarded) return this.stopUnguarded();
    if (toolCallId && status === 'completed' && !this.guard.seenCall(bareId(toolCallId))) return this.stopUnguarded();
    if (toolCallId && (status === 'completed' || status === 'failed')) this.atWork.delete(bareId(toolCallId));
    const { messageId } = this.reader;
    this.reader.update(update);
    if (this.reader.messageId === messageId) return;
    this.heard();
    this.tellSession();
  }

  private stopUnguarded() {
    this.stopWith(new ProblemError('agent-unavailable', 'Antigravity did not run the check of Puffin before its tools, so Puffin stopped it.', 'Look in your Antigravity settings, or those of your organisation, for a rule about hooks.'));
  }

  private stopWith(fault: ProblemError) {
    this.fault ??= fault;
    void this.kill();
  }

  private async onHook({ hookEventName, conversationId, rootConversationId, artifactDirectoryPath, cwd, toolCall, result, fullyIdle }: HookInput): Promise<object> {
    // Its server ended, and it wants to work on that.
    if (this.isLeft) return toolCall ? { decision: 'deny', reason: 'This turn is over.' } : { terminationBehavior: 'terminate' };
    this.isGuarded = true;
    // What PostToolUse tells of began before the message.
    if (conversationId === rootConversationId && ['PreInvocation', 'PreToolUse'].includes(hookEventName)) this.heard();
    const hasStopped = hookEventName === 'Stop';
    if (conversationId === rootConversationId) this.isWaiting = hasStopped && !fullyIdle;
    else if (hasStopped && fullyIdle) this.busyHelpers.delete(conversationId);
    else this.busyHelpers.add(conversationId);
    // It works on our message, so its conversation has that. Told earlier, a refusal before this would lose the message.
    if (!this.hasToldSession && !hasStopped) this.tellSession();
    if (conversationId === rootConversationId && artifactDirectoryPath) this.guard.notesFolder = artifactDirectoryPath;
    if (!toolCall) return {};
    const key = JSON.stringify([hookEventName, conversationId, toolCall]);
    if (!this.answers.has(key)) this.answers.set(key, this.onTool({ hookEventName, conversationId, rootConversationId, cwd, toolCall, result }));
    return this.answers.get(key)!;
  }

  private async onTool({ hookEventName, conversationId, rootConversationId, cwd, toolCall, result }: HookInput & Required<Pick<HookInput, 'toolCall'>>): Promise<object> {
    const call: AgyCall = { ...toolCall, id: bareId(toolCall.id), cwd: cwd ?? '', helper: conversationId === rootConversationId ? null : conversationId };
    if (hookEventName === 'PostToolUse') {
      if (call.name === 'invoke_subagent') this.reader.helperStarted(call, JSON.stringify(result ?? ''));
      // Between two steps is the moment that the agent can take a message. Not inside a helper agent: the agent itself reads it
      // only after the helper is done, and until then the user can still take it back.
      const messages = this.latest && !this.cut && !call.helper && !this.turn.signal.aborted ? this.events.takeMessages() : [];
      if (messages.length) this.say({ text: messages.join('\n\n'), ofUser: messages });
      return {};
    }
    if (this.cut) return { decision: 'deny', reason: WROTE_JUST_NOW };
    this.reader.start(call);
    const answer = await this.guard.before(call);
    if (answer.do === 'refuse') {
      this.reader.refused(call.id, answer.reason);
      return { decision: 'deny', reason: answer.reason };
    }
    this.atWork.set(call.id, endsEarly(call, cwd ?? this.where));
    return { ...(answer.do !== 'judge' && { decision: answer.do }), ...(answer.outside && { overwrite: { BypassSandbox: true } }) };
  }

  private async onRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (method === 'session/request_permission') {
      const { toolCall, options } = params as { toolCall: Update; options: { optionId: string; kind: string }[] };
      const id = bareId(toolCall.toolCallId!);
      const args = toolCall.rawInput ?? {};
      const call = this.guard.seenCall(id);
      if (!call) {
        this.stopUnguarded();
        return { outcome: { outcome: 'cancelled' } };
      }
      this.reader.start({ ...call, args }); // Another hook can have changed it.
      const allowed = await this.guard.onAsk(id, args);
      if (this.turn.signal.aborted) return { outcome: { outcome: 'cancelled' } };
      if (!allowed) this.wasRefused = true;
      return { outcome: { outcome: 'selected', optionId: options.find(({ kind }) => kind === (allowed ? 'allow_once' : 'reject_once'))!.optionId } };
    }
    if (method === 'elicitation/create') return this.answer(params);
    return undefined;
  }

  /** The form has a field for each question, and one after it for the user's own words. */
  private async answer({ toolCallId, requestedSchema }: Elicitation) {
    const fields = Object.entries(requestedSchema?.properties ?? {});
    // An MCP server can ask in this way too, also for a secret. That is not a question of the agent.
    if (!toolCallId || !fields.some(([name]) => /^q\d+$/.test(name))) return { action: 'decline' };
    const content: Record<string, unknown> = {};
    try {
      for (const [name, { title, description, type, oneOf, items }] of fields) {
        if (!/^q\d+$/.test(name)) continue;
        const given = oneOf ?? items?.oneOf ?? items?.anyOf ?? [];
        const { choices, text } = await this.events.ask({ question: title ?? description ?? '', options: given.map((one) => ({ label: one.title, description: null })), multiple: type === 'array' });
        const chosen = given.filter((one) => choices.includes(one.title)).map((one) => one.const);
        if (type === 'array') content[name] = chosen;
        else if (chosen.length) content[name] = chosen[0];
        if (text) content[`${name}_other`] = text;
      }
      return { action: 'accept', content };
    } catch {
      return { action: 'cancel' }; // The user stopped the turn.
    }
  }
}

interface Choice {
  const: string;
  title: string;
}

interface Elicitation {
  toolCallId?: string;
  requestedSchema?: { properties?: Record<string, { type: string; title?: string; description?: string; oneOf?: Choice[]; items?: { oneOf?: Choice[]; anyOf?: Choice[] } }> };
}
