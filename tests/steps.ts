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
  onStep?: (name: string) => void;
}
/** Of each run its own, so that they can go side by side. */
const run = await vi.hoisted(async () => new (await import('node:async_hooks')).AsyncLocalStorage<Faults>());
export function step(name: string) {
  const faults = run.getStore();
  if (!faults) return;
  faults.onStep?.(name);
  if (faults.isDown) throw new Error('crashed');
  if (++faults.count !== faults.at) return;
  faults.isDown = faults.isCrash;
  throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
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
      // What someone else does right after it, before we go on.
      return done.then((value) => (run.getStore()?.isDown ? value : (run.getStore()?.onStep?.(`after ${name}`), value)));
    },
  ]);
  return { ...real, ...(Object.fromEntries(counted) as object) };
});
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof childProcess>();
  const execFile = (program: string, args: string[], options: object, done: (error: Error | null, stdout: string, stderr: string) => void) => {
    if (['update-ref', 'update-index', 'checkout-index'].includes(args[0]!)) {
      try {
        step(`git ${args[0]}`);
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

export const withFaults = <T>(given: Partial<Faults>, work: () => Promise<T>) => {
  const faults = { count: 0, at: Infinity, isCrash: true, isDown: false, ...given };
  return run.run(faults, async () => ({ faults, result: await work() }));
};

/** Does this for each number, a few at a time. */
export async function forEach(count: number, work: (number: number) => Promise<void>) {
  let next = 1;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next <= count) await work(next++);
  }));
}
