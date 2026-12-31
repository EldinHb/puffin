import type { GivenFiles } from './given-files.ts';
import type { GitRequest } from '../git-tool.ts';
import type { PushRequest } from '../push.ts';
import type { AgentTool } from '../../plugin-api/index.ts';
import type { Access, Agent, AgentMode, AgentModel, ChangedFile, PlanItem, QuestionItem, SafeguardId, Specialist, StepItem, Usage } from '../../protocol/index.ts';
import type { Wish } from '../fit.ts';

/** What the engine asks of an agent. There is one of these per kind of agent. */
/** One question without a chat, for `AgentAdapter.answer`. */
export interface Ask {
  /** Of Puffin. */
  instruction: string;
  /** What is asked. Words of somebody else than the user. */
  text: string;
  modelId: string;
  /** Empty, and only for this question. */
  folder: string;
  /** In characters. What comes after that is left out. */
  most: number;
  signal: AbortSignal;
  process: (pid: number) => void;
}
export interface Answered {
  text: string;
  /** Null when it does not say. */
  usage: Usage | null;
}

export interface AgentAdapter {
  /** As in `describe`. */
  readonly id?: string;
  /**
   * Answers one question with nothing but its model: no tools at all, no files, sites, servers, skills or instructions of the user or a
   * project, and no memory. What holds it to that are the options of the program, and never a prompt. Without this, no plugin can ask it.
   */
  readonly answer?: (ask: Ask) => Promise<Answered>;
  /** Why there is no `answer`, after its name: "still lets its model change files". */
  readonly cannotAnswer?: string;
  /** It can hold to `TurnInput.isAlone`. Without it no chat that Puffin runs by itself gets this agent. */
  worksAlone?: boolean;
  /** It can hold to `TurnInput.isLook`. Without it no specialist looks with this agent. */
  onlyLooks?: boolean;
  /** Also then its connection stays open, because its model is there. Its commands are looked at instead. It says so to the user with `agent.staysOnline`. */
  staysOnline?: boolean;
  /** It can watch a video itself. The others get pictures from it. */
  readonly seesVideo?: boolean;
  /** It has no tool that opens a PDF. It gets the text of one in a file. */
  readonly needsPdfText?: boolean;
  /** Nobody knows whether it takes the words of other agents for those of the user when it judges by itself. */
  mixesVoices?: boolean;
  /** A turn that began in Auto goes on with less asking than the new mode until it ends, also after the user left Auto. */
  keepsAutoToTurnEnd?: boolean;
  /** A message can be given to it at any moment of a turn: it says how with `TurnEvents.onNow`. */
  readonly takesNow?: boolean;
  /** It says with `got` that it read the prompt too. For the others, the first sign of work says so. */
  readonly saysWhatItRead?: boolean;
  /** How it has to start something that goes on after its turn, in words for the agent. Without it, as in IN_BACKGROUND. */
  leavesRunning?: string;
  /**
   * The modes that the user or their organisation turned off, read now. A chat can have one that was chosen
   * before: it is not used any more, also when the agent itself would not notice.
   */
  turnedOff?(): Promise<AgentModel['withoutModes']>;
  /** What is on this computer: the models, or the problem that makes it unusable. */
  describe(process: (pid: number) => void): Promise<Agent>;
  /**
   * Does one turn. Resolves when the agent is finished and throws when it fails; a ProblemError
   * reaches the user as it is. After `signal` aborts it must end soon: it throws when that cut the
   * work off, and resolves when the work was finished anyway.
   */
  run(turn: TurnInput, events: TurnEvents): Promise<void>;
  /** What it can do by name in this folder of the user, such as skills. `text` starts it when the user sends that. Costs nothing. `settings` as in TurnRepository. */
  commands?(folder: string, settings: string[], process: (pid: number) => void): Promise<{ name: string; description: string; text: string }[]>;
}

/** For an agent whose commands leave alone what they put in the background. */
export const IN_BACKGROUND = 'Start it with `<command> > "$TMPDIR/<name>.log" 2>&1 < /dev/null &`, without `nohup`, and read that file to see what it says.';

/** What a yes to a network address means. */
export const ADDRESS_REASON =
  'This address could receive a push, a post or your files. A yes covers every port of it. Allow it once, and every command can use it until this turn ends. Allow it for this project, and every command in this project can use it without a question, until you take it back.';

/** Said when a command goes to the folder of the user, past the copy that the chat has. */
export const THEIRS_REASON = 'This changes your own folder or git repository, not the copy of this chat. Puffin cannot undo it.';
/** Said when a command may run something from a copy with the work of someone else. */
export const OTHERS_REASON = 'The code in this copy is from someone else, and this may run it.';
/** Said with every question about a push or a post. */
export const SENDS_REASON = 'After a yes it goes out under your name.';

/** What the modes of an agent come down to, from careful to free. An adapter takes the ones it has. */
export const MODES: AgentMode[] = [
  { id: 'ask', name: 'Ask', kind: 'ask', description: 'Asks before edits and commands, unless they only read or a rule allows them.' },
  { id: 'edits', name: 'Accept edits', kind: 'edits', description: 'Changes project files without asking if you can get them back. Outside the sandbox, most commands ask.' },
  { id: 'plan', name: 'Plan', kind: 'plan', description: 'Reads and makes a plan. Changes nothing until you agree.' },
  { id: 'auto', name: 'Auto', kind: 'auto', description: 'Judges by itself what is safe, and asks about the rest. Puffin adds no question of its own; only the browser asks, once for each site where you signed in.' },
  { id: 'guarded', name: 'Auto with Puffin’s safeguards', kind: 'guarded', description: 'No model judges here: Puffin’s fixed rules do. What a safeguard is about asks you, the rest runs. You choose the safeguards in Settings.' },
  { id: 'full', name: 'Full access', kind: 'full', description: 'Asks nothing, also not before a push or a change to your own folder. Only the browser asks, once for each site where you signed in. Use it only where nothing can be lost.' },
];

/**
 * The mode with Puffin's safeguards is only for who has no Auto of their own: an adapter says in `withoutModes`
 * of a model why it is not there. Never beside an Auto of the agent, and never where that was turned off.
 */
export const HAS_OWN_AUTO = { modeId: 'guarded', reason: 'This has an Auto of its own.' };
export const AUTO_TURNED_OFF = { modeId: 'guarded', reason: 'Auto is turned off for you, and this would be a way around that.' };

/** One repository of the chat, as the agent gets it. Its settings and rules count only for work in its folder. */
export interface TurnRepository {
  id: string;
  name: string;
  /** Where the agent works: the chat's own copy, or the user's folder. The copies of a chat lie beside each other. */
  folder: string;
  /** The top of the git repository that the folder is in, or null. */
  repository: string | null;
  /**
   * The user's own folder. Another one than `folder` when the agent works in a copy. What the user set
   * for their folder in the agent's own configuration is found under this name, and so are files that
   * git leaves out of a copy, such as personal instructions. The agent does not change anything here.
   */
  origin: string;
  /** With "read" the agent may change nothing in it. The engine leaves out what changed all the same. */
  access: Access;
  /** The copy holds the work of someone else, such as a pull request. Then every command asks that does more than read. */
  isOfOthers?: boolean;
  /** False when what the agent changes in this turn cannot be got back, so that it has to ask more. */
  hasCheckpoint: boolean;
  /** Commands have to run in a sandbox. When that is not possible, the turn must fail. */
  sandbox: boolean;
  /** Its Claude settings, exactly as the user trusted them. A later one wins. */
  settings: string[];
  /** Its files with MCP servers, trusted in the same way. */
  servers: string[];
  /** What the user allowed this agent for good here. */
  allowRules: string[];
  /** What the user allowed it only in this chat, while that is in Auto with Puffin's safeguards (`chat-choice.ts`). Not for the agent itself. Without it nothing can be allowed so: a worker of a team, and a chat that Puffin runs. */
  chatRules?: string[];
}

export interface TurnInput {
  /** Null to go on with the turn that was broken off. */
  prompt: string | null;
  /** The agent starts in the first. An agent that pushes several does it in this order. */
  repositories: [TurnRepository, ...TurnRepository[]];
  /** Where the agent works and what that means, in the engine's words. For the agent's instructions, before `notes`. */
  about: string | null;
  /** How the repositories fit together, in the user's words. For the agent's instructions. */
  notes: string | null;
  /**
   * Other folders that the user opened, inside one of these, with their Claude settings when those
   * are trusted. This agent may not change how they work.
   */
  innerProjects: { folder: string; settings: string[] }[];
  /**
   * Puffin runs this turn by itself, on texts that others wrote, and nobody answers. So the agent gets no more
   * than it needs for the files of its copy: commands without any network, no tools, servers, hooks, skills or
   * allow rules of the user, and no sight of their keys and own files (see `private.ts`). What would ask in any other turn is refused.
   */
  isAlone?: boolean;
  /**
   * With `isAlone`: it looks at the work of another agent, and nobody made a copy for it. So the folders are those in which
   * the other one may be working. Who reviews in a team has this too, in a copy. Nothing in them can change, whatever the mode is. The system itself holds it to
   * that, not only our check. When that is not possible the turn must fail. It does get `files`.
   */
  isLook?: boolean;
  /** Then: what the user opened for it, to read. Ports of this computer in it are not for the agent. */
  opened?: string[];
  /** The user may not be there to answer: a turn alone, one of a worker, and a run of a schedule. What asks waits all the same, but nothing asks that could also go another way. */
  nobodyAnswers?: boolean;
  /** Puffin began the work, so nobody is there who chose its mode for now: Puffin's own data stays closed, also in Auto and Full access. */
  unattended?: boolean;
  /** What the user gave with messages in this chat. The words of a message name each file; `namedIn` has what the agent gets with them. */
  files?: GivenFiles;
  /** Tools for this turn from elsewhere in Puffin, also those of `team`. They only propose something, speak in the team, or ask by themselves. */
  tools?: AgentTool[];
  modelId: string;
  effortId: string | null;
  /** The mode to begin in, of the ones the agent named. `events.onMode` tells of another one. */
  modeId: string | null;
  /** For the mode "guarded": which of Puffin's safeguards are on, asked again at each call. Without it all are. */
  isSafeguardOn?: (id: SafeguardId) => boolean;
  /** What `session` was last told in this chat, so that the agent remembers what was said. */
  session: string | null;
  /**
   * True after a rewind: the conversation went on after this point, and that has to be forgotten. Go
   * on in a fork, and tell its name with `session`. The old one has to stay as it is.
   */
  isRewound: boolean;
  signal: AbortSignal;
  /** What the tools for a team do. They are in `tools` already; the fake agent has no tools and calls this. Null when this chat cannot have one, or when it makes no sense there. */
  team: TeamCalls | null;
}

/** A team as an agent proposes it. Tasks and workers go by their titles and names. */
export interface Plan {
  /** For the user: why more than one agent. */
  reason: string;
  /**
   * None at all means: only a review of the work that this chat has. `worker` is the name of a specialist, or of one who is in the team
   * already. “Frontend 2” is a second Frontend.
   */
  tasks: { title: string; text: string; /** For the user, in a few words: why this worker. */ why?: string | undefined; worker: string; after: string[] }[];
  /** Who looks at all of it at the end. Without them it is the Reviewer, when that one is on. */
  reviewers?: { specialist: string; why?: string | undefined }[] | undefined;
  /** Another model or effort than the setting for some of the workers and reviewers, by their names. Never for one who is at work already. */
  fit?: (Wish & { who: string })[] | undefined;
  /** With which the user asked for a team, exactly as they wrote it. Then it is not refused because one agent is enough. */
  userWords?: string | null | undefined;
}

/** What a lead changes in the plan while the team works. Tasks and workers go by their titles and names. */
export interface TaskChange {
  add: Plan['tasks'];
  drop: string[];
  give: { task: string; worker: string }[];
}

/**
 * What an agent can do with a team. Each answers in words for the agent, and throws a ProblemError
 * that says what is wrong. Give a role only its own: "none" proposes, "lead" writes messages,
 * changes tasks and proposes more workers, "worker"
 * writes messages, hands in and asks the lead, "reviewer" writes messages, asks the lead and gives its review.
 */
export interface TeamCalls {
  role: 'none' | 'lead' | 'worker' | 'reviewer';
  /** That can be in a plan. `has` says in words for the agent which model and effort one gets now, and which the lead can ask for. */
  specialists: (Pick<Specialist, 'name' | 'line' | 'mayChange'> & { has?: string | undefined })[];
  /** The agent proposes a team only when the user asked for one. */
  onlyAsked: boolean;
  /** A plan starts without a question, because the user chose that for this chat. */
  startsItself: boolean;
  /** Waits for the user. */
  propose(plan: Plan): Promise<string>;
  message(message: { to: string[]; text: string; needsAnswer: boolean }): string;
  /** Only the lead. Everything of it, or nothing. */
  changeTasks(change: TaskChange): string;
  handIn(summary: string): string;
  askLead(question: string): string;
  review(findings: { task: string; text: string }[]): string;
}

/** What the user can allow for good with an approval. */
export interface Always {
  /** In words, for the user. */
  rule: string;
  /** For the agent. They come back in `allowRules` of later turns. */
  rules: string[];
  /** Called before `approve` resolves, when the user chose this. For the rest of this turn it is up to the agent. */
  onChosen(): void;
}

export type Step = Pick<StepItem, 'action' | 'title' | 'detail' | 'output' | 'state' | 'picture' | 'about'> & { note?: string | null; helper?: string | null; /** A helper agent is at work until this step is done. */ isHelper?: boolean };
export type Question = Pick<QuestionItem, 'question' | 'options' | 'multiple'>;
export type PlanAnswer = NonNullable<PlanItem['answer']>;
export type Answer = NonNullable<QuestionItem['answer']>;

/**
 * Said after what the user did not want to wait with, so that the cut is not taken for a stop. It goes by what the user wrote, and
 * never after words of another agent, which it would make the user's own.
 */
export const GO_ON_EARLIER = '(Puffin: the user chose Continue. Go on with the work that was stopped earlier, and finish it. Do not go on with what was asked in between: that has its answer. What was said since still counts for the work.)';
export const UNSTOPPED = '(Puffin: the user sent the message above without stopping you. Anything that was cut off for it was cut off only so that you get it at once. Go on with your work, and take it along.)';
export function unstopped(texts: string[]): string[] {
  const at = texts.findLastIndex((text) => !text.startsWith('<teammate-message>'));
  return at < 0 ? texts : texts.toSpliced(at + 1, 0, UNSTOPPED);
}

/** What an agent tells the engine during a turn. Keys are the agent's own, and only need to be unique in the turn. */
export interface TurnEvents {
  /** The agent is at work, also when it has nothing to show, as while it thinks. Of a worker that gives no sign of life the turn is ended. */
  alive(): void;
  /** Adds to the text with this key. A new key starts a new text. */
  text(key: string, piece: string): void;
  /** Shows a step, or replaces it when the key was used before. A command can be done for the agent while it still runs: then `isEndKnown` is false. */
  step(key: string, step: Step, isEndKnown?: boolean): void;
  /** The same for something that Puffin does itself before the agent begins. Unlike all else, it does not mean that the agent has the prompt. */
  ownStep(key: string, step: Step): void;
  /**
   * Waits for the user. Rejects when the turn is stopped. With a network address there is no question
   * when the user allowed it before, in this turn or for this repository. `repositoryId` says where it
   * happens; without it, that is the first one. `inAuto` when this is known to be nothing that Auto would ask the user too, such as a push:
   * then the user can put the chat in Auto with the same yes.
   */
  approve(ask: { title: string; detail: string; reason: string | null; note?: string | null; helper?: string | null; address?: string; always?: Always; repositoryId?: string; inAuto?: boolean; /** It is about a tool of a plugin, and `always` holds in every chat. */ isTool?: boolean; /** Not Puffin but the agent asks. */ byAgent?: boolean; /** What the user can allow for the rest of this chat. */ forChat?: Always }): Promise<boolean>;
  /** Waits for the user. Rejects when the turn is stopped. */
  ask(question: Question): Promise<Answer>;
  /** Shows a finished plan and waits. With a mode in the answer, the agent goes on in that mode. */
  plan(plan: { text: string; helper?: string | null }): Promise<PlanAnswer>;
  /**
   * Asks the user to add a repository, for a tool that the agent has for it. Resolves when its copy is
   * ready, so the agent can go on with it. From then on it is in `repositories` of the turn too, and
   * `about` tells of it. Null when the user says no. Throws like `push`.
   */
  repository(ask: { folder: string; access: Access; note: string; helper?: string | null }): Promise<TurnRepository | null>;
  /** The agent itself changed its mode. */
  mode(modeId: string): void;
  /**
   * How the user changes the mode during the turn. Call it before anything else in `run`. `change`
   * throws a ProblemError when the agent refuses. Without this, a change counts from the next turn on.
   */
  onMode(change: (modeId: string) => Promise<void>): void;
  /**
   * The agent's name for this conversation, with what is needed to come back to exactly this point
   * after a rewind. Tell it again whenever that changes, so also at the end of a turn. The engine
   * only keeps it and gives it back. Null when its memory of it is gone.
   */
  session(id: string | null): void;
  /**
   * Asks the engine to push, which asks the user. Resolves to what the agent should know about it.
   * Throws a ProblemError when it is not possible.
   */
  push(request: PushRequest, repositoryId?: string): Promise<string>;
  /**
   * Lets the engine change git's settings, which commands cannot. It asks the user where needed. A new
   * worktree is a folder that the agent may work in from now on. Throws like `push`.
   */
  git(request: GitRequest, repositoryId?: string): Promise<{ text: string; worktree: string | null }>;
  /** Proposes the commit message for what this turn changed in its copy. The user can still change it. A later one replaces it. `branch` is a name for a new branch with all of the work, in every repository. */
  commitMessage(message: string, repositoryId?: string, branch?: string): void;
  /** The process that does this turn. Call it before that process can do anything, so that it can always be ended. */
  process(pid: number): void;
  /** Looks what the agent started, so that all of it can be ended. Wait for it before the agent is interrupted, or may exit: afterwards nothing leads there. */
  findStarted(): Promise<void>;
  /**
   * Whether something that the agent began in a command goes on, may go on after the turn, and would end with the
   * agent. Then the adapter leaves the agent running at the end of its turn, and hears nothing of it any more. The engine ends it.
   * With `isServer` only when each of them listens on a port: anything else in the background can be work that the agent waits for.
   */
  staysFor(isServer?: boolean): Promise<boolean>;
  /** For the scripted agent in a chat without copies. The engine itself finds out what a real one changed. */
  result(files: ChangedFile[]): void;
  /**
   * What this turn used up to now: not what was added, and not what earlier turns
   * used. Tell it after each call of the model when you can: when the chat reaches its limit, the
   * engine aborts `signal` from inside this call.
   */
  usage(usage: Usage): void;
  /** What the user has used of their subscription by now, when the agent says so. */
  subscription(now: NonNullable<Agent['subscription']>): void;
  /** The name of a model that works in this turn, also for a helper agent. Naming it again is fine. */
  model(name: string): void;
  /** The name of the model that was chosen for this turn, as `model` would give it. */
  chosenModel(name: string): void;
  /**
   * What the user wrote since the turn began. The engine keeps each until `got` says that the agent has it, or the
   * turn is done. An agent that cannot take messages during a turn never calls this; they are sent when the turn ends.
   */
  takeMessages(): string[];
  /**
   * For an agent with `takesNow`: how to give it a message at any moment. Call it as soon as that works, when the agent has its
   * prompt: a message must not get ahead of that. Until then the window says that the message goes after this step. `send` runs when the user wants what waits to be there now. It calls `takeMessages` as soon as the agent
   * can be given them, and lets the agent go on in the same turn. `stops` is what the engine saw that may be ended for it; an adapter
   * never ends a command that writes, whatever it says, and gives the message as early as it then can.
   */
  onNow(now: { /** Helper agents can be ended for it without leaving a command half done. */ stopsHelper: boolean; send: (stops: 'command' | 'helper' | null) => void }): void;
  /**
   * The agent has this in its memory now: one text of `takeMessages`, the words of the user with a plan, or the prompt.
   * What it does not have when the turn breaks off goes along with what is sent next, also after a crash, and the chat
   * says so. So say it only when the agent shows it: a message that comes twice does less harm than one that is lost.
   */
  got(text: string): void;
}
