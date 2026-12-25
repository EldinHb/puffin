import type * as childProcess from 'node:child_process';
import type * as fsPromises from 'node:fs/promises';
import { onTestFinished, vi } from 'vitest';

// Breaks work off at every step of it. Import this before the code that is tested.

/** Code that has the real functions already would never break off, and its test would prove nothing. */
const loaded = (globalThis as { __vitest_worker__?: { evaluatedModules?: { idToModuleMap: Map<string, { importers: Set<string> }> } } }).__vitest_worker__?.evaluatedModules?.idToModuleMap;
if (!loaded) throw new Error('tests/steps.ts cannot see which modules are loaded. Vitest changed; repair this check.');
const tooEarly = [...loaded].flatMap(([id, { importers }]) => (/^(node:)?(fs\/promises|child_process)$/.test(id) ? [...importers].filter((one) => one.includes('/src/')) : []));
if (tooEarly.length) throw new Error(`Import tests/steps.ts before the code that is tested. These have the real functions already: ${tooEarly.join(', ')}`);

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

/** Throws when the planned step never came. `mayMiss` is for work of which the number of steps is not the same each time. */
export const withFaults = <T>({ mayMiss = false, ...given }: Partial<Faults> & { mayMiss?: boolean }, work: () => Promise<T>) => {
  const faults = { count: 0, at: Infinity, isCrash: true, isDown: false, code: 'ENOSPC', isAlways: false, ...given };
  return run.run(faults, async () => {
    const result = await work();
    if (!faults.count && !mayMiss) throw new Error('Nothing in this work was a step, so nothing could break off.');
    if (given.at !== undefined && Number.isFinite(given.at) && faults.count < given.at && !mayMiss) throw new Error(`Step ${given.at} was planned to break off, and there were only ${faults.count}.`);
    return { faults, result };
  });
};

/**
 * Does several rows of work next to each other. When one fails, or the test runs out of time, the others stop at
 * the end of what they are doing, and only then the next test begins: it can use the same folders.
 */
export async function sideBySide(rows: ((isOver: () => boolean) => Promise<void>)[]) {
  let isOver = false;
  const all = Promise.allSettled(rows.map((row) => row(() => isOver).catch((error: unknown) => {
    isOver = true;
    throw error;
  })));
  onTestFinished(async () => {
    isOver = true;
    await all;
  }, 600_000);
  for (const one of await all) if (one.status === 'rejected') throw one.reason;
}

/** Does this for each number, a few at a time. */
export async function forEach(count: number, work: (number: number) => Promise<void>) {
  let next = 1;
  await sideBySide(Array.from({ length: 4 }, () => async (isOver) => {
    while (next <= count && !isOver()) await work(next++);
  }));
}
