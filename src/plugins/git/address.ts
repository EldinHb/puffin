import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Host } from '../../plugin-api/index.ts';
import { ProblemError } from '../../protocol/index.ts';
import type { Address } from './github.ts';
import { ask, type Git } from './state.ts';

const run = promisify(execFile);

export interface Remote {
  remote: string;
  address: Address;
}

export interface Places {
  /** Where the user pushes their branches to. */
  own: Remote;
  /** The repository with the issues and pull requests: another one when the user works in a fork. `remote` can be an address. */
  base: Remote;
}

/** Where the user's own repository is on GitHub. A copy can point elsewhere, so nobody asks there. */
export async function placesOf(host: Host, top: string): Promise<Places> {
  const git: Git = (...args) => host.git(top, args);
  const names = ((await ask(git, 'remote')) ?? '').split('\n').filter(Boolean);
  const setting = (name: string) => ask(git, 'config', '--get', name);
  const remotes = new Map<string, { own: Address | null; from: Address | null; resolved: string | null }>();
  for (const name of names) {
    remotes.set(name, { own: await addressOf(host, git, name, 'pushurl'), from: await addressOf(host, git, name, 'url'), resolved: await setting(`remote.${name}.gh-resolved`) });
  }
  const wanted = [await setting('remote.pushDefault'), 'origin', ...names].find((name) => name && remotes.get(name)?.own);
  if (!wanted) throw new ProblemError('github-unavailable', names.length ? 'No remote of this repository is on GitHub.' : 'This repository has no remote yet.', 'Add one in a terminal with `git remote add origin <address>`.');
  const own = { remote: wanted, address: remotes.get(wanted)!.own! };
  // What the user chose with `gh repo set-default`, or else what `gh` calls the original of a fork.
  for (const [remote, { from, resolved }] of remotes) {
    if (!from || !resolved) continue;
    const [name, owner] = resolved.split('/').reverse();
    if (resolved === 'base' || !owner || !name) return { own, base: { remote, address: from } };
    return { own, base: { remote: `https://${from.host}/${owner}/${name}.git`, address: { ...from, owner, name } } };
  }
  const upstream = remotes.get('upstream')?.from;
  return { own, base: upstream ? { remote: 'upstream', address: upstream } : { remote: wanted, address: remotes.get(wanted)!.from ?? own.address } };
}

async function addressOf(host: Host, git: Git, name: string, kind: 'url' | 'pushurl'): Promise<Address | null> {
  // Another address can stand for it, or it is itself a short one.
  const spoken = (await ask(git, 'remote', 'get-url', ...(kind === 'pushurl' ? ['--push'] : []), name))?.split('\n')[0];
  const setting = (key: string) => ask(git, 'config', '--get', `remote.${name}.${key}`);
  return (await addressIn(host, spoken)) ?? (await addressIn(host, (kind === 'pushurl' && (await setting('pushurl'))) || (await setting('url'))));
}

/** The repository that a push to this remote is for, also when a setting of git sends it on to somewhere else. Null when its own address names none. */
export const pushAddressOf = (host: Host, top: string, name: string): Promise<Address | null> => addressOf(host, (...args) => host.git(top, args), name, 'pushurl');

/** By its name, as only `gh` knows of a GitHub of a company under another one. */
export const isOfGitHub = ({ host }: Address) => /(^|\.)github\.|\.ghe\.com$/.test(host);

/**
 * Whether this computer answers that it is not a GitHub. It is asked without any login, where a GitHub has its API: it says in its answer what it is, also
 * when it wants a login first. False when nobody can tell.
 */
export async function isNoGitHub(host: string): Promise<boolean> {
  try {
    const { status, headers } = await fetch(`https://${host}/api/v3/meta`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    return (status === 404 || status === 410) && ![...headers.keys()].some((name) => name.startsWith('x-github'));
  } catch {
    return false; // Also when the connection is refused: a GitHub can be firewalled there and still take pushes over SSH.
  }
}

/**
 * Whether pull requests can be on what this address for a push leads to, for when nobody looked them up. False only when that is sure: it is a folder on
 * this computer, or has not the owner and name of a repository on a GitHub, or its computer says itself that it is no GitHub.
 */
export async function mayBeGitHub(host: Pick<Host, 'env'>, url: string): Promise<boolean> {
  // "file:" would read as the name of a computer.
  const computer = /^file:/i.test(url) ? undefined : /^(?:[a-z+]+:\/\/)?(?:[^/@]*@)?([^/:]+)/i.exec(url)?.[1]?.toLowerCase();
  if (computer === undefined) return false;
  const name = await hostOf(host, computer, !/^https?:/i.test(url));
  if (isOfGitHub({ host: name, owner: '', name: '' })) return true;
  return (await addressIn(host, url)) !== null && !(await isNoGitHub(name));
}

/** Null when it is not an address of a repository on a computer such as GitHub's. */
export async function addressIn(host: Pick<Host, 'env'>, text: string | null | undefined): Promise<Address | null> {
  if (!text) return null;
  const isSsh = !/^[a-z+]+:\/\//i.test(text) || /^ssh:/i.test(text);
  const found = /^(?:https?|ssh|git):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(text) ?? /^(?:[^/@:\s]+@)?([^/:\s]+):\/?([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(text);
  if (!found) return null;
  const [, computer, owner, name] = found as unknown as [string, string, string, string];
  if (![owner, name].every((one) => /^[\w.-]+$/.test(one) && !/^\.+$/.test(one))) return null;
  return { host: await hostOf(host, computer.toLowerCase(), isSsh), owner, name };
}

/** The user can have other names for it in their settings of SSH, such as for a second account. This contacts nobody. */
async function hostOf(host: Pick<Host, 'env'>, name: string, isSsh: boolean): Promise<string> {
  const plain = name.replace(/^(www|ssh)\.(?=github\.com$)/, '');
  if (!isSsh || plain === 'github.com' || !/^[a-z0-9][\w.-]*$/.test(plain)) return plain;
  const said = await run('ssh', ['-G', plain], { env: await host.env(), timeout: 5000 }).then(({ stdout }) => stdout, () => '');
  return (/^hostname (\S+)$/m.exec(said)?.[1] ?? plain).toLowerCase().replace(/^ssh\.(?=github\.com$)/, '');
}
