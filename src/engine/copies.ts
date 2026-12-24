import type { Chat, FileDiff, Project, ResultItem, Turn, Worktree } from '../protocol/index.ts';

/**
 * What happens to the files of a chat that has its own copy of the project. The engine decides when,
 * and keeps the records; one of these does the work. A ProblemError reaches the user as it is, and
 * then nothing has changed.
 */
export interface Copies {
  /** Null when the chat has to work in the project's folder itself. */
  create(project: Project, chat: Chat): Promise<Worktree | null>;
  /** Runs the project's setup or test command in the copy. Rejects when `signal` aborts. */
  run(copy: Worktree, command: string, signal: AbortSignal): Promise<{ hasWorked: boolean; output: string }>;
  /** Keeps what is in the copy after this turn. Null when that is no different from the project. */
  finish(chat: Chat, turn: Turn): Promise<Finished | null>;
  /** The file as it was in the project and as it is in this result. */
  diff(chat: Chat, result: ResultItem, path: string): Promise<FileDiff>;
  accept(project: Project, chat: Chat, result: ResultItem): Promise<NonNullable<ResultItem['accepted']>>;
  /** Brings newer commits of the project into the copy. Returns the files that clash. */
  update(project: Project, chat: Chat): Promise<string[]>;
  throwAway(chat: Chat, result: ResultItem): Promise<void>;
  bringBack(chat: Chat, result: ResultItem): Promise<void>;
  /** Puts the copy back to how it was before this turn, and keeps how it is now. */
  rewind(chat: Chat, turn: Turn): Promise<void>;
  undoRewind(chat: Chat): Promise<void>;
}

export interface Finished extends Pick<ResultItem, 'files' | 'gaps'> {
  /** False when nothing changed since the last time. */
  isNew: boolean;
}
