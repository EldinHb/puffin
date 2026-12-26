import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ProblemError, visible, type Finding } from '../protocol/index.ts';
import { git, GitError } from './git.ts';
import { LEFT_OUT, MOST_BYTES, MOST_FILES, pathFault, shown, type PluginFiles } from '../system/plugin-files.ts';
import { signIn, withoutPassword } from './push.ts';

// Gets one commit of a plugin from an address that the user gave. No file of it is written out, so no
// filter, link or hook in it can do something. The user's own git signs in, and Puffin never sees with what.

const LONGEST = 120_000;
/** On the disk, while it comes in. A commit is packed, and a plugin is small. */
const MOST_ON_DISK = 100 * 1024 * 1024;
const MOST_LIST = 4 * 1024 * 1024;

export interface PluginSource {
  address: string;
  /** Null for the main one of that place. */
  branch: string | null;
  /** In use now, or null. */
  commit: string | null;
}
/** `place` is a folder of Puffin that agents cannot reach. */
export type FetchPlugin = (source: PluginSource, place: string) => Promise<PluginFiles & { commit: string }>;

const HOST = '[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?';
const USER = '[a-zA-Z0-9_][\\w.-]*';
const HTTPS = new RegExp(`^https://(${HOST})(:\\d{1,5})?/(.+)$`, 'i');
const SSH = new RegExp(`^ssh://(${USER}@)?(${HOST})(:\\d{1,5})?/(.+)$`, 'i');
const SHORT = new RegExp(`^(${USER}@)(${HOST}):(?!:)(.+)$`);

/** The address as Puffin uses it. Refuses all that is not plainly one of these three forms. */
export function gitAddress(text: string): string {
  const refuse = (message: string) => new ProblemError('invalid', message, 'Give an address such as https://github.com/owner/plugin or git@github.com:owner/plugin.');
  if (/^https?:\/\/[^/]*@/i.test(text) || /^ssh:\/\/[^/@]*:[^/]*@/i.test(text)) throw refuse('An address with a name or password in it would be kept and shown. Your own git signs in by itself.');
  if (visible(text) !== text || /[\s\\?#]/.test(text)) throw refuse('This address has characters in it that do not belong there.');
  const [, httpsHost, httpsPort = '', httpsPath] = HTTPS.exec(text) ?? [];
  const [, sshUser = '', sshHost, sshPort = '', sshPath] = SSH.exec(text) ?? [];
  const [, user, host, path] = SHORT.exec(text) ?? [];
  const place = httpsPath ?? sshPath ?? path;
  if (!place) throw refuse('Puffin gets plugins from https and ssh addresses, and from folders on this computer.');
  if (place.startsWith('-') || place.split('/').some((name) => name === '..' || name === '.')) throw refuse('This address has characters in it that do not belong there.');
  if (httpsHost) return `https://${httpsHost.toLowerCase()}${httpsPort === ':443' ? '' : httpsPort}/${place}`;
  if (sshHost) return `ssh://${sshUser}${sshHost.toLowerCase()}${sshPort === ':22' ? '' : sshPort}/${place}`;
  return `${user}${host!.toLowerCase()}:${place}`;
}

/** Two ways to write one address, with or without what git lets you leave out. */
export const isSameAddress = (one: string, other: string) => plain(one) === plain(other);
const plain = (address: string) => address.replace(/\/+$/, '').replace(/\.git$/i, '');

/** `protocols` is only for tests, where nothing leaves the computer. */
export async function fetchPlugin({ address, branch }: Pick<PluginSource, 'address' | 'branch'>, place: string, protocols = 'https:ssh'): Promise<PluginFiles & { commit: string }> {
  const folder = await mkdtemp(join(place, '.look-'));
  try {
    await git(folder, ['init', '--quiet', '--bare', '--template=', folder]);
    const remote = `puffin-${randomUUID()}`;
    await git(folder, ['config', `remote.${remote}.url`, address], { isOurs: true });
    // The user's own settings can send it elsewhere. What is shown has to be where it comes from.
    const real = await git(folder, ['remote', 'get-url', remote], { isOurs: true });
    if (real !== address) {
      throw new ProblemError('invalid', `Your git settings (insteadOf) replace this address with ${shown(withoutPassword(real))}, so Puffin would show another place than where the plugin comes from.`, 'Give that address itself, without a name or password in it.');
    }
    const from = branch === null ? 'HEAD' : `refs/heads/${branch}`;
    if (branch !== null) {
      await git(folder, ['check-ref-format', from], { isOurs: true }).catch(() => {
        throw new ProblemError('invalid', `“${shown(branch)}” cannot be the name of a branch.`);
      });
    }
    await fetch(folder, remote, from, protocols).catch((error: unknown) => {
      throw inWords(error, branch);
    });
    const commit = await git(folder, ['rev-parse', '--verify', 'refs/heads/there^{commit}'], { isOurs: true });
    return { commit, ...(await readCommit(folder, commit)) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function fetch(folder: string, remote: string, from: string, protocols: string) {
  const tooMuch = new AbortController();
  const look = setInterval(() => void sizeOf(folder).then((bytes) => bytes > MOST_ON_DISK && tooMuch.abort(), () => {}), 200);
  try {
    await git(folder, ['fetch', '--quiet', '--depth=1', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance', remote, `+${from}:refs/heads/there`], {
      env: { ...(await signIn()), GIT_ALLOW_PROTOCOL: protocols },
      settings: [['http.followRedirects', 'false'], ['fetch.fsckObjects', 'true'], ['transfer.bundleURI', 'false']],
      timeout: LONGEST,
      isOurs: true,
      signal: tooMuch.signal,
    });
  } catch (error) {
    if (tooMuch.signal.aborted) throw new ProblemError('invalid', `This is more than ${MOST_ON_DISK / 1024 / 1024} MB, and a plugin is small. Puffin stopped.`);
    throw error;
  } finally {
    clearInterval(look);
  }
}

async function sizeOf(folder: string): Promise<number> {
  const names = await readdir(folder, { recursive: true });
  const sizes = await Promise.all(names.map((name) => stat(join(folder, name)).then(({ size }) => size, () => 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

function inWords(error: unknown, branch: string | null): unknown {
  if (!(error instanceof GitError)) return error;
  if (/couldn't find remote ref/i.test(error.said)) return new ProblemError('not-found', branch === null ? 'There is nothing at this address yet.' : `There is no branch ${branch} at this address.`);
  if (/returned error: 30\d/i.test(error.said)) return new ProblemError('not-found', 'This address sends on to another one, and Puffin does not follow that.', 'Open it in a browser, and give the address where you end.');
  if (/^error: object|fsck error/im.test(error.said)) return new ProblemError('invalid', 'Git found something in this commit that is not in order, so Puffin did not take it.');
  if (error.reason === 'Git is not signed in to this remote.') {
    return new ProblemError('no-access', 'There is no plugin at this address, or it is private and git is not signed in there.', 'Try `git ls-remote` with this address in a terminal. When that works, look again. Puffin uses the same sign-in and never sees it.');
  }
  return new ProblemError('command-failed', `Puffin could not get this. ${error.reason}`, 'Look whether you are online, and whether the address is right.');
}

/** All files of the commit, straight from git's own store. */
async function readCommit(folder: string, commit: string): Promise<PluginFiles> {
  const files = new Map<string, Buffer>();
  const stop = (where: string, message: string): PluginFiles => ({ files, fault: { level: 'error', where: shown(where), message } satisfies Finding });
  const tooLong = new AbortController();
  let length = 0;
  const list = await git(folder, ['ls-tree', '-r', '-z', '--long', '--full-tree', commit], {
    isOurs: true, isBytes: true, isWhole: true, signal: tooLong.signal,
    onText: (text) => {
      if ((length += text.length) > MOST_LIST) tooLong.abort();
    },
  }).catch((error: unknown) => {
    if (!tooLong.signal.aborted) throw error;
    return null;
  });
  if (list === null) return stop('', `A plugin can have ${MOST_FILES} files at most.`);

  const seen = new Map<string, string>();
  const found: { path: string; object: string; size: number }[] = [];
  let bytes = 0;
  for (const line of list.split('\0').filter(Boolean)) {
    const [, mode, type, object, size, name] = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t([^]*)$/.exec(line)!;
    const text = Buffer.from(name!, 'latin1');
    const path = text.toString('utf8');
    if (!Buffer.from(path).equals(text)) return stop(path, 'This name has characters in it that cannot be seen or that cause trouble.');
    if (path.split('/').some((one) => LEFT_OUT.has(one))) continue;
    if (type === 'commit') return stop(path, 'This is another repository (a submodule). A plugin can only have files of its own.');
    if (mode === '120000') return stop(path, 'This is a link. A plugin can only have files of its own.');
    const wrong = pathFault(path, seen);
    if (wrong) return stop(path, wrong);
    if (found.length >= MOST_FILES) return stop(path, `A plugin can have ${MOST_FILES} files at most.`);
    if ((bytes += Number(size)) > MOST_BYTES) return stop(path, `A plugin can be ${MOST_BYTES / 1024 / 1024} MB at most.`);
    found.push({ path, object: object!, size: Number(size) });
  }
  if (!found.length) return { files, fault: null };

  const all = Buffer.from(await git(folder, ['cat-file', '--batch'], { isOurs: true, isBytes: true, isWhole: true, input: `${found.map(({ object }) => object).join('\n')}\n` }), 'latin1');
  let at = 0;
  for (const { path, object, size } of found) {
    const head = `${object} blob ${size}\n`;
    if (all.toString('latin1', at, at + head.length) !== head) throw new Error('git cat-file gave something else than was asked');
    const text = Buffer.from(all.subarray(at + head.length, at + head.length + size)); // Its own, or one small file keeps all of them in memory.
    at += head.length + size + 1;
    if (text.subarray(0, 50).toString('latin1').startsWith('version https://git-lfs.github.com/spec/')) return stop(path, 'This file is kept apart, with LFS. Puffin needs the file itself in the repository.');
    files.set(path, text);
  }
  return { files, fault: null };
}
