import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { visible, type Finding } from '../protocol/index.ts';

// Reads the files of a plugin and knows them by their hash. The engine does when it looks at one, and the app
// again before it shows a panel of it.

export const MOST_FILES = 2000;
export const MOST_BYTES = 20 * 1024 * 1024;
const MOST_DEEP = 20;
/** Of git and of the Finder. They are no part of a plugin. */
export const LEFT_OUT = new Set(['.git', '.DS_Store']);

/** All files of a plugin, from a folder or from a commit. */
export interface PluginFiles {
  /** By path, with what is in them. */
  files: Map<string, Buffer>;
  /** Why it stopped reading. Then `files` is only a part. */
  fault: Finding | null;
}

/** How it begins when the system did not let it, whatever is in there. */
export const NOT_READ = 'Puffin could not read all of this folder';

/** Says what is wrong with the path of a file or folder. `seen` has those before it. */
export function pathFault(path: string, seen: Map<string, string>): string | null {
  const names = path.split('/');
  if (names.length > MOST_DEEP + 1) return `Folders can be ${MOST_DEEP} deep at most.`;
  if (seen.size > MOST_FILES * 3) return `A plugin can have ${MOST_FILES * 3} files and folders at most.`;
  for (let end = 1; end <= names.length; end++) {
    const name = names[end - 1]!;
    if (!isPlain(name) || name.includes('\\') || ['', '.', '..'].includes(name)) return 'This name has characters in it that cannot be seen or that cause trouble.';
    const at = names.slice(0, end).join('/');
    // A Mac sees "A" and "a" as one file, and an accent in two ways.
    const key = at.normalize('NFC').toLowerCase();
    const known = seen.get(key);
    if (known !== undefined && known !== at) return 'Another file has the same name, but for its capitals or accents.';
    seen.set(key, at);
  }
  return null;
}

/** `leftOut` has files and folders that are no part of it, as paths from `top` in NFC. */
export async function readFolder(top: string, leftOut: ReadonlySet<string> = new Set()): Promise<PluginFiles> {
  const files = new Map<string, Buffer>();
  let bytes = 0;
  let fault: Finding | null = null;
  const seen = new Map<string, string>();
  const stop = (where: string, message: string) => {
    fault = { level: 'error', where, message };
    return false;
  };
  const read = async (path: string): Promise<boolean> => {
    for (const name of (await readdir(join(top, path))).sort()) {
      if (LEFT_OUT.has(name)) continue;
      const at = path ? `${path}/${name}` : name;
      if (leftOut.has(at.normalize('NFC'))) continue;
      const wrong = pathFault(at, seen);
      if (wrong) return stop(shown(at), wrong);
      const about = await lstat(join(top, at));
      if (about.isDirectory()) {
        if (!(await read(at))) return false;
        continue;
      }
      if (!about.isFile()) return stop(shown(at), about.isSymbolicLink() ? 'This is a link. A plugin can only have files of its own.' : 'This is no ordinary file.');
      if (files.size >= MOST_FILES) return stop(shown(at), `A plugin can have ${MOST_FILES} files at most.`);
      // Not a link that took its place just now, and not more than is allowed when it grows.
      const file = await open(join(top, at), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const now = await file.stat();
        if (!now.isFile()) return stop(shown(at), 'This is no ordinary file.');
        if (bytes + now.size > MOST_BYTES) return stop(shown(at), `A plugin can be ${MOST_BYTES / 1024 / 1024} MB at most.`);
        const text = Buffer.alloc(now.size);
        let length = 0;
        while (length < now.size) {
          const { bytesRead } = await file.read(text, length, now.size - length, length);
          if (!bytesRead) break;
          length += bytesRead;
        }
        bytes += length;
        files.set(at, text.subarray(0, length));
      } finally {
        await file.close();
      }
    }
    return true;
  };
  try {
    // Someone who chose a wrong folder does not have all of it read.
    if ((await readdir(top)).includes('plugin.json')) await read('');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    stop('', code === 'ENOENT' || code === 'ENOTDIR' ? 'There is no such folder.' : `${NOT_READ} (${code ?? 'unknown'}).`);
  }
  return { files, fault };
}

/** On one line, and nothing in it that cannot be seen. */
export const isPlain = (name: string) => visible(name) === name && !/[\n\t]/.test(name);

export const shown = (path: string) => visible(path).slice(0, 200);

export function hashOf(files: Map<string, Buffer>): string {
  const all = createHash('sha256');
  for (const path of [...files.keys()].sort()) all.update(JSON.stringify([path, createHash('sha256').update(files.get(path)!).digest('hex')]));
  return all.digest('hex');
}
