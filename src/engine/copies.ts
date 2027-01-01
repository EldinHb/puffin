import type { KnownNames } from './branch-names.ts';
import type { BranchPlace } from './chat-branches.ts';
import type { Left } from './from-before.ts';
import type { Closed, Ran } from './run-command.ts';
import type { BranchPulls, Host, MergedBranch } from '../plugin-api/engine.ts';
import { ProblemError, type BranchesOf, type ChangedFile, type ChangedRepository, type Chat, type ChatRepository, type FileDiff, type Kept, type OldBranches, type Params, type Problem, type Repository, type ResultItem, type Result, type Task, type Turn, type Worktree } from '../protocol/index.ts';

/** An Accept that is half done is only finished as it was asked for. */
export class HalfDoneError extends ProblemError {}

/** For a command of a team. Everything else on the computer goes first, and they run one at a time. */
export interface Quiet {
  /** The chat with the team. */
  chatId: string;
  what: 'tests' | 'setup';
  /** Called with the one that it waits for, again when that is another one, and with null when it waits no longer. */
  waitsFor(other: Quiet | null): void;
}

/**
 * What happens to the files of a chat that has its own copies. The engine decides when, and keeps the
 * records; one of these does the work, for all repositories of the chat together. A ProblemError
 * reaches the user as it is, and then nothing has changed in any of them.
 *
 * What puts something else in the copies calls `decide` once, when nothing can refuse it any more. What that stores
 * and what is to be done are written down in one step. From there it only goes forward: call `finishPut` right after
 * it, and whatever needs the copies next does the same, also in the next engine.
 */
export interface BranchChanges {
  base: string;
  commit: string;
  files: ChangedFile[];
}
export interface BranchFile {
  repositoryId: string;
  branch: string;
  commit: string;
  path: string;
}

/** Who asked for something that an agent did, for what Puffin writes down about it. */
export interface Asked {
  chatId: string;
  by: 'yes' | 'itself';
}

export interface Copies {
  /** The files of each copy that the chat may change, as they are now. One that Puffin cannot look at is not in it. */
  trees(chat: Chat): Promise<{ repositoryId: string; tree: string }[]>;
  /** Asks the plugin that knows them for the pull requests of many branches. Undefined when nobody can say, such as with the Git plugin off. */
  pullsOf?: PullsOf;
  /** The commands of what an agent left running in the copies of a chat, which can change files at any moment. Whoever knows it sets this. */
  stillRuns?: (chatId: string) => string[];
  /** Asks the plugin that knows it which pull request belongs to this branch now. Null when there is none. `url` is the one that the chat knows. */
  pullOf?: PullOf;
  /** False when this new chat has to work in the folder itself. */
  areFor(chat: Chat, repositories: Repository[]): boolean;
  /** Whether a repository can have a copy at all. Null when it can. */
  problemOf(repository: Repository): Problem | null;
  /**
   * Makes the copy of one repository, beside the ones that are there. When the chat had one that is
   * gone, it comes back in the same place, and `refill` brings the work back after its setup. Rejects
   * soon when `signal` aborts, and leaves nothing. A chat that Puffin runs by itself always gets one of the
   * commit on which it began, because its setup runs outside the sandbox.
   */
  create(chat: Chat, repository: Repository, signal: AbortSignal): Promise<Worktree>;
  refill(chat: Chat, repositoryId: string): Promise<void>;
  /** Whether something was in this copy after its setup, such as an agent. Before that there is nothing to `refill`, and a setup that runs again is the first one that counts. */
  hasBegun(chat: Chat, repositoryId: string): boolean;
  /** Call it after the first setup of a copy: what that changed does not count as work of the agent. Returns those files. */
  afterSetup(chat: Chat, repositoryId: string): Promise<string[]>;
  markSaid(chat: Chat, turn: Turn, unsaid: Unsaid[]): Promise<void>;
  /** Whether the copy that the chat had is still there. */
  isThere(copy: Worktree): boolean;
  /** Runs a setup or test command in a copy. Rejects when `signal` aborts. In a sandbox it writes only in the copy, and reaches only this computer. With `opened` it finds nothing of the user either, but this: see `private.ts`. */
  run(copy: Worktree, command: string, inSandbox: boolean | Omit<Closed, 'hidden'>, signal: AbortSignal, quiet?: Quiet): Promise<Ran>;
  /** Whether the computer has more to do than it can, so that teams take less of it. */
  isBusy(): boolean;
  /** Rejects when the user cannot open this place or port for a chat that Puffin runs by itself. */
  checkOpen(path: string): Promise<void>;
  /** Makes the copy a clean one of this commit, which is in the repository of the user. From here on only what changes after it is work of the agent. */
  placeAt(chat: Chat, commit: string): Promise<void>;
  /** The newest commit of the branch of a pull request, now in the repository of the user, on no branch of theirs. Null when that branch is gone. */
  fetchPull(chat: Chat, repositoryId: string, signal: AbortSignal): Promise<string | null>;
  /** Puts a copy that no agent worked in yet on this commit. What the setup changed stays, where the commit has nothing else. */
  beginOn(chat: Chat, repositoryId: string, commit: string): Promise<void>;
  /** What this result of the first repository holds, as one commit on where its work began, in the name of the user. It is on no branch. Null when that is nothing. `asks` names what was in the copy before the agent began and is in it all the same. Null when nobody looked. */
  commitWork(chat: Chat, result: ResultItem, message: string): Promise<{ commit: string; asks: string[] | null } | null>;
  /** Keeps how the copies are before the agent works in this turn. Returns what is not covered. */
  begin(chat: Chat, turn: Turn): Promise<Turn['checkpointGaps']>;
  /**
   * Keeps what is in the copies after this turn. Or later, when something else changed them: the engine itself,
   * or the user, who says that what clashed is solved.
   */
  finish(chat: Chat, turn: Turn, by?: 'turn' | 'engine' | 'user'): Promise<Finished>;
  /** The file as it was in the repository and as it is in this result. */
  diff(chat: Chat, result: ResultItem, repositoryId: string, path: string): Promise<FileDiff>;
  /** What the branches of the repositories of this result are called, for a new one in each. */
  knownNames(result: ResultItem): Promise<KnownNames[]>;
  /** With the `message` of each as its commit message. Throws when one of them cannot take it, and a HalfDoneError when an earlier try is half done and was asked for in another way. With a problem it was done in part, and could not be undone. `newBranch` makes that one, and the branch and files of the user stay as they are. */
  accept(chat: Chat, result: ResultItem, newBranch?: string, buildsOn?: string[]): Promise<{ accepted: Accepted[]; problem: Problem | null }>;
  /** Where the work of this chat can go, in each of its copies. The chat comes from `withBranches`. Only with `looks` it asks the remotes. */
  branches(chat: Chat, looks: boolean): Promise<BranchesOf[]>;
  /** What a branch of the chat changes since it began. The chat comes from `withBranches`. */
  branchChanges(chat: Chat, repositoryId: string, branch: string): Promise<BranchChanges>;
  branchDiff(chat: Chat, where: BranchFile): Promise<FileDiff>;
  /** Moves a branch of the chat that is open nowhere forward to the newest commit of its remote. Returns how many commits came. No file changes. */
  getNewer(chat: Chat, repositoryId: string, branch: string): Promise<number>;
  /** The branches of a repository of the user that can go, here and on its remote. It asks the remote. */
  oldBranches(repositoryId: string): Promise<OldBranches>;
  /** Removes what the user saw. A branch that moved since is left alone, with why, and the others go on. With `asked` an agent did it in that chat: after a yes of the user, or by itself in Full access. */
  removeBranches(params: Params<'removeBranches'>, asked?: Asked): Promise<Result<'removeBranches'>>;
  /** The branch of a merged pull request: see `mergedBranch` of `Host`. */
  mergedBranch(repositoryId: string, branch: MergedBranch): ReturnType<Host['mergedBranch']>;
  /**
   * Puts the copies, with their work, on other branches, of which `decide` gets the names. Returns the branches without which the work
   * cannot be there: then nothing changed. The chat comes from `withBranches`.
   */
  stand(chat: Chat, places: BranchPlace[], decide: (to: Stands[]) => void): Promise<string[]>;
  /** Throws when an Accept of this chat is half done. Only the same Accept finishes it, and before that nothing else may change its result or the copies. */
  checkFinished(chat: Chat): Promise<void>;
  /** For when the chat goes on: finishes an Accept that a crash broke off. */
  finishAccepts(chat: Chat): Promise<Recovered[]>;
  /** Call it a moment after an Accept, and after a crash: what someone still saved in a file while it was replaced. */
  lateSaves(itemId: string, tell: TellSaved): Promise<void>;
  /** Does what was decided for the copies and is not done yet. Returns the same as `bringBack`. When it rejects, the copies are not as the chat says, and nothing works in them. */
  finishPut(chat: Chat): Promise<Accepted['saved']>;
  /** Puts the work in the copies on the branch as it is now. Returns the files that clash, as the agent finds them. Not all of them can have conflict markers. */
  update(chat: Chat, decide: () => void): Promise<{ path: string; hasMarkers: boolean }[]>;
  /** `isWhole` when a copy could not be read, so that it went away as a whole and only what was seen before can be brought back. */
  throwAway(chat: Chat, result: ResultItem, decide: (isWhole: boolean) => void): Promise<void>;
  /** Returns what someone changed in the copies since then, and where that is now. */
  bringBack(chat: Chat, result: ResultItem, decide: () => void): Promise<Accepted['saved']>;
  /** Puts the copies back to how they were before this turn, and keeps how they are now under `at`, which becomes the `rewoundAt` of the chat. */
  rewind(chat: Chat, turn: Turn, at: number, decide: () => void): Promise<void>;
  /** Returns the same as `bringBack`. */
  undoRewind(chat: Chat, decide: () => void): Promise<Accepted['saved']>;
  /** Makes branches of the user of what is `kept`, and never moves one that is there. */
  keepBranches(chat: Chat): Promise<{ repositoryId: string; name: string; as: string }[]>;
  /**
   * For a team: before a turn of a worker. A new task, and every review, begins with all that the lead has.
   * What the worker did for tasks that are `dropped` goes to what is kept, and all its other work stays. Returns
   * the files in which that could not be told apart: those have both, as files that clash.
   */
  startTask(worker: Chat, lead: Chat, task: Task | null, dropped: string[]): Promise<string[]>;
  /**
   * Brings the work of the lead into the copies of a worker that handed in, and returns what clashes there
   * and what the worker itself changed. With `isRight` it heard of the clashes before, and handed in again:
   * then a file without conflict markers is as it should be. What is `dropped` goes as in `startTask`,
   * and `ofDropped` are those of the clashes that came from that.
   */
  bringUp(worker: Chat, lead: Chat, task: Task, isRight: boolean, dropped: string[]): Promise<{ clashes: string[]; ofDropped: string[]; changes: Task['changes'] }>;
  /** Call it before the tests run in the copies of a worker. What they leave behind goes before anyone works there or looks at them, also after a crash; what git does not ignore of it is kept, because someone can have made it. */
  beforeTests(worker: Chat, task: Task): Promise<void>;
  /**
   * Gives the copies of the lead exactly what `bringUp` kept, whatever the tests left behind since. Not taken,
   * and nothing changed, when the lead has something else by now, in the files that are `changed`. When it fails halfway, the next turn, or
   * the next start, finishes it first. The job stays until the caller stored that the task is in.
   */
  takeIn(lead: Chat, worker: Chat, task: Task): Promise<{ isTaken: boolean; changed: string[] }>;
  /** Only after `beforeTests`, which also puts this right again: the copy of the worker holds what the lead had at the last `bringUp`, without the task. */
  withoutTask(worker: Chat, lead: Chat, task: Task): Promise<void>;
  /** Finishes a `takeIn` that broke off halfway, in the copies of this chat. */
  finishJoins(chatId: string): Promise<void>;
  /** A changed file of a task, as it was handed in. */
  taskDiff(worker: Chat, task: Task, repositoryId: string, path: string): Promise<FileDiff>;
  /** Deletes the copies of a chat that does not exist any more. */
  remove(chat: Chat): Promise<void>;
  /** Makes room by deleting copies that nobody used for a long time. They come back when they are needed. */
  park(chat: Chat): Promise<void>;
  /** Deletes for good what was taken away long ago, such as the copies of removed chats. First it looks whether a program still wrote in it. */
  empty(tell: TellSaved): Promise<void>;
  /** Everything that was taken away or replaced and is still there, newest first. */
  kept(): Promise<Kept[]>;
  /** Deletes these for good, because the user wants the room. */
  deleteKept(ids: string[]): Promise<void>;
  /** What is free on the disk of the copies, in bytes. */
  room(): number;
  /** After a crash: finishes or undoes what was going on. Returns the Accepts among it. */
  recover(): Promise<Recovered[]>;
}

/** Puts these with an accepted result, so that the user sees them. */
export type TellSaved = (itemId: string, repositoryId: string, saved: Accepted['saved']) => void;

export interface Recovered {
  chatId: string;
  itemId: string;
  accepted: Accepted[];
  problem: Problem | null;
}

export interface Accepted extends NonNullable<ChangedRepository['accepted']> {
  repositoryId: string;
  /** Files in the copy where what the agent did after its result clashes with what came in. */
  clashing?: string[];
  /** For a new branch: the one that it began on. */
  base?: string | null;
  /** For a new branch: its commit, unless the branch had all of the work already. */
  first?: string;
  /** What the card has to say about it, such as that Puffin could not look at the remote. */
  note?: string;
}

/** Where a copy stands from now on. */
export interface Stands {
  repositoryId: string;
  branch: string;
  /** The commit of the remote that it is on, when the branch of the user does not have it. */
  onRemote?: string;
  /** That is the default branch of the user, from where their own `git pull` gets it. */
  isAsPulled?: boolean;
  /** Back on the pull request that the chat began on, whose branch the user does not have here. */
  onPull?: ChatRepository['onPull'];
  /** The remote could not be reached, so there can be newer commits. */
  asKnown?: boolean;
}

export interface PullNow {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  /** The remote of the user that has its branch. */
  remote: string;
}
export type PullOf = (repositoryId: string, branch: string, url: string | undefined, first: string | undefined) => Promise<PullNow | null>;
/** As `pullsOf` of a plugin, and undefined when there is none to ask. */
export type PullsOf = (repositoryId: string, remote: string, branches: string[]) => Promise<BranchPulls[] | null | undefined>;

export interface Unsaid {
  repositoryId: string;
  notes: string[];
  paths: Left[];
}

export interface Finished {
  /** Only those that differ from the user's. `message` is that of the agent's own commit, when it made one for all of it. */
  repositories: (Pick<ChangedRepository, 'repositoryId' | 'files' | 'clashes' | 'gaps' | 'skippedHooks' | 'notes'> & { message: string | null })[];
  /** False when nothing changed since the last time. */
  isNew: boolean;
  /** Every copy is as the tests of the open result left it, on the same base. So nothing changed since, and what differs from that result the tests wrote. */
  isAsTested?: boolean;
  /** What changed in this turn in the copies that the chat may only read. It is not in the result. */
  leftOut: { repositoryId: string; paths: string[] }[];
  /** What was in the copies before the agent began and is not in the result, with the notes about it, as far as the chat never said it. Call `markSaid` once it did. */
  unsaid?: Unsaid[];
  /** Branches in the copies that got commits in this turn, which are not in the result. The user's own did not change. */
  branches: { repositoryId: string; names: string[] }[];
  /** The new `worktree.kept` of each copy. */
  kept: { repositoryId: string; kept: Worktree['kept'] }[];
}
