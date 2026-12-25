import { mkdtemp, rm } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worktree } from '../protocol/index.ts';
import { closedInGit } from './agents/places.ts';
import { ProcessTree, spawnRecorded } from './leftovers.ts';
import { realPath } from './paths.ts';
import { privatePlaces, secretNames } from './private.ts';
import { shellEnv } from './shell-env.ts';
import type { Store } from './store.ts';

/** A command that never ends, such as tests that wait for changes, must not keep the engine alive. */
const LONGEST = 30 * 60_000;
/** Only the end is kept, in characters. */
const KEPT = 100_000;

/**
 * Runs a command that the user wrote, in a copy, with the environment of their terminal. What it
 * starts ends with it. In a sandbox, because the tests run code that the agent wrote, it writes only in
 * the copy and a temporary folder, not in the settings and hooks of git, which can start programs, and
 * reaches only this computer. With `hidden`, what the user has for themselves is out of sight too: these
 * folders, their keys and own files, and what in the environment can be a key.
 */
export async function runCommand(store: Store, copy: Worktree, command: string, sandboxed: boolean | { hidden: string[] }, signal: AbortSignal): Promise<{ hasWorked: boolean; output: string }> {
  signal.throwIfAborted();
  const inSandbox = sandboxed !== false;
  if (inSandbox && platform() !== 'darwin') return { hasWorked: false, output: 'Puffin can run this in a sandbox only on macOS. Turn the sandbox off for this project to run it.' };
  const env = { ...(await shellEnv()) };
  delete env.ELECTRON_RUN_AS_NODE;
  const isAlone = typeof sandboxed === 'object';
  if (isAlone) for (const name of secretNames(env)) delete env[name];
  const room = await mkdtemp(join(realPath(tmpdir()), 'puffin-run-'));
  const args = ['-c', `exec 2>&1 </dev/null\n${command}`];
  const [program, given] = inSandbox ? ['/usr/bin/sandbox-exec', ['-p', sandbox([copy.top, room], closedInGit(join(copy.top, '.git'))) + (isAlone ? unseen([...privatePlaces([copy.top], env), ...sandboxed.hidden], [copy.top, room]) : ''), '/bin/sh', ...args]] : ['/bin/sh', args];
  signal.throwIfAborted();
  let processes: ProcessTree | undefined;
  let output = '';
  let isLate = false;
  try {
    const child = spawnRecorded(program, given, { cwd: copy.folder, env: { ...env, ...(inSandbox && { TMPDIR: room }) } }, (pid) => (processes = new ProcessTree(store, pid)));
    child.stdin.end();
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output = (output + text).slice(-KEPT)));
    const code = await new Promise<number | null>((resolve, reject) => {
      const late = setTimeout(() => {
        isLate = true;
        resolve(null);
      }, LONGEST);
      const end = (work: () => void) => {
        clearTimeout(late);
        signal.removeEventListener('abort', abort);
        work();
      };
      const abort = () => end(() => reject(new Error('It was stopped.')));
      signal.addEventListener('abort', abort, { once: true });
      child.once('error', (error) => end(() => reject(error)));
      // Not "close": a server that was left behind would hold the output open.
      child.once('exit', (exit) => setTimeout(() => end(() => resolve(exit)), 50));
    });
    return { hasWorked: code === 0, output: isLate ? `${output}\nPuffin stopped this after half an hour.` : output };
  } finally {
    await processes?.end();
    await rm(room, { recursive: true, force: true });
  }
}

const sandbox = (folders: string[], closed: string[]) => `(version 1)
(allow default)
(deny file-write*)
(allow file-write* ${folders.map((one) => `(subpath ${JSON.stringify(one)})`).join(' ')} (subpath "/dev"))
(deny file-write* ${closed.map((one) => `(subpath ${JSON.stringify(one)})`).join(' ')})
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*") (literal "/private/var/run/mDNSResponder"))
`;

/** The keychain is a service, which the files do not close. */
const unseen = (hidden: string[], open: string[]) => `(deny file-read* ${hidden.flatMap((one) => [one, realPath(one)]).map((one) => `(subpath ${JSON.stringify(one)})`).join(' ')})
(allow file-read* ${open.map((one) => `(subpath ${JSON.stringify(one)})`).join(' ')})
(allow file-read-metadata)
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))
`;
