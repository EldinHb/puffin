import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ports as system, sandbox, shell, type Start } from '../platform/index.ts';
import type { Worktree } from '../protocol/index.ts';
import { closedInGit } from './agents/places.ts';
import { logFault } from './log.ts';
import { endLooseIn, makeQuiet, ProcessTree, spawnWatched } from './leftovers.ts';
import { realPath } from './paths.ts';
import { freePorts, portOf } from './ports.ts';
import { inRoom, wantedIn, type Wanted } from './private.ts';
import { Refusals } from './refusals.ts';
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
  const can = inSandbox ? sandbox.can('commands') : true;
  if (can !== true) return { hasWorked: false, output: can.message };
  const env = { ...(await shellEnv()) };
  delete env.ELECTRON_RUN_AS_NODE;
  const start = shell.run(command);
  const guarded = closedInGit(join(copy.top, '.git'));
  if (typeof sandboxed === 'object') {
    const { hidden, opened, asksWhy } = sandboxed;
    const ports = [...new Set([...freePorts(await system.listeners()), ...opened.flatMap((one) => portOf(one) ?? [])])];
    return inRoom(env, opened, async ({ sight, room }) => {
      const refusals = asksWhy ? new Refusals(store, room.folder) : null;
      try {
        const own = [copy.top, room.folder];
        const alone = { ...sight, hidden: hidden.flatMap((one) => [one, realPath(one)]), own };
        const inside = await sandbox.around(start, { writes: own, guarded, ports, alone, mark: refusals?.mark }, join(room.folder, 'rules.sb')); // Too long for an argument.
        await refusals?.ready();
        const ran = await run(store, copy, inside, withRoom(env, room.env), signal, isQuiet);
        return ran.hasWorked || !refusals ? ran : { ...ran, wants: wantedIn(ran.output, await refusals.all(), sight, room, ports, await system.listeners(), hidden) };
      } finally {
        await refusals?.end();
      }
    });
  }
  if (!inSandbox) return run(store, copy, start, env, signal, isQuiet);
  const room = await mkdtemp(join(realPath(tmpdir()), 'puffin-run-'));
  try {
    return await run(store, copy, await sandbox.around(start, { writes: [copy.top, room], guarded, ports: 'all' }), { ...env, TMPDIR: room }, signal, isQuiet);
  } finally {
    await rm(room, { recursive: true, force: true });
  }
}

const withRoom = (env: NodeJS.ProcessEnv, more: Record<string, string>) => Object.fromEntries(Object.entries<string | undefined>({ ...env, ...more }).filter(([name, value]) => value !== '' || more[name] === undefined));

async function run(store: Store, copy: Worktree, [program, given]: Start, env: NodeJS.ProcessEnv, signal: AbortSignal, isQuiet: boolean): Promise<Ran> {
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
