import type { Host } from '../plugin-api/index.ts';

export interface Changed {
  path: string;
  /** Where it was, when it was renamed. */
  from: string | null;
  /** What `git status` says about the index and about the file, or "u" for both in a conflict, or "?" for a new file. A dot is no change. */
  index: string;
  file: string;
  /** The number that git gave to what is staged. Null for a new file and in a conflict. */
  staged: string | null;
}

export interface Status {
  changed: Changed[];
  /** With a `/` at the end for all of a folder. */
  ignored: string[];
}

/** Against the last commit, with paths from the top of the repository. */
export async function statusOf(host: Pick<Host, 'git'>, top: string, { ignored = false, within, signal }: { ignored?: boolean; /** Only this folder, with a `/` at the end. */ within?: string; signal?: AbortSignal } = {}): Promise<Status> {
  const args = ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=dirty', '--find-renames', ...(ignored ? ['--ignored=matching'] : []), ...(within ? ['--', `:(literal)${within}`] : [])];
  const parts = (await host.git(top, args, { looksAtFiles: true, signal })).split('\0');
  const status: Status = { changed: [], ignored: [] };
  for (let at = 0; at < parts.length; at++) {
    const part = parts[at]!;
    const kind = part[0];
    if (kind === '?') status.changed.push({ path: part.slice(2), from: null, index: '?', file: '?', staged: null });
    if (kind === '!') status.ignored.push(part.slice(2));
    // The path is the last field, and can have spaces.
    const fields = { 1: 8, 2: 9, u: 10 }[kind ?? ''];
    if (!fields) continue;
    const words = part.split(' ');
    const [index, file] = kind === 'u' ? ['u', 'u'] : [words[1]![0]!, words[1]![1]!];
    status.changed.push({ path: words.slice(fields).join(' '), from: kind === '2' ? parts[++at]! : null, index, file, staged: kind === 'u' ? null : words[7]! });
  }
  return status;
}
