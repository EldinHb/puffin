import type { ChangedRepository, Chat, FileDiff, Problem, Repository, ResultItem, Turn, Worktree } from '../protocol/index.ts';

/**
 * What happens to the files of a chat that has its own copies. The engine decides when, and keeps the
 * records; one of these does the work, for all repositories of the chat together. A ProblemError
 * reaches the user as it is, and then nothing has changed in any of them.
 */
export interface Copies {
  /** False when this new chat has to work in the folder itself. */
  areFor(chat: Chat, repositories: Repository[]): boolean;
  /** Makes the copy of one repository, beside the ones that are there. */
  create(chat: Chat, repository: Repository): Promise<Worktree>;
  /** Runs a setup or test command in a copy. Rejects when `signal` aborts. */
  run(copy: Worktree, command: string, signal: AbortSignal): Promise<{ hasWorked: boolean; output: string }>;
  /** Keeps what is in the copies after this turn, and puts back what changed where the agent may only read. */
  finish(chat: Chat, turn: Turn): Promise<Finished>;
  /** The file as it was in the repository and as it is in this result. */
  diff(chat: Chat, result: ResultItem, repositoryId: string, path: string): Promise<FileDiff>;
  /** Throws when one of them cannot take it. With a problem it was done in part, and could not be undone. */
  accept(chat: Chat, result: ResultItem): Promise<{ accepted: Accepted[]; problem: Problem | null }>;
  /** Brings newer commits into the copies. Returns the files that clash, as the agent finds them. */
  update(chat: Chat): Promise<string[]>;
  throwAway(chat: Chat, result: ResultItem): Promise<void>;
  bringBack(chat: Chat, result: ResultItem): Promise<void>;
  /** Puts the copies back to how they were before this turn, and keeps how they are now. */
  rewind(chat: Chat, turn: Turn): Promise<void>;
  undoRewind(chat: Chat): Promise<void>;
}

export interface Accepted extends NonNullable<ChangedRepository['accepted']> {
  repositoryId: string;
}

export interface Finished {
  /** Only those that differ from the user's. */
  repositories: Pick<ChangedRepository, 'repositoryId' | 'files' | 'gaps' | 'skippedHooks'>[];
  /** False when nothing changed since the last time. */
  isNew: boolean;
}
