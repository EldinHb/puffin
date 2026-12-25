import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worktree } from '../protocol/index.ts';
import { closedInGit } from './agents/places.ts';
import { ProcessTree, spawnRecorded } from './leftovers.ts';
import { realPath } from './paths.ts';
import { inRoom, wantedIn, type Sight } from './private.ts';
import { shellEnv } from './shell-env.ts';
import type { Store } from './store.ts';

/** A command that never ends, such as tests that wait for changes, must not keep the engine alive. */
const LONGEST = 30 * 60_000;
/** Only the end is kept, in characters. */
const KEPT = 100_000;

/** For work that Puffin starts by itself. */
export interface Closed {
  /** Of Puffin, also when it lies in something that is open. */
  hidden: string[];
  /** What the user opened for it: places, and ports such as `localhost:5432`. */
  opened: string[];
}

export interface Ran {
  hasWorked: boolean;
  output: string;
  /** What was closed and the command asked for. */
  wants?: string[];
}

/**
 * Runs a command that the user wrote, in a copy, with the environment of their terminal. What it
 * starts ends with it. In a sandbox, because the tests run code that the agent wrote, it writes only in
 * the copy and a temporary folder, not in the settings and hooks of git, which can start programs, and
 * reaches only this computer. It cannot have another program do something outside the sandbox either.
 * With `alone` it also reads only the copy and what programs need, and gets no keys, no names of other
 * computers and no programs of the user that listen on this one.
 */
export async function runCommand(store: Store, copy: Worktree, command: string, sandboxed: boolean | Closed, signal: AbortSignal): Promise<Ran> {
  signal.throwIfAborted();
  const inSandbox = sandboxed !== false;
  if (inSandbox && platform() !== 'darwin') return { hasWorked: false, output: 'Puffin can run this in a sandbox only on macOS. Turn the sandbox off for this project to run it.' };
  const env = { ...(await shellEnv()) };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = ['-c', `exec 2>&1 </dev/null\n${command}`];
  const closed = closedInGit(join(copy.top, '.git'));
  if (typeof sandboxed === 'object') {
    const { hidden, opened } = sandboxed;
    const ports = (await listening()).filter((port) => !opened.includes(`localhost:${port}`));
    return inRoom(env, opened, async ({ sight, room }) => {
      const profile = sandbox([copy.top, room.folder], closed) + alone(sight, hidden, [copy.top, room.folder], ports);
      const ran = await run(store, copy, '/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', ...args], withRoom(env, room.env), signal);
      return ran.hasWorked ? ran : { ...ran, wants: wantedIn(ran.output, sight, room, ports, hidden) };
    });
  }
  if (!inSandbox) return run(store, copy, '/bin/sh', args, env, signal);
  const room = await mkdtemp(join(realPath(tmpdir()), 'puffin-run-'));
  try {
    return await run(store, copy, '/usr/bin/sandbox-exec', ['-p', sandbox([copy.top, room], closed), '/bin/sh', ...args], { ...env, TMPDIR: room }, signal);
  } finally {
    await rm(room, { recursive: true, force: true });
  }
}

const withRoom = (env: NodeJS.ProcessEnv, more: Record<string, string>) => Object.fromEntries(Object.entries<string | undefined>({ ...env, ...more }).filter(([name, value]) => value !== '' || more[name] === undefined));

/**
 * The ports of this computer on which a program of the user listens now, and those of the system. Such a
 * program could pass something on. One that starts later, or that another user runs, is not in it.
 */
async function listening(): Promise<number[]> {
  const output = await new Promise<string>((resolve, reject) =>
    // It also ends with 1 when it found nothing.
    execFile('/usr/sbin/lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-iUDP', '-Fn'], { maxBuffer: 64 << 20, timeout: 30_000 }, (error, out) => (error && error.code !== 1 ? reject(new Error('Puffin could not see which programs listen on this computer.')) : resolve(out))),
  );
  const found = [...output.matchAll(/^n[^>\n]*:(\d+)$/gm)].map(([, port]) => Number(port));
  return [...new Set([...Array.from({ length: 1023 }, (_, index) => index + 1), ...found])];
}

async function run(store: Store, copy: Worktree, program: string, given: string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<Ran> {
  signal.throwIfAborted();
  let processes: ProcessTree | undefined;
  let output = '';
  let isLate = false;
  try {
    const child = spawnRecorded(program, given, { cwd: copy.folder, env }, (pid) => (processes = new ProcessTree(store, pid)));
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
  }
}

const paths = (all: string[]) => all.map((one) => `(subpath ${JSON.stringify(one)})`).join(' ');

/** Programs outside the sandbox would start others there, or open an address, when they are asked. */
const sandbox = (folders: string[], closed: string[]) => `(version 1)
(allow default)
(deny file-write*)
(allow file-write* ${paths(folders)} (subpath "/dev"))
(deny file-write* ${paths(closed)})
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*") (literal "/private/var/run/mDNSResponder"))
(deny lsopen)
(deny appleevent-send)
(deny job-creation)
(deny signal)
(allow signal (target same-sandbox))
`;

/** The services of macOS that programs cannot do without, and that send nothing and tell nothing of the user. */
const SERVICES = [
  'com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.system.logger', 'com.apple.logd', 'com.apple.diagnosticd', 'com.apple.system.notification_center', 'com.apple.bsd.dirhelper', 'com.apple.trustd.agent',
];

/** What lies where stays visible: without that no program finds its own folder. */
const alone = ({ closed, open }: Sight, hidden: string[], own: string[], ports: number[]) => `(deny file-read* ${paths(closed)})
(allow file-read* ${paths(open)})
(deny file-read* ${paths(hidden.flatMap((one) => [one, realPath(one)]))})
(allow file-read* ${paths(own)})
(allow file-read-metadata)
(deny network-outbound (literal "/private/var/run/mDNSResponder"))
${ports.length ? `(deny network-outbound ${ports.map((port) => `(remote ip "localhost:${port}")`).join(' ')})` : ''}
(deny mach-lookup)
(allow mach-lookup ${SERVICES.map((one) => `(global-name "${one}")`).join(' ')})
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny sysctl-read (sysctl-name "kern.procargs2"))
`;
