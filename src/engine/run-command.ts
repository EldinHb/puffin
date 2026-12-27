import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worktree } from '../protocol/index.ts';
import { closedInGit } from './agents/places.ts';
import { logFault } from './log.ts';
import { endLooseIn, makeQuiet, ProcessTree, spawnWatched } from './leftovers.ts';
import { realPath } from './paths.ts';
import { freePorts, listeners, portOf } from './ports.ts';
import { inRoom, wantedIn, type Sight, type Wanted } from './private.ts';
import { marked, Refusals } from './refusals.ts';
import { shellEnv } from './shell-env.ts';
import type { Store } from './store.ts';

/** A command that never ends, such as tests that wait for changes, must not keep the engine alive. Counted from when it starts, not while it waits for others. */
export const LONGEST = { time: 30 * 60_000 };
/** Only the end is kept, in characters. */
const KEPT = 100_000;

/** For work that Puffin starts by itself. */
export interface Closed {
  /** Of Puffin, also when it lies in something that is open. */
  hidden: string[];
  /** What the user opened for it: places, and ports such as `localhost:5432`. */
  opened: string[];
  /** Whether to find out what was refused. Without it there is no `wants`. */
  asksWhy: boolean;
}

export interface Ran {
  hasWorked: boolean;
  output: string;
  /** The exit code, or the signal that ended it. */
  end?: string;
  /** What was closed and the command asked for. */
  wants?: Wanted;
}

/**
 * Runs a command that the user wrote, in a copy, with the environment of their terminal. What it
 * starts ends with it. In a sandbox, because the tests run code that the agent wrote, it writes only in
 * the copy and a temporary folder, not in the settings and hooks of git, which can start programs, and
 * reaches only this computer. It cannot have another program do something outside the sandbox either.
 * With `alone` it also reads only the copy and what programs need, and gets no keys, no names of other
 * computers and no programs of the user that listen on this one. With `isQuiet` everything else on the computer goes first.
 */
export async function runCommand(store: Store, copy: Worktree, command: string, sandboxed: boolean | Closed, signal: AbortSignal, isQuiet = false): Promise<Ran> {
  signal.throwIfAborted();
  const inSandbox = sandboxed !== false;
  if (inSandbox && platform() !== 'darwin') return { hasWorked: false, output: 'Puffin can run this in a sandbox only on macOS. Turn the sandbox off for this project to run it.' };
  const env = { ...(await shellEnv()) };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = ['-c', `exec 2>&1 </dev/null\n${command}`];
  const closed = closedInGit(join(copy.top, '.git'));
  if (typeof sandboxed === 'object') {
    const { hidden, opened, asksWhy } = sandboxed;
    const ports = [...new Set([...freePorts(await listeners()), ...opened.flatMap((one) => portOf(one) ?? [])])];
    return inRoom(env, opened, async ({ sight, room }) => {
      const refusals = asksWhy ? new Refusals(store, room.folder) : null;
      const mark = refusals ? marked(refusals.mark) : '';
      try {
        const profile = sandbox([copy.top, room.folder], closed, openPorts(ports), mark) + alone(sight, hidden, [copy.top, room.folder], mark);
        const rules = join(room.folder, 'rules.sb'); // Too long for an argument.
        await writeFile(rules, profile);
        await refusals?.ready();
        const ran = await run(store, copy, '/usr/bin/sandbox-exec', ['-f', rules, '/bin/sh', ...args], withRoom(env, room.env), signal, isQuiet);
        return ran.hasWorked || !refusals ? ran : { ...ran, wants: wantedIn(ran.output, await refusals.all(), sight, room, ports, await listeners(), hidden) };
      } finally {
        await refusals?.end();
      }
    });
  }
  if (!inSandbox) return run(store, copy, '/bin/sh', args, env, signal, isQuiet);
  const room = await mkdtemp(join(realPath(tmpdir()), 'puffin-run-'));
  try {
    return await run(store, copy, '/usr/bin/sandbox-exec', ['-p', sandbox([copy.top, room], closed, THIS_COMPUTER), '/bin/sh', ...args], { ...env, TMPDIR: room }, signal, isQuiet);
  } finally {
    await rm(room, { recursive: true, force: true });
  }
}

const withRoom = (env: NodeJS.ProcessEnv, more: Record<string, string>) => Object.fromEntries(Object.entries<string | undefined>({ ...env, ...more }).filter(([name, value]) => value !== '' || more[name] === undefined));

async function run(store: Store, copy: Worktree, program: string, given: string[], env: NodeJS.ProcessEnv, signal: AbortSignal, isQuiet: boolean): Promise<Ran> {
  signal.throwIfAborted();
  let processes: ProcessTree | undefined;
  let leave = () => {};
  let output = '';
  let isLate = false;
  const since = Date.now();
  try {
    const command = spawnWatched(program, given, { cwd: copy.folder, env }, (pid) => {
      if (isQuiet) makeQuiet(pid);
      processes = new ProcessTree(store, pid);
    });
    const { child } = command;
    leave = command.leave;
    child.stdin.end();
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output = (output + text).slice(-KEPT)));
    const end = await new Promise<string>((resolve, reject) => {
      const late = setTimeout(() => {
        isLate = true;
        resolve('half an hour');
      }, LONGEST.time);
      const finish = (work: () => void) => {
        clearTimeout(late);
        signal.removeEventListener('abort', abort);
        work();
      };
      const abort = () => finish(() => reject(new Error('It was stopped.')));
      signal.addEventListener('abort', abort, { once: true });
      // Its last words can come a moment later. Not until the output closes: a server that was left behind holds that open.
      command.code.then((exit) => setTimeout(() => finish(() => resolve(exit === null ? 'ended by something else' : `exit code ${exit}`)), 50), (error: Error) => finish(() => reject(error)));
    });
    return { hasWorked: end === 'exit code 0', end, output: isLate ? `${output}\nPuffin stopped this after half an hour.` : output };
  } finally {
    await processes?.end(leave);
    if (processes) await endLooseIn(store, realPath(copy.top), since).catch((error: unknown) => logFault('looking for what a command left behind', error));
  }
}

/** Without any place there is no rule: one that names nothing counts for everything. */
const rule = (what: string, places: string[], mark = '') => (places.length ? `(${what} ${places.map((one) => `(subpath ${JSON.stringify(one)})`).join(' ')} ${mark})` : '');

/** Programs outside the sandbox would start others there, or open an address, when they are asked. */
const sandbox = (folders: string[], closed: string[], network: string, mark = '') => `(version 1)
(allow default)
(deny file-write*)
${rule('allow file-write*', [...folders, '/dev'])}
${rule('deny file-write*', closed)}
(deny network-outbound ${mark})
${network}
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

const THIS_COMPUTER = '(allow network-outbound (remote ip "localhost:*") (literal "/private/var/run/mDNSResponder"))';
/**
 * Each by itself, which takes about four seconds to read. See “The ports of the closed sandbox” in `docs/development.md` before changing this. Everything on this computer with exceptions would be
 * short, but macOS 27 passes over about half of the exceptions, always the same ports. A later rule that closes everything does not count after it either. And it does not take thousands in one rule.
 */
const openPorts = (ports: number[]) =>
  Array.from({ length: Math.ceil(ports.length / 200) }, (_, index) => `(allow network-outbound ${ports.slice(index * 200, (index + 1) * 200).map((port) => `(remote ip "localhost:${port}")`).join(' ')})`).join('\n');

/** What lies where stays visible: without that no program finds its own folder. */
const alone = ({ closed, open }: Sight, hidden: string[], own: string[], mark: string) => `${rule('deny file-read*', closed, mark)}
${rule('allow file-read*', open)}
${rule('deny file-read*', hidden.flatMap((one) => [one, realPath(one)]))}
${rule('allow file-read*', own)}
(allow file-read-metadata)
(deny mach-lookup)
(allow mach-lookup ${SERVICES.map((one) => `(global-name "${one}")`).join(' ')})
(deny process-info*)
(allow process-info* (target same-sandbox))
(deny sysctl-read (sysctl-name "kern.procargs2"))
`;
