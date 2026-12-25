import type * as childProcess from 'node:child_process';
import type * as fsPromises from 'node:fs/promises';
import { vi } from 'vitest';

// Breaks work off at every step of it. Import this before the code that is tested.

/** Counts what writes something, and breaks off there: for good, as a crash does, or only that once. */
interface Faults {
  count: number;
  at: number;
  isCrash: boolean;
  isDown: boolean;
  /** What the system says when it is no crash. */
  code: string;
  /** From then on it says so to every step of that kind. */
  isAlways: boolean;
  kind?: string;
  /** Also what only reads: every call of git is a step. */
  isEveryGit?: boolean;
  /** What someone else does before a step and after it, or a crash right there. */
  onStep?: (name: string) => void | 'die';
}
/** Of each run its own, so that they can go side by side. */
const run = await vi.hoisted(async () => new (await import('node:async_hooks')).AsyncLocalStorage<Faults>());
export function step(name: string) {
  const faults = run.getStore();
  if (!faults) return;
  look(faults, name);
  if (faults.isDown) throw new Error('crashed');
  if (++faults.count === faults.at) {
    faults.isDown = faults.isCrash;
    faults.kind = name;
  } else if (!faults.isAlways || faults.kind !== name) return;
  throw Object.assign(new Error('no room'), { code: faults.code });
}
function look(faults: Faults | undefined, name: string) {
  if (faults && !faults.isDown && faults.onStep?.(name) === 'die') faults.isDown = true;
}
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fsPromises>();
  const writing = ['chmod', 'copyFile', 'cp', 'link', 'mkdir', 'open', 'rename', 'rm', 'rmdir', 'symlink', 'unlink', 'utimes', 'writeFile'] as const;
  const counted = writing.map((name) => [
    name,
    (...args: unknown[]) => {
      if (!String(args[0]).includes('/puffin-index-')) {
        try {
          step(name);
        } catch (error) {
          return Promise.reject(error as Error);
        }
      }
      const done = (real[name] as (...given: unknown[]) => Promise<unknown>)(...args);
      return done.then((value) => (look(run.getStore(), `after ${name}`), value));
    },
  ]);
  return { ...real, ...(Object.fromEntries(counted) as object) };
});
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof childProcess>();
  const execFile = (program: string, args: string[], options: object, done: (error: Error | null, stdout: string, stderr: string) => void) => {
    // Its settings can stand before the command.
    const command = run.getStore()?.isEveryGit ? args.find((one, index) => !one.startsWith('-') && !['-c', '-C'].includes(args[index - 1]!))! : args[0]!;
    if (run.getStore()?.isEveryGit || ['update-ref', 'update-index', 'checkout-index'].includes(command)) {
      try {
        step(`git ${command}`);
      } catch (error) {
        setImmediate(() => done(error as Error, '', ''));
        return { stdin: { on: () => {}, end: () => {} } };
      }
    } else if (run.getStore()?.isDown) {
      setImmediate(() => done(new Error('crashed'), '', ''));
      return { stdin: { on: () => {}, end: () => {} } };
    }
    return real.execFile(program, args, options, done as never);
  };
  return { ...real, execFile };
});

/** After a crash nothing is written, in a database neither. */
export const isDown = () => run.getStore()?.isDown === true;

export const withFaults = <T>(given: Partial<Faults>, work: () => Promise<T>) => {
  const faults = { count: 0, at: Infinity, isCrash: true, isDown: false, code: 'ENOSPC', isAlways: false, ...given };
  return run.run(faults, async () => ({ faults, result: await work() }));
};

/** Does this for each number, a few at a time. */
export async function forEach(count: number, work: (number: number) => Promise<void>) {
  let next = 1;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next <= count) await work(next++);
  }));
}
