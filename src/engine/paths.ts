import { lstatSync, readlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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
  if (!lstatSync(here, { throwIfNoEntry: false })?.isSymbolicLink()) return here;
  if (links > 40) return sep; // A circle leads nowhere, so not into the project either.
  return realPath(resolve(dirname(here), readlinkSync(here)), links + 1);
}
