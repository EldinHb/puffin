import { readFile } from 'node:fs/promises';
import { folded, isInside, realPath } from '../paths.ts';
import { changesIn } from '../risks.ts';

/** What an agent gets with a message besides the words, so that it sees it without opening a file. */
export type GivenFile = SeenFile | { kind: 'text'; label: string; text: string };

interface SeenFile {
  kind: 'image' | 'video';
  path: string;
  /** Such as `image/png`. */
  type: string;
  /** For the agent, before it. */
  label: string;
}

/** The files that the user gave to the agent of this chat. They are copies outside the project, only to read. */
export interface GivenFiles {
  folder: string;
  /** Those of all chats. The others are not for this agent. */
  all: string;
  /** What belongs to the files that this text names. */
  namedIn(text: string): Promise<GivenFile[]>;
}

type Places = Pick<GivenFiles, 'folder' | 'all'>;

const NOT_YOURS = 'These are files that the user gave to other chats. They are not for you.';
const ONLY_COPIES = 'The files that the user gave you are only to read. Copy one to where you need it, and change that.';

export const isGiven = (files: Places | undefined, path: string) => files !== undefined && isInside(files.folder, realPath(path));

/** Why a file cannot be reached, or not be changed. */
export function refusesFile(files: Places | undefined, path: string, isChange: boolean): string | null {
  if (!files || !isInside(files.all, realPath(path))) return null;
  if (!isGiven(files, path)) return NOT_YOURS;
  return isChange ? ONLY_COPIES : null;
}

export function refusesCommand(files: Places | undefined, command: string, cwd: string): string | null {
  if (!files) return null;
  const own = folded(files.folder.slice(files.all.length));
  // With a longer name it is something else, and so it is a chat.
  const isOfOthers = folded(command).split(folded(files.all)).slice(1).some((rest) => !/^[\w-]/.test(rest) && !(rest.startsWith(own) && !/^[\w-]/.test(rest.slice(own.length))));
  if (isOfOthers) return NOT_YOURS;
  return changesIn(command, cwd, files.folder) ? ONLY_COPIES : null;
}

export const inBase64 = async ({ path }: SeenFile) => (await readFile(path)).toString('base64');
