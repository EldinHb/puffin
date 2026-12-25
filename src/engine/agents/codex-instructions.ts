import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { isInside } from '../paths.ts';
import type { TurnInput, TurnRepository } from './agent.ts';

// Codex reads the AGENTS.md of a project only together with its settings, hooks and rules, and those
// may not count here. So Puffin reads these files the way Codex does, and passes them on. Antigravity
// only misses those that git ignores.

/** What Codex reads itself, unless the user set another number. */
const MOST = 32 * 1024;

interface Options {
  /** Other names that the user set, for when a folder has no AGENTS.md. */
  names?: string[];
  most?: number;
  /** Only the files that a copy does not have, for an agent that reads the others itself in the folder where it starts. */
  isOnlyLeftOut?: boolean;
}

/** From the top of the repository down to the folder, one file for each folder. */
export function projectInstructions({ folder, repository, origin }: Pick<TurnRepository, 'folder' | 'repository' | 'origin'>, { names = [], most = MOST, isOnlyLeftOut = false }: Options = {}): string {
  const top = repository && isInside(repository, folder) ? repository : folder;
  const folders = [folder];
  while (folders[0] !== top) folders.unshift(dirname(folders[0]!));
  const ownTop = join(origin, relative(folder, top));
  let left = most;
  const found = folders.flatMap((from) => {
    // A personal file that git ignores is only in the user's own folder, not in a copy.
    const own = join(origin, relative(folder, from));
    for (const name of ['AGENTS.override.md', 'AGENTS.md', ...names]) {
      const here = read(top, join(from, name));
      if (here !== null && isOnlyLeftOut) continue;
      const text = here ?? (own === from ? null : read(ownTop, join(own, name)));
      if (!text?.trim() || left <= 0) continue;
      const part = Buffer.from(text).subarray(0, left).toString('utf8');
      left -= Buffer.byteLength(text);
      return [`# ${name} in ${from}\n\n${part.trim()}`];
    }
    return [];
  });
  return found.join('\n\n');
}

/** Null when it is not there, or is a link to something outside the project. */
function read(top: string, path: string): string | null {
  try {
    const real = realpathSync.native(path);
    return isInside(realpathSync.native(top), real) && statSync(real).isFile() ? readFileSync(real, 'utf8') : null;
  } catch {
    return null;
  }
}

const ofUser = ({ folder, repository, origin }: TurnRepository) => ({ folder: origin, origin, repository: repository && join(origin, relative(folder, repository)) });

/** Everything that the agent has to know beside the user's message. */
export function instructionsFor({ about, notes, repositories, isAlone }: Pick<TurnInput, 'about' | 'notes' | 'repositories' | 'isAlone'>, rules: string, options?: Options): string {
  // Others can have written what is in the copy then, so only those in the user's own folder count.
  const files = (isAlone ? repositories.map(ofUser) : repositories).map((one, index) => projectInstructions(one, { ...options, isOnlyLeftOut: options?.isOnlyLeftOut && index === 0 })).filter(Boolean);
  const title = repositories.length > 1 ? '# The instructions of the projects\n\nThose of a project count only for the work in its folder.' : '# The instructions of the project';
  return [rules, about, notes && `# How the repositories fit together, in the user's words\n\n${notes}`, files.length ? `${title}\n\n${files.join('\n\n')}` : null].filter(Boolean).join('\n\n');
}
