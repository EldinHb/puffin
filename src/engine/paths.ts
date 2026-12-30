import { lstatSync, readlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * A text with its names as a Mac's disk tells them apart: not by capitals, nor by the way a letter with a mark is
 * written. For what refuses a command that names a place: more alike than the disk finds them only refuses more.
 */
export const folded = (text: string) => text.normalize('NFD').toUpperCase().toLowerCase();

/** True for the folder itself too. The disk does not tell capitals apart. */
export function isInside(folder: string, path: string): boolean {
  const inside = relative(folder.toLowerCase(), path.toLowerCase());
  return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** The real place of a file that may not exist yet. Also follows a link to something that is not there. */
export function realPath(path: string, links = 0): string {
  const parent = dirname(path);
  if (parent === path) return path;
  const here = join(realPath(parent, links), basename(path));
  if (!isLink(here)) return here;
  if (links > 40) return sep; // A circle leads nowhere, so not into the project either.
  return realPath(resolve(dirname(here), readlinkSync(here)), links + 1);
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  } catch (error) {
    // Below a file there is nothing. In a linked worktree `.git` is one.
    // Nor at a name that is too long: a text in a command can look like a path.
    if (['ENOTDIR', 'ENAMETOOLONG'].includes((error as NodeJS.ErrnoException).code!)) return false;
    throw error;
  }
}
