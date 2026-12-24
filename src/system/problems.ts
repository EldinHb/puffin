import { ProblemError, type Problem } from '../protocol/index.ts';

// Turns errors of the system into words for a person. Everything here goes by the error's code:
// its message can hold more than anyone should see.

type SystemError = Error & { code?: string; path?: string; syscall?: string; errcode?: number };

const GIVE_ACCESS =
  'In Finder, choose Get Info and look at Sharing & Permissions. macOS can also hold it back: see System Settings, Privacy & Security, Files & Folders.';

/** The same error, but as a problem a person can solve. Anything else stays as it is. */
export function explained(error: unknown): unknown {
  if (!(error instanceof Error) || error instanceof ProblemError) return error;
  const { code, path, syscall = '', errcode } = error as SystemError;
  if (code === 'ERR_SQLITE_ERROR') return explainedDatabase(error, errcode ?? 0);
  if (code === 'ENOSPC' || code === 'EDQUOT') return diskFull();
  if (!path || syscall.startsWith('spawn')) return error;
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return new ProblemError('no-access', `Puffin does not have permission to use ${path}.`, GIVE_ACCESS);
    case 'EROFS':
      return new ProblemError('no-access', `${path} is on a disk that cannot be written.`, 'Choose a place on another disk.');
    case 'ENOENT':
      return new ProblemError('folder-missing', `${path} is not there.`, 'Put it back, or choose something else.');
    case 'ENOTDIR':
      return new ProblemError('folder-missing', `A part of ${path} is a file, not a folder.`, 'Choose a folder.');
    case 'ENAMETOOLONG':
      return new ProblemError('invalid', `This name is too long: ${path.slice(0, 80)}…`, 'Use a shorter one.');
    default:
      return error;
  }
}

/** The low byte of SQLite's code says what kind it is. */
function explainedDatabase(error: Error, code: number): Error {
  switch (code & 0xff) {
    case 13:
      return diskFull();
    case 8: // cannot be written
    case 14: // cannot be opened
      return new ProblemError('no-access', 'Puffin cannot write in its database.', GIVE_ACCESS);
    case 11:
    case 26:
      return damaged();
    default:
      return error;
  }
}

const diskFull = () => new ProblemError('disk-full', 'The disk is full.', 'Make some room, then try again.');

export const damaged = () =>
  new ProblemError('data-damaged', 'The database with your chats is damaged.', 'Puffin can start fresh. It keeps the damaged file under another name, and saves the chats it can still read.');

/**
 * How the engine says why it could not start: by its exit code, because the app has no connection to
 * it then and a full disk takes no message. The codes start above the ones that programs often use.
 */
const START_PROBLEMS: { exitCode: number; problem: (folder: string) => Problem }[] = [
  { exitCode: 70, problem: () => damaged().problem },
  {
    exitCode: 71,
    problem: () => ({ code: 'data-newer', message: 'Your chats were saved by a newer version of Puffin.', fix: 'Open that version, or install the newest one.' }),
  },
  { exitCode: 72, problem: () => diskFull().problem },
  {
    exitCode: 73,
    problem: (folder) => ({ code: 'no-access', message: `Puffin does not have permission to use its data folder, ${folder}.`, fix: GIVE_ACCESS }),
  },
];

export const exitCodeFor = (error: unknown): number => {
  const problem = explained(error);
  const known = START_PROBLEMS.find((one) => problem instanceof ProblemError && one.problem('').code === problem.problem.code);
  return known?.exitCode ?? 1;
};

export const startProblem = (exitCode: number | null, folder: string): Problem | null =>
  START_PROBLEMS.find((one) => one.exitCode === exitCode)?.problem(folder) ?? null;
