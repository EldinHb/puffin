import { realpathSync } from 'node:fs';
import { basename, isAbsolute, normalize } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ProblemError, toProblem, type Brought, type Params, type Repository } from '../protocol/index.ts';
import type { Always } from './agents/agent.ts';
import { GitError, hasCommits, repositoryOf } from './git.ts';
import { checkFolder, readSettings, whatFolderBrings, type ProjectSettings } from './folder.ts';
import { logFault } from './log.ts';
import { newId, type Store } from './store.ts';
import { explained } from '../system/problems.ts';

/** The same folder always gives the same repository. */
export async function openRepository(store: Store, folder: string): Promise<Repository> {
  const path = existingFolder(folder);
  const known = store.repositoryAt(path);
  if (known) return known;
  const repository: Repository = {
    id: newId(),
    name: basename(path) || path,
    folder: path,
    trustedAt: null,
    brings: await whatFolderBrings(path),
    noCheckpoints: null,
    noWorktrees: null,
    addresses: [],
    allowed: [],
    sandbox: false,
    setup: null,
    test: null,
    copies: [],
  };
  const added = store.repositoryAt(path); // Someone may have opened it at the same moment.
  if (added) return added;
  store.putRepository(repository);
  // The window needs to know at once whether it can stand beside others.
  await findRepository(store, repository).catch((error: unknown) => {
    if (!(error instanceof GitError)) logFault('looking for a repository', error);
  });
  return store.repository(repository.id)!;
}

export function repository(store: Store, id: string): Repository {
  const found = store.repository(id);
  if (!found) throw new ProblemError('not-found', 'Puffin does not know this repository any more.');
  return found;
}

/** Only for what the user saw: when the folder brings something else by now, they look again. */
export async function trustRepository(store: Store, repositoryId: string, seen: Brought[]) {
  const { folder } = repository(store, repositoryId);
  checkFolder(folder, 'trust it');
  // First the content and then the look at the files: a change in between shows up in the look.
  const settings = readSettings(folder);
  const brings = await whatFolderBrings(folder);
  const now = repository(store, repositoryId);
  if (!isDeepStrictEqual(brings, seen)) {
    store.putRepository({ ...now, brings });
    throw new ProblemError('folder-changed', 'The folder changed while you were looking.', 'Look at what it brings now, and decide again.');
  }
  store.write(() => {
    store.setTrust(repositoryId, settings.digest);
    store.putRepository({ ...now, brings, trustedAt: Date.now() });
  });
}

/** Its Claude settings, as the user trusted them. When they changed, the user is asked again. */
export function trustedSettings(store: Store, repository: Repository): ProjectSettings {
  if (repository.trustedAt !== null) {
    const settings = readSettings(repository.folder);
    if (settings.digest === store.trust(repository.id)) return settings;
    store.putRepository({ ...repository, trustedAt: null });
    void refreshUntrusted(store).catch((error: unknown) => logFault('looking at a folder', error));
    throw new ProblemError('not-trusted', `The settings for agents or the MCP servers of ${repository.name} changed, or Puffin uses more of them now.`, 'Look at what the folder brings, and trust it again.');
  }
  throw new ProblemError('not-trusted', `You have not said yet whether you trust ${repository.name}.`, 'Look at what the folder brings, and trust it first.');
}

/** The same without asking anything: none when they are not trusted, or not any more. */
export function settingsIfTrusted(store: Store, repository: Repository): string[] {
  if (repository.trustedAt === null) return [];
  try {
    const { texts, digest } = readSettings(repository.folder);
    return digest === store.trust(repository.id) ? texts : [];
  } catch {
    return []; // Its folder is gone, or it cannot be read. Nothing starts there either.
  }
}

export function updateRepository(store: Store, { repositoryId, copies, ...given }: Params<'updateRepository'>) {
  const now = repository(store, repositoryId);
  const paths = copies?.map((path) => normalize(path));
  for (const path of paths ?? []) {
    if (isAbsolute(path) || path === '.' || /^(\.\.|\.git)(\/|$)/i.test(path)) throw new ProblemError('invalid', `“${path}” is not a file inside the folder.`, 'Give the path from the folder, such as .env.');
  }
  store.putRepository({ ...now, ...given, copies: paths ? [...new Set(paths)] : now.copies });
}

export function allowAddress(store: Store, repositoryId: string, address: string) {
  const now = repository(store, repositoryId);
  if (now.addresses.some((one) => one.address === address)) return;
  store.putRepository({ ...now, addresses: [...now.addresses, { address, allowedAt: Date.now() }] });
}

export function allowAlways(store: Store, repositoryId: string, agentId: string, { rule, rules }: Pick<Always, 'rule' | 'rules'>, chatId?: string) {
  const now = repository(store, repositoryId);
  if (now.allowed.some((one) => one.agentId === agentId && one.chatId === chatId && isDeepStrictEqual(one.rules, rules))) return;
  store.putRepository({ ...now, allowed: [...now.allowed, { id: newId(), agentId, rule, rules, allowedAt: Date.now(), ...(chatId && { chatId }) }] });
}

/** What was only for a chat goes with it. When it comes back, Puffin asks again. */
export function forgetAllowedIn(store: Store, chatId: string) {
  for (const one of store.repositories()) if (one.allowed.some((rule) => rule.chatId === chatId)) store.putRepository({ ...one, allowed: one.allowed.filter((rule) => rule.chatId !== chatId) });
}

export function forgetAllowed(store: Store, repositoryId: string, id: string) {
  const now = repository(store, repositoryId);
  store.putRepository({ ...now, allowed: now.allowed.filter((one) => one.id !== id) });
}

export function forgetAddress(store: Store, repositoryId: string, address: string) {
  const now = repository(store, repositoryId);
  store.putRepository({ ...now, addresses: now.addresses.filter((one) => one.address !== address) });
}

/** What the folders bring may have changed while the engine was not running. */
export async function refreshUntrusted(store: Store) {
  for (const repository of store.repositories()) {
    if (repository.trustedAt !== null) continue;
    let brings: Brought[];
    try {
      checkFolder(repository.folder);
      brings = await whatFolderBrings(repository.folder);
    } catch (error) {
      if (!(error instanceof ProblemError)) logFault('looking at a folder', error);
      continue; // One folder that cannot be read does not keep the engine from starting.
    }
    const now = store.isOpen ? store.repository(repository.id) : undefined;
    if (now?.trustedAt === null && !isDeepStrictEqual(brings, now.brings)) store.putRepository({ ...now, brings });
  }
}

/** The git repository of a folder, or null when there is none. Lets the window know when that changed. */
export async function findRepository(store: Store, repository: Repository): Promise<string | null> {
  try {
    const top = await repositoryOf(repository.folder);
    note(store, repository.id, null, (await hasCommits(top)) ? null : NO_COMMITS);
    return top;
  } catch (error) {
    const problem = toProblem(explained(error));
    if (problem.code !== 'no-git') throw error;
    note(store, repository.id, problem, problem);
    return null;
  }
}

const NO_COMMITS = {
  code: 'no-commits' as const,
  message: 'This repository has no commit yet, so there is nothing to copy. Agents work in the folder itself.',
  fix: 'Make a first commit. New chats then get a copy of their own.',
};

function note(store: Store, id: string, noCheckpoints: Repository['noCheckpoints'], noWorktrees: Repository['noWorktrees']) {
  const repository = store.isOpen ? store.repository(id) : undefined;
  if (repository && (repository.noCheckpoints?.message !== noCheckpoints?.message || repository.noWorktrees?.message !== noWorktrees?.message)) {
    store.putRepository({ ...repository, noCheckpoints, noWorktrees });
  }
}

function existingFolder(folder: string): string {
  if (!isAbsolute(folder)) throw new ProblemError('folder-missing', `There is no folder at ${folder}.`, 'Choose another folder.');
  let path = folder;
  try {
    path = realpathSync.native(folder);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new ProblemError('folder-missing', `There is no folder at ${folder}.`, 'Choose another folder.');
    if (code !== 'EACCES' && code !== 'EPERM') throw error;
  }
  checkFolder(path);
  return path;
}
