import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ProblemError } from '../protocol/index.ts';
import { git, GitError, lfsStorage, settingsOf } from './git.ts';

// Large files (LFS) are not in the commits themselves: those hold a pointer, and git's own push
// leaves the file behind unless a hook uploads it. Puffin runs no hooks, so it uploads them itself.

export interface LargeFile {
  path: string;
  /** The number of its content, which is also its name on disk. */
  oid: string;
  size: number;
}

const POINTER = /^([0-9a-f]{40,64}) blob \d+\nversion https:\/\/git-lfs\.github\.com\/spec\/v1\n(?:ext-[^\n]*\n)*oid sha256:([0-9a-f]{64})\nsize (\d+)$/gm;
/** By its definition a pointer is smaller. */
const MAX_POINTER = 1024;
const AT_ONCE = 500;
/** Large files take long. Stopping the turn stops it too. */
const UPLOAD_TIME = 2 * 3600_000;

/**
 * Instead of `isOurs`, which sets GIT_DIR. For a remote on this computer git-lfs starts a second
 * program that would take our folder for the remote, and upload nothing without a word.
 */
const BARE_IS_FINE: [string, string][] = [['safe.bareRepository', 'all']];

const refuse = (message: string, fix: string | null = null) => new ProblemError('invalid', message, fix);

/** The large files in these commits, each content once. */
export async function largeFilesIn(repository: string, range: string[]): Promise<LargeFile[]> {
  const paths = new Map<string, string>();
  for (const line of (await git(repository, ['rev-list', '--objects', ...range])).split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0) paths.set(line.slice(0, space), line.slice(space + 1));
  }
  if (!paths.size) return [];
  const sizes = await git(repository, ['cat-file', '--batch-check=%(objecttype) %(objectsize) %(objectname)'], { input: [...paths.keys()].join('\n') });
  const small = sizes.split('\n').flatMap((line) => {
    const [type, size, name] = line.split(' ');
    return type === 'blob' && Number(size) < MAX_POINTER ? [name!] : [];
  });
  if (!small.length) return [];
  const texts = await git(repository, ['cat-file', '--batch'], { input: small.join('\n') });
  const found = new Map<string, LargeFile>();
  for (const [, blob, oid, size] of texts.matchAll(POINTER)) {
    const path = paths.get(blob!);
    if (path !== undefined && !found.has(oid!)) found.set(oid!, { path, oid: oid!, size: Number(size) });
  }
  return [...found.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** Throws when these files cannot go to the same address as the commits. Then nothing should be pushed. */
export async function checkUpload(repository: string, commit: string, url: string, files: LargeFile[]) {
  const why = `This push has ${files.length === 1 ? 'a large file' : `${files.length} large files`} in LFS, such as ${files[0]!.path}.`;
  // Not in the project: without git-lfs, git would take an alias from its settings.
  await git(tmpdir(), ['lfs', 'version']).catch(() => {
    throw refuse(`${why} The program git-lfs, which uploads them, is not installed, and without them others get a repository that does not work.`, 'Install it, for example with `brew install git-lfs`.');
  });
  // The project can name another place for its large files, which the question would not show.
  const pattern = '^(lfs\\.(url|pushurl)|remote\\..*\\.lfs(push)?url)$';
  const own = url.replace(/\/+$/, '');
  const same = [`${own}/info/lfs`, `${own.replace(/\.git$/, '')}.git/info/lfs`, own];
  for (const from of [['--includes'], ['--blob', `${commit}:.lfsconfig`], ['--file', join(repository, '.lfsconfig')]]) {
    const lines = await git(repository, ['config', ...from, '-z', '--get-regexp', pattern]).catch(() => '');
    const other = lines.split('\0').filter(Boolean).map((line) => line.slice(line.indexOf('\n') + 1));
    if (other.some((one) => !same.includes(one.replace(/\/+$/, '')))) {
      throw refuse(`${why} They belong at another address than the commits, and Puffin pushes to one.`, 'Ask the user to push this branch in a terminal.');
    }
  }
  const storage = await storageOf(repository);
  const missing = files.find(({ oid }) => !existsSync(join(storage, 'objects', oid.slice(0, 2), oid.slice(2, 4), oid)));
  if (missing) throw refuse(`${why} The content of ${missing.path} is not on this computer, so Puffin cannot upload it.`, 'Get it with `git lfs fetch --all`, or ask the user to push in a terminal.');
}

/** Uploads them from a folder where only the user's own git settings count. */
export async function uploadLargeFiles(repository: string, folder: string, remote: string, files: LargeFile[], env: Record<string, string>, signal: AbortSignal) {
  // In a file and not in the environment. For a remote on this computer git-lfs starts a second one,
  // which would take this for the storage of the remote, find everything there, and upload nothing.
  await git(folder, ['config', 'lfs.storage', await storageOf(repository)], { isOurs: true });
  await git(folder, ['config', 'lfs.allowincompletepush', 'false'], { isOurs: true });
  for (let start = 0; start < files.length; start += AT_ONCE) {
    const oids = files.slice(start, start + AT_ONCE).map(({ oid }) => oid);
    await git(folder, ['lfs', 'push', '--object-id', remote, ...oids], { env, timeout: UPLOAD_TIME, signal, settings: BARE_IS_FINE }).catch((error: unknown) => {
      throw refuse(`The large files could not be uploaded, so nothing was pushed. ${error instanceof GitError ? error.reason : ''}`.trim());
    });
  }
}

async function storageOf(repository: string) {
  const common = resolve(repository, await git(repository, ['rev-parse', '--git-common-dir']));
  return lfsStorage(repository, common, await settingsOf(repository));
}

export function inWords(bytes: number): string {
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  const unit = Math.min(Math.floor(Math.log10(Math.max(bytes, 1)) / 3), units.length - 1);
  if (unit === 0) return bytes === 1 ? '1 byte' : `${bytes} bytes`;
  return `${Number((bytes / 1000 ** unit).toFixed(1))} ${units[unit]}`;
}
