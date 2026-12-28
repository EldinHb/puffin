import type { Accepted } from './copies.ts';
import type { Clash } from './clashes.ts';
import type { About } from './kept.ts';
import type { Take } from './take.ts';

/** Gives a copy these files, on its own branch at `head`. */
export interface Put {
  repositoryId: string;
  /** The top of the copy. */
  top: string;
  branch: string;
  head: string;
  tree: string;
  /** How the copy was when this was decided. What is neither that nor this, someone changed since then. */
  from?: string;
  /** The head is a commit of the user, on which the work goes on. */
  isOnto?: boolean;
  /** What still has to be solved in these files. */
  clashes?: Clash[];
}

/** A copy in a team gets work of the others. */
export interface TeamPut extends Put {
  chatId: string;
  /** Names under which `head` is kept: what the lead had, on which this worker goes on. */
  bases?: string[];
  /** Names under which the copy is kept as it is after this: from here on it is for another task, or has more of the others. */
  states?: string[];
  /** A task of this worker was dropped. This commit is its copy without that, so what differs from it goes to what is kept. */
  dropped?: string;
  /** What was kept for that task, and is not needed any more after this. */
  gone?: string[];
}

/** What a setup command did in a copy. */
export interface SetUp {
  /** When it was done. */
  at: number;
  /** Full paths of what came from the user's folder instead. */
  listed: string[];
}

/** A command that a plugin runs in a copy. */
export interface PluginCommand {
  /** Its name. */
  plugin: string;
  text: string;
  /** The name of the repository, when there is more than one. */
  repository?: string;
}

/** What the engine is changing. Written down first, so that the next engine can finish it. */
export type Job =
  /** An Accept. Its id is that of the result. First all takes, then all puts. */
  | { kind: 'accept'; id: string; chatId: string; takes: (Take & { newer: number; /** For a new branch: the one that it began on. */ base?: string | null; /** What the card says with it. */ about?: string })[]; puts: Put[]; /** By repository, as they are in the commits. */ messages?: Record<string, string>; /** What an earlier try finished. */ done?: Accepted[] }
  | { kind: 'put'; id: string; chatId: string; puts: Put[] }
  /**
   * Work goes between the copies of a team. From the moment that this is stored it only goes forward, and
   * nobody works in these copies before all of it is there. With a task it brings that to the lead, and
   * stays until the task says so too.
   */
  | { kind: 'join'; id: string; taskId?: string; puts: TeamPut[]; isDone?: boolean }
  /** After an Accept: looking a moment later whether something was still saved in what it replaced. */
  | { kind: 'late'; id: string; itemId: string; places: { repositoryId: string; repository: string; branch: string }[] }
  /**
   * After a rewind, its undo, throwing away, Bring back and bringing up to date: the card still has to show what is in
   * the copies now. Stored in one step with the `put`, and with what these change in the chat. Also before a command
   * of a plugin runs in a copy, because nobody knows what that changes.
   */
  | { kind: 'look'; id: string; chatId: string; /** There is nothing to look for, only the put. */ isClean?: true; command?: PluginCommand }
  /** A copy that goes, or that is still being made. */
  | { kind: 'remove'; id: string; top: string; identity: string; about?: Partial<About>; setUp?: SetUp };
