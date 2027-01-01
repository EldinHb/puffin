import type { z } from 'zod';
import type { Agent, AgentMode, ChangedFile, Chat, ChatRepository, Done, Item, KeptCommit, Manifest, Params, Place, PluginWait, Problem, Project, Source, StepItem, TestRun, Turn } from '../protocol/index.ts';
import type { CallParams, CallResult, Contract, TopicParams, TopicValue } from './contract.ts';

/** The part of a plugin that runs in the engine. */
export interface EnginePlugin<C extends Contract = Contract> {
  manifest: Manifest;
  contract: C;
  /** When it is turned on, and at each start of the engine while it is on. */
  start(host: Host): EngineHalf<C>;
}

export interface EngineHalf<C extends Contract> {
  calls: { [K in keyof C['calls']]: (params: CallParams<C, K>) => CallResult<C, K> | Promise<CallResult<C, K>> };
  /** Returns what ends it. It may send its first value before or after that. With `refuse` it ends by itself, and says why. */
  topics: { [K in keyof C['topics']]: (params: TopicParams<C, K>, send: (value: TopicValue<C, K>) => void, refuse: (error: unknown) => void) => (() => void) | Promise<() => void> };
  /** What would stop now that the user would miss, in words. While there is any, the engine stays when all windows are closed. */
  running?(): string[];
  /** What cannot go on without the user and is in no chat, for the Inbox. Only of what comes with Puffin. After `changed` it is asked again. */
  waits?(): PluginWait[];
  /** What of it goes on in this project and stops when the user removes that, in sentences: "1 schedule is on. It stops." */
  inProject?(projectId: string): string[];
  /** The user removed this project, or brought it back. Then what `inProject` named is there again, but off. It is one step with the project itself, so it only stores and does not wait. */
  onProject?(projectId: string, change: 'removed' | 'restored'): void;
  /** The user lets another agent do the work of this chat, which `open` made with `alone`, because its agent is at its limit. True when that happens now. Throws a ProblemError when that agent cannot. */
  withOther?(chatId: string, to: { agentId: string; modelId: string; effortId: string | null }): boolean;
  /** The pull request that this branch of the user belongs to now: the open one, or else the one with this `url`, or that has its work. `first` is the first commit that is of this branch alone, when Puffin knows it: an old pull request with the same name does not have it. `remote` is the one of the user's own that has its branch, and to which a push goes: never an address that only GitHub names. Null when there is none, and also when its remote is not on GitHub. */
  pullOf?(repositoryId: string, branch: string, url: string | undefined, first: string | undefined): Promise<{ number: number; url: string; state: 'open' | 'merged' | 'closed'; remote: string } | null>;
  /**
   * The pull requests of many branches of one repository of the user, as they are on their remote `remote`: those that come from each, and the open ones that go
   * into it. Null when that remote is not on GitHub. Throws when GitHub cannot be asked: then nobody knows whether removing a branch closes one.
   */
  pullsOf?(repositoryId: string, remote: string, branches: string[]): Promise<BranchPulls[] | null>;
  /**
   * The text of things on GitHub, in the same order, for a message that is about them. The agent gets each as what others
   * wrote. Together they are not much longer than `room` characters; `isCut` tells that something of one was left out.
   */
  read?(sources: Source[], room?: number): Promise<{ text: string; isCut: boolean }[]>;
  /**
   * What the agent of this chat gets beside its own tools, asked when a turn begins. They only propose
   * something to the user and change nothing, so no mode asks about them. Each name begins with "propose_".
   * Only the browser of Puffin itself has others, "browser_", as plugins from outside have "plugin_": these decide with `turn` what the mode allows,
   * and show their own steps.
   */
  tools?(chatId: string, turn: ToolTurn): AgentTool[];
  /** When it is turned off, or the engine ends. Nothing of it runs after this. */
  stop(): void | Promise<void>;
}

export interface MergedBranch {
  branch: string;
  /** The commit that was merged. Each side goes only while it is exactly at it. */
  head: string;
  /** The sides to remove. With none it only looks how the branch is now. */
  remove: ('here' | 'there')[];
  /** Why the remote `name`, of which git pushes to `url`, is not where the branch of the pull request is, or null when it is. */
  notThere(name: string, url: string): Promise<string | null>;
  /** An earlier removal began and nobody heard how it ended, so a branch that is gone from the remote was removed by it. */
  isBegun: boolean;
  /** For the record of what was done. `by` "user" is their click, and "yes" what they chose before the merge. */
  by: 'user' | 'yes';
  chatId: string | null;
}

export interface BranchSide {
  /** "none": there is no such branch. "unknown": nobody can tell now, so it can be tried again. */
  is: 'removed' | 'stays' | 'none' | 'unknown';
  /** A sentence for the user. Null for one that stays only because nothing asked to remove it. */
  why: string | null;
  /** Removing it can work, now or after the user did what `why` says. */
  canRemove: boolean;
  /** It stays, and has commits that were not merged. */
  hasMore?: boolean;
}

export interface BranchPulls {
  branch: string;
  /** From this branch of the user's own repository, the newest last. `head` is its newest commit, `base` the branch that it goes into, and `merge` the commit that its merge made there. */
  from: { number: number; url: string; state: 'open' | 'merged' | 'closed'; head: string; base: string; merge: string | null }[];
  /** The open ones into it, in the repository that has the branch. */
  into: { number: number; url: string }[];
  /** There are more open ones from branches of this name than were looked through, so one of the user's may be among them. */
  isCut?: boolean;
}

/** A tool that an agent gets from Puffin. `call` may trust that its request fits `input`, and returns what the agent hears. A ProblemError reaches it too. */
export interface AgentTool {
  name: string;
  description: string;
  input: z.ZodRawShape;
  call: (request: never) => Promise<string | ToolAnswer>;
}

export interface ToolAnswer {
  text: string;
  /** A JPEG as a `data:` address, for the agent to look at. */
  picture: string | null;
}

/** The turn that a tool works in. */
export interface ToolTurn {
  id: string;
  /** Aborts when the turn is stopped, and when it is over. */
  signal: AbortSignal;
  /** At this moment, because the user can change it. */
  mode(): AgentMode['kind'];
  /** With Puffin’s safeguards: whether the one about posts and other things that go out is on. */
  asksAboutPosts(): boolean;
  /** An agent started it, and not a person. */
  isWorker: boolean;
  /** Every command of this agent runs in the sandbox. */
  isInSandbox: boolean;
  /** How many messages of the user it has by now. */
  messages(): number;
  /** Waits for the user. Rejects when the turn is stopped. */
  approve(ask: { title: string; detail: string; reason: string; always?: { rule: string; onChosen(): void }; /** It is about a tool of a plugin from outside. */ isTool?: boolean }): Promise<boolean>;
  /** Shows a step, or replaces it. */
  step(key: string, step: Pick<StepItem, 'action' | 'title' | 'detail' | 'output' | 'state' | 'picture'>): void;
  /** What others wrote, between marks that they cannot know. */
  asOthers(intro: string, text: string): string;
}

/** All of the engine that a plugin can reach. */
export interface Host {
  /**
   * The folder of a place that the user trusts, made again when the copy was put away, which
   * can take as long as its setup command. Refused for any
   * other, and for the copy of a chat that has none. Ask it each time: the path of a copy can change.
   */
  folderOf(place: Place): Promise<{ folder: string; /** False in a copy: only the agent of the chat changes files there. */ canWrite: boolean }>;
  /** Runs one thing after another that changes a repository, also with Accept and pushes of agents. */
  inTurn<T>(repositoryId: string, work: () => Promise<T>): Promise<T>;
  /**
   * Git as Puffin uses it by itself: it starts nothing that a repository names, so no hook, filter or
   * watcher. Throws a GitFailure. For what the user asks for as in a terminal, start git yourself, with `env`.
   */
  git(folder: string, args: string[], options?: GitOptions): Promise<string>;
  /** Takes a file or folder of the user away, as it is at that moment. It stays with Puffin for 14 days. Returns where it is now. */
  takeAway(folder: string, path: string): Promise<string>;
  /**
   * What replaces files in the user's own repository, as an Accept does it: what goes away stays with
   * Puffin for 14 days, and all of it happens or nothing, also after a crash. Each takes its own turn, so
   * not inside `inTurn`. They return what the user saved in the same moment and could not go back in its place.
   */
  moves: {
    switchTo(repositoryId: string, branch: string): Promise<SavedElsewhere[]>;
    /** Throws when this branch is open in a folder, or a rebase or bisect there comes back to it. "Finish it, then `then`." is what the user reads. */
    checkFree(top: string, branch: string, then: string): Promise<void>;
    /** Brings the open branch together with this commit, which goes by this name. Without `how` it only goes forward, or is refused with "diverged". */
    goTo(repositoryId: string, commit: string, how: 'merge' | 'rebase' | null, name: string): Promise<{ saved: SavedElsewhere[]; /** Commits of the user whose change the others have already, after a rebase. */ leftOut: KeptCommit[] }>;
    /** Paths are from the top of the repository. They become as in the last commit. */
    discard(repositoryId: string, paths: string[]): Promise<{ undo: string; saved: SavedElsewhere[] }>;
    bringBack(repositoryId: string, undo: string): Promise<SavedElsewhere[]>;
    /** What programs still wrote in replaced files a moment later, until `forgetSaved`. */
    saved(repositoryId: string): SavedElsewhere[];
    /** Also forgets `discarded`. */
    forgetSaved(repositoryId: string): void;
    /** A discard that a crash cut off and that Puffin finished later, so that nobody got its `undo`. */
    discarded(repositoryId: string): { undo: string; files: string[] } | null;
    /** Returns what ends it. */
    onSaved(tell: () => void): () => void;
    /** For what git itself goes back to, with `work`: what only the user has stays with Puffin. Returns the commits that no branch has any more. Inside `inTurn`. */
    goBack(top: string, about: { to: string; changed: string[]; what: string }, work: () => Promise<void>): Promise<KeptCommit[]>;
  };
  /**
   * A branch on a remote that the plugin follows by itself. Nothing of the repository starts, so also no
   * pre-push hook. `remote` is a name in the user's repository, and what is asked is always the place to push to.
   */
  remote: {
    /** The commit that it has there now, or null. */
    tip(repositoryId: string, at: RemoteBranch): Promise<string | null>;
    /** Brings its newest commit here under the name `as`, and no branch of the user moves. */
    fetch(repositoryId: string, at: RemoteBranch, as: string): Promise<string>;
    /** Exactly this commit, and only when the branch is still at `base`. Never with force. When it throws, it can have arrived all the same. */
    push(repositoryId: string, at: RemoteBranch, commit: string, base: string): Promise<void>;
  };
  /**
   * What the plugin saw of pull requests that come from branches of the user in this repository, when it asked for them anyway. Puffin keeps it with
   * the chats that those branches belong to. `head` is the commit that it has there.
   */
  pullsSeen(repositoryId: string, pulls: { branch: string; number: number; url: string; state: 'open' | 'merged' | 'closed'; head: string }[]): void;
  /**
   * The branch of a pull request of the user that is merged, in their repository and on the remote to which they push. With `remove` it goes, by the
   * rules of removing old branches: only at exactly the commit that was seen, never a default or shared branch, nothing that is open in a folder, and
   * commits that the default branch lacks stay under a ref. Each side that cannot go stays, and the other one still goes. It never rejects for what git or the remote says.
   */
  mergedBranch(repositoryId: string, branch: MergedBranch): Promise<{ here: BranchSide; there: BranchSide }>;
  /** The environment of the user's terminal. */
  env(): Promise<Record<string, string | undefined>>;
  /** Its own data, in the database of the engine. All of `write` is stored, or nothing. */
  store: {
    get(key: string): unknown;
    /** All with this at the start of their key. */
    list(prefix: string): { key: string; value: unknown }[];
    /** Undefined takes it away. */
    write(changes: Record<string, unknown>): void;
  };
  /**
   * Writes down that something was done, for "For your information". All that others can see has to be in there, and what an agent did
   * that began by itself. The same thing has the same `id`, and is there once. `changes` go in the store with it: both or neither.
   */
  did(one: DidOne, changes?: Record<string, unknown>): void;
  /** Notes a fault of work that nobody waits for, without its message: that can hold a secret. */
  fault(during: string, error: unknown): void;
  /** Something was done that can have changed files, such as a command in a terminal. Not needed after `inTurn` and `moves`. */
  acted: () => void;
  /** Tells when the user, an agent or a program in a terminal can have changed files, and when the user comes back to the window. Returns what ends it. */
  onActed(tell: () => void): () => void;
  /** Tells when the user comes back to the window, or writes or chooses something in a chat. Returns what ends it. */
  onUser(tell: () => void): () => void;
  /** Tells when an agent that said that nobody is signed in says that somebody is, such as after signing in in a terminal. Returns what ends it. */
  onSignedIn(tell: (agentId: string) => void): () => void;
  /** False while every window that follows something is hidden. `onActed` tells when that ends. */
  isInView(): boolean;
  /** `running` or `waits` says something else now. After a call it is asked by itself. */
  changed(): void;
  /** The program that listens on this port of this computer, and whose code it runs, by the folder that it works in. */
  listener(port: number): Promise<{ program: string; place: Place | null } | null>;
  /** The folders of the user that they trust. */
  repositories(): { id: string; folder: string }[];
  project(projectId: string): Project | undefined;
  projects(): Project[];
  agents: {
    /** Undefined when it is not known yet, just after the start. */
    get(agentId: string): Agent | undefined;
    /** Looks again for those that had a problem. With a window open, Puffin does this by itself. */
    lookAgain(): Promise<void>;
    /** What the user chose for their newest chat, for work that begins without them. Null when no agent of those can work. */
    usual(can?: (agentId: string) => boolean): { agentId: string; modelId: string; effortId: string | null } | null;
  };
  chats: {
    get(chatId: string): Chat | undefined;
    /** The chat that `start` made for this message, also when a crash came before it could say so. */
    of(messageId: string): string | undefined;
    /** What the messages of the user in it are about, each once, oldest first. */
    linked(chatId: string): Source[];
    /** Whether an agent or its team works in it now, or all who are at it wait for the user in the middle of their turn. */
    now(chatId: string): 'still' | 'working' | 'asking';
    /** The same for all chats at once: those that are not in it are still. For who asks about many. */
    atWork(): Map<string, 'working' | 'asking'>;
    /**
     * `said` is what others wrote, for the agent. With `ofOthers` its repositories hold that commit, which has to
     * be in the repository of the user. Such a chat starts in the mode that asks most. With a `messageId` that
     * came before, also before a crash, it gives that chat back and starts nothing.
     */
    start(params: Params<'startChat'>, more?: { said?: string; ofOthers?: NonNullable<ChatRepository['ofOthers']>; title?: string; /** Also refuses a chat without a copy. */ schedule?: Chat['schedule']; /** Asked right before the chat is made. False refuses it. */ mayStart?: () => boolean }): Promise<string>;
    /** Why a new chat in this project would work in the user's own folder. Null when each repository can have a copy. */
    cannotCopy(projectId: string): Promise<Problem | null>;
    /** A chat that begins without its agent, with this as its first message. For what the user follows and may never need an agent. */
    open(params: Params<'startChat'>, more?: { /** Only `goOn` lets the agent work in it, always in the sandbox and with nobody to ask. Refused for an agent that cannot. */ alone?: Chat['byItself']; forPull?: Chat['forPull']; /** As with `start`. With `alone` the agent then only reads: whatever could run something is refused. */ ofOthers?: NonNullable<ChatRepository['ofOthers']>; /** For a pull request of the user: its copy begins on what that branch has when the user first writes. */ onPull?: Omit<NonNullable<ChatRepository['onPull']>, 'isPlaced'> }): string;
    /** As when the user does it: its agent stops, and for 14 days it can come back. Only for one that `open` made. */
    remove(chatId: string): void;
    /** What the user writes in this chat waits until the function that this returns is called, or the engine stops. A turn that is going on ends as it would. */
    rest(chatId: string): () => void;
    /** What another agent did on the pull request of this chat, for its own agent, which hears it with the next message of the user. Puffin makes the sentences: no word of anybody goes along. */
    tellOfRound(chatId: string, facts: RoundFacts): void;
    /**
     * Lets the agent go on with this text of others, which is not a message of the user. Refused while it
     * works. `instructions` is what Puffin and the user say about it. With `commit`, which has to be in the
     * repository of the user, it begins on a clean copy of that; without, on what is there.
     */
    goOn(chatId: string, message: { text: string; source: Source; instructions?: string; commit?: string }): void;
    /** What the agent changed since that `commit`, as one commit in the name of the user, or null when nothing did. `message` makes the message of what the agent proposed. */
    work(chatId: string, message: (proposed: string) => string): Promise<Work | null>;
    /** When `work` gives null: what the chat said about files that were in the copy before the agent began and that it leaves out, such as when the agent worked in there. */
    leftOut(chatId: string): string | null;
    /** The tests of the project on what is in the copy, in the sandbox and without the user's keys and own files. Null when there are none. With `asksWhy` a failure says in `wants` what of the user was closed for them; that costs more. */
    runTests(chatId: string, asksWhy?: boolean): Promise<TestRun | null>;
    /** What the user opened for the agent and its tests in a chat that Puffin runs by itself. Rejects with a ProblemError for what cannot be, such as the whole home folder. */
    openFor(chatId: string, places: string[]): Promise<void>;
    stop(chatId: string): void;
    /** Lets the agent do something that the user asked with a button. Refused while it works. At the limit of the chat it waits, as `waiting` of the chat shows with this `messageId`. */
    ask(chatId: string, text: string, messageId?: string): void;
    /** Whether the user took this message of `ask` back before the agent had it. Also after a restart. */
    tookBack(messageId: string): boolean;
    /** Asks this agent now whether somebody is signed in. Null when somebody is, and otherwise what it says. What starts an agent by itself asks this first, and starts nothing while it says no. */
    signedOut(agentId: string): Promise<Problem | null>;
    /** What the agent says while it takes no more with this model, as far as Puffin knows. `until` is when that is over, when it says so; without it, ask again in a few minutes: it is null when it is time for a try. Nobody is asked. */
    fullNow(agentId: string, modelId: string): Problem | null;
    /** False while enough chats of this agent go on after a limit. What starts an agent by itself waits then, and looks again in a moment. */
    hasRoom(agentId: string): boolean;
    /** Whether this turn failed because nobody was signed in, before the agent did anything. False when that is not known. */
    didNothing(turnId: string): boolean;
    /** The last turn, once no agent is working in the chat, and its team is done or stopped. Also after a restart. With the `messageId` of `ask`, not before that message had its turn or was taken back. */
    afterTurn(chatId: string, messageId?: string): Promise<Turn>;
    /** An item in the last turn of the chat, such as a draft that waits for the user. Returns its id. With an `id` that is there already, nothing happens. */
    addItem(chatId: string, item: NewItem, id?: string): string;
    changeItem(itemId: string, change: Partial<Item>): void;
    item(itemId: string): Item | undefined;
    /** What the agent and its helpers did in this chat, the oldest first. */
    steps(chatId: string): StepItem[];
  };
}

/** Its `facts` say in sentences of Puffin why it was allowed and what came of it. Words of others are only in `source`. */
export type DidOne = Pick<Done, 'id' | 'what' | 'by'> & Partial<Pick<Done, 'chatId' | 'source' | 'about' | 'url' | 'commit' | 'facts'>> & {
  projectId: string | null;
  /** What was written with this id before was not certain yet. This takes its place, at the time that one had. */
  corrects?: boolean;
};

export interface RemoteBranch {
  remote: string;
  branch: string;
}

/** Only addresses on GitHub and what was done. Any other address is left out. */
export interface RoundFacts {
  /** Of the pull request. */
  url: string;
  comments: { url: string; did: 'changed' | 'answered' | 'left'; isSolved: boolean }[];
  /** The addresses of failed checks that it worked on. */
  checks: string[];
  /** What it pushed. */
  commit: string | null;
}

/** In the repository of the user, on no branch. */
export interface Work {
  commit: string;
  message: string;
  files: ChangedFile[];
  /** Files in it that were in the copy before the agent began, such as private ones of the user, and that it changed. Ask the user before it goes anywhere. Null, or not there in what an earlier version kept, when nobody can tell. */
  asks?: string[] | null;
}

/** A version of a file, and where Puffin has it now. */
export interface SavedElsewhere {
  path: string;
  place: string;
}

export interface GitOptions {
  /** For a command that reads the files, such as `status`. Then the folder has to be the top of the repository, and branches have no name. */
  looksAtFiles?: boolean;
  /** For a command that has to know where a letter ends, or its capital. */
  isUtf8?: boolean;
  /** Each character of what it returns is one byte. */
  isBytes?: boolean;
  input?: string;
  signal?: AbortSignal;
  /** Each piece of what it prints, as it comes. */
  onText?: (text: string) => void;
}

export interface GitFailure extends Error {
  exitCode: number | null;
  /** For a person. */
  reason: string;
  /** What git itself said. */
  said: string;
}

type Unplaced<T> = T extends Item ? Omit<T, 'id' | 'chatId' | 'turnId' | 'number' | 'createdAt'> : never;
export type NewItem = Unplaced<Item>;
