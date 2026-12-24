import type { Accepted } from './copies.ts';
import type { Take } from './take.ts';

/** Gives a copy these files, on its own branch at `head`. */
export interface Put {
  repositoryId: string;
  /** The top of the copy. */
  top: string;
  branch: string;
  head: string;
  tree: string;
}

/** What the engine is changing. Written down first, so that the next engine can finish it. */
export type Job =
  /** An Accept. Its id is that of the result. First all takes, then all puts. */
  | { kind: 'accept'; id: string; chatId: string; takes: (Take & { newer: number })[]; puts: Put[]; /** What an earlier try finished. */ done?: Accepted[] }
  | { kind: 'put'; id: string; chatId: string; puts: Put[] }
  /** The copy of a chat that is gone. */
  | { kind: 'remove'; id: string; repository: string; top: string; branch: string };
