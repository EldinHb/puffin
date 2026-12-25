import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { ProblemError } from '../protocol/index.ts';

/** Where something of a place really is. It may not exist yet, but its folder does. A link at its end is not followed. */
export async function locate(folder: string, path: string): Promise<{ full: string; path: string }> {
  const parts = path.split('/');
  if (path.includes('\0') || parts.some((part) => part === '' || part === '.' || part === '..')) throw new ProblemError('invalid', `“${path}” is not a path in this folder.`);
  const wanted = join(folder, ...parts);
  const full = join(await realpath(dirname(wanted)), basename(wanted));
  return { full, path: checked(folder, full, path) };
}

/** The same for what is there, at the end of all links. */
export async function locateContent(folder: string, path: string): Promise<{ full: string; path: string }> {
  if (path === '') return { full: folder, path: '' };
  const { full } = await locate(folder, path);
  const real = (await lstat(full)).isSymbolicLink() ? await realpath(full) : full;
  return { full: real, path: checked(folder, real, path) };
}

function checked(folder: string, full: string, path: string): string {
  const inside = relative(folder, full).split(sep);
  if (inside[0] === '..' || inside[0] === '') throw new ProblemError('no-access', `${path} leads out of this folder.`, 'Open it in another program.');
  if (inside.some((part) => part.toLowerCase() === '.git')) throw new ProblemError('no-access', 'This is where git keeps its own files.');
  return inside.join('/');
}

export const isMissing = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** What the system said, for a person. */
export function inWords(error: unknown, path: string): unknown {
  const { code } = error as NodeJS.ErrnoException;
  if (isMissing(error)) return new ProblemError('not-found', `${path} is not there any more.`);
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return new ProblemError('no-access', `The system does not let Puffin do this with ${path}. Nothing was changed.`);
  if (code === 'ENOSPC' || code === 'EDQUOT') return new ProblemError('disk-full', 'The disk is full. Nothing was changed.', 'Make some room and try again.');
  if (code === 'EEXIST' || code === 'ENOTEMPTY') return new ProblemError('invalid', `${path} is there already.`, 'Choose another name.');
  if (code === 'EISDIR') return new ProblemError('invalid', `${path} is a folder now. Nothing was changed.`, 'Give that folder another name first, or copy your text to another file.');
  if (code === 'ENAMETOOLONG' || code === 'EILSEQ') return new ProblemError('invalid', `The disk does not take the name ${path}.`, 'Choose another name.');
  if (code === 'EXDEV') return new ProblemError('invalid', 'This would go to another disk. Nothing was changed.', 'Move it in the Finder or a terminal.');
  if (code === 'EINVAL') return new ProblemError('invalid', `${path} cannot go there. Nothing was changed.`);
  return error;
}
