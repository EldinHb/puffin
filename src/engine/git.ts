import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { ProblemError, type ResultItem } from '../protocol/index.ts';

const run = promisify(execFile);
const REFS = 'refs/puffin/checkpoints';
const IDENTITY = { GIT_AUTHOR_NAME: 'Puffin', GIT_AUTHOR_EMAIL: 'puffin@localhost', GIT_COMMITTER_NAME: 'Puffin', GIT_COMMITTER_EMAIL: 'puffin@localhost' };

export async function git(folder: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  // A GIT_DIR or GIT_INDEX_FILE from outside would point every command at the wrong place.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const { stdout } = await run('git', args, {
    cwd: folder,
    env: { ...clean, GIT_OPTIONAL_LOCKS: '0', ...IDENTITY, ...env },
    maxBuffer: 256 * 1024 * 1024,
  });
  return stdout.trimEnd();
}

/** The top of the worktree this folder is in. Throws a "no-git" problem when there is none. */
export async function repositoryOf(folder: string): Promise<string> {
  try {
    return await git(folder, ['rev-parse', '--show-toplevel']);
  } catch {
    throw new ProblemError(
      'no-git',
      'This folder is not in a git repository, so Puffin cannot keep checkpoints.',
      'Run `git init` in the folder to get them.',
    );
  }
}

/**
 * All files as they are now, staged or not, as a git tree. It works with a copy of the index, so
 * the user's files, index and branch stay exactly as they are. Ignored files are left out.
 */
export async function treeOf(repository: string): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), 'puffin-index-'));
  try {
    const index = join(scratch, 'index');
    const current = resolve(repository, await git(repository, ['rev-parse', '--git-path', 'index']));
    await copyFile(current, index).catch(() => {}); // A new repository has no index yet.
    const env = { GIT_INDEX_FILE: index };
    await git(repository, ['add', '--all'], env);
    return await git(repository, ['write-tree'], env);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Keeps a tree as a hidden commit, which no branch or tag shows. Returns the commit. */
export async function saveCheckpoint(repository: string, id: string, tree: string): Promise<string> {
  const parent = await git(repository, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '');
  const commit = await git(repository, ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', 'Puffin checkpoint']);
  await git(repository, ['update-ref', `${REFS}/${id}`, commit]);
  return commit;
}

export async function deleteCheckpoint(repository: string, id: string) {
  await git(repository, ['update-ref', '-d', `${REFS}/${id}`]);
}

/** What changed between two trees, with paths as seen from the folder. */
export async function changedFiles(repository: string, folder: string, before: string, after: string): Promise<ResultItem['files']> {
  if (before === after) return [];
  const output = await git(repository, ['diff-tree', '-r', '-z', '--numstat', '--no-renames', before, after]);
  return output
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [added, removed, ...path] = line.split('\t');
      // Git shows "-" for the lines of a binary file.
      return { path: relative(folder, join(repository, path.join('\t'))), added: Number(added) || 0, removed: Number(removed) || 0 };
    });
}
