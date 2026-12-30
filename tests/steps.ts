import type * as childProcess from 'node:child_process';
import type * as fsPromises from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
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
  /** The step waits for this first. */
  meanwhile?: (name: string) => Promise<void>;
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
    async (...args: unknown[]) => {
      if (!String(args[0]).includes('/puffin-index-')) {
        const waiting = run.getStore()?.meanwhile?.(name);
        if (waiting) await waiting;
        step(name);
      }
      const value = await (real[name] as (...given: unknown[]) => Promise<unknown>)(...args);
      look(run.getStore(), `after ${name}`);
      return value;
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
    const waiting = run.getStore()?.meanwhile?.(`git ${command}`);
    if (waiting) {
      const stdin = new PassThrough();
      void waiting.then(() => stdin.pipe(real.execFile(program, args, options, done as never).stdin!));
      return { stdin };
    }
    return real.execFile(program, args, options, done as never);
  };
  // What is no work with git asks for it with `promisify`, and that is no step.
  return { ...real, execFile: Object.assign(execFile, { [promisify.custom]: (real.execFile as unknown as Record<symbol, unknown>)[promisify.custom] }) };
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

/**
 * The steps at which a test breaks work off, from 1, of the names of all of them: before anything is written, in the middle,
 * once the work is written down, right after the point of no return, and the last. With PUFFIN_EVERY_STEP=1 every step, which takes a long time.
 */
export function someSteps(names: string[]): number[] {
  const all = names.map((_, index) => index + 1);
  if (process.env.PUFFIN_EVERY_STEP) return all;
  // Right after it is written down, when nothing moved yet.
  const written = names.indexOf('store') + 3;
  return [...new Set([1, Math.ceil(all.length / 2), ...(written > 2 ? [written] : []), afterTheMove(names), all.length])].filter((at) => at <= all.length).sort((a, b) => a - b);
}

/** The step after the first ref that moves once the work is written down: from there it can only go on. */
export function afterTheMove(names: string[]): number {
  const moved = names.indexOf('git update-ref', Math.max(names.indexOf('store'), 0));
  return moved < 0 ? Math.ceil(names.length * 0.75) : moved + 2;
}

/** Right after the point of no return, for what goes the same way at every step. With PUFFIN_EVERY_STEP=1 every step. */
export function oneStep(names: string[]): number[] {
  return process.env.PUFFIN_EVERY_STEP ? someSteps(names) : [afterTheMove(names)];
}

/**
 * How many steps before the last one to break off, of the last 15: where the next step writes, and at the last one.
 * A crash before one that only reads leaves what a crash before the step after it leaves. With PUFFIN_EVERY_STEP=1 all 15.
 */
export function lastSteps(names: string[], reads: string[]): number[] {
  const last = names.slice(-15);
  return last.flatMap((name, index) => (process.env.PUFFIN_EVERY_STEP || !reads.includes(name) || index === last.length - 1 ? [last.length - 1 - index] : []));
}

/** The names of the steps of a piece of work that nothing breaks off. */
export async function stepsOf(work: () => Promise<unknown>, more: Partial<Faults> = {}): Promise<string[]> {
  const names: string[] = [];
  await withFaults({ ...more, onStep: (name) => void (name.startsWith('after ') || names.push(name)) }, work);
  return names;
}
