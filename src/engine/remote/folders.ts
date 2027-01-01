import { mkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { disk } from '../../platform/index.ts';
import { ProblemError, type Folders } from '../../protocol/index.ts';
import { explained } from '../../system/problems.ts';

// The folders of this computer, for a device that has no dialog of its own to choose one.

/** The system can hold a program until the user answers its question at the screen, and nobody may be there. In milliseconds. */
const LONGEST = 10_000;

/** What is still being looked at, by its path. Asking again waits for the same, because each one that hangs holds a thread of Node, which has four. */
const looking = new Map<string, Promise<Folders>>();

export async function listFolders(given: string | null): Promise<Folders> {
  const path = whole(given ?? homedir());
  const known = looking.get(path) ?? look(path).catch((error: unknown) => { throw explained(error); }).finally(() => looking.delete(path));
  looking.set(path, known);
  return inTime(known, path);
}

export async function makeFolder(folder: string, name: string): Promise<{ path: string }> {
  const path = join(whole(folder), name);
  await inTime(mkdir(path), folder).catch((error: unknown) => {
    throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new ProblemError('invalid', `There is already something with the name “${name}” here.`, 'Choose another name.') : explained(error);
  });
  return { path };
}

function whole(path: string): string {
  if (!isAbsolute(path) || path.includes('\0')) throw new ProblemError('invalid', 'This is not a whole path.');
  return resolve(path);
}

async function look(path: string): Promise<Folders> {
  const entries = (await readdir(path, { withFileTypes: true })).filter(({ name }) => !name.startsWith('.'));
  const isHome = path === homedir();
  const found = await Promise.all(
    entries.map(async (entry) => {
      const place = join(path, entry.name);
      // Behind a link can be anything, also nothing.
      if (!entry.isDirectory() && !(entry.isSymbolicLink() && (await stat(place).catch(() => null))?.isDirectory())) return [];
      // Only to look for a repository in there, nobody is asked at the screen.
      const isRepository = !(isHome && disk.asksFirst.includes(entry.name)) && (await stat(join(place, '.git')).then(() => true, () => false));
      return [{ name: entry.name, path: place, isRepository }];
    }),
  );
  const parent = dirname(path);
  return { path, parent: parent === path ? null : parent, folders: found.flat().sort((one, other) => one.name.localeCompare(other.name, undefined, { numeric: true, sensitivity: 'base' })) };
}

async function inTime<T>(work: Promise<T>, path: string): Promise<T> {
  const over = new AbortController();
  const late = sleep(LONGEST, null, { signal: over.signal }).then(() => {
    throw new ProblemError('no-access', `${path} does not open.`, 'The computer may be asking at its screen whether Puffin may look in there. Answer that, or choose another folder.');
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    over.abort();
    late.catch(() => {});
    work.catch(() => {});
  }
}
