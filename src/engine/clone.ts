import { spawn } from 'node:child_process';
import { copyFile, lstat, mkdir, readdir, unlink } from 'node:fs/promises';
import { platform } from 'node:os';
import { basename, join } from 'node:path';
import { ifMissing } from './kept.ts';

// Copies that share their room on the disk with the original, until one of the two changes. Node has a
// setting for this, but on a Mac it makes a full copy without saying so. `cp` does it well, and
// makes a full copy only where the disk cannot share.

const CP = platform() === 'darwin' ? '/bin/cp -cfP' : 'cp -fP --reflink=auto';
/** How many shells go side by side, and how many files one `cp` gets. */
const SHELLS = 6;
const AT_ONCE = 200;

/** Files that go to one folder, which is there already. They keep their names. */
export interface Batch {
  from: string[];
  to: string;
}

const inShell = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** Returns which files were gone before they could be copied. Any other fault is thrown. */
export async function cloneFiles(batches: Batch[], signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const parts = batches.flatMap(({ from, to }) => Array.from({ length: Math.ceil(from.length / AT_ONCE) }, (_, index) => ({ from: from.slice(index * AT_ONCE, (index + 1) * AT_ONCE), to })));
  const shells = Array.from({ length: Math.min(SHELLS, parts.length) }, (_, index) => parts.filter((__, number) => number % SHELLS === index));
  const missing = await Promise.all(shells.map(async (mine) => {
    const lines = mine.map(({ from, to }) => `${CP} ${from.map(inShell).join(' ')} ${inShell(`${to}/`)} || bad=1\n`);
    // A file that the user locked must not be locked here.
    const unlock = platform() === 'darwin' ? mine.map(({ from, to }) => `/usr/bin/chflags -h nouchg ${from.map((one) => inShell(join(to, basename(one)))).join(' ')} || bad=1\n`) : [];
    if (await runs(`bad=0\n${lines.join('')}${unlock.join('')}exit $bad\n`, signal)) return [];
    signal?.throwIfAborted();
    return (await Promise.all(mine.flatMap(({ from, to }) => from.map((one) => isMissing(one, join(to, basename(one))))))).flat();
  }));
  return missing.flat();
}

/** Something went wrong with a few: those are copied one by one, which says why. */
async function isMissing(from: string, to: string): Promise<string[]> {
  const [here, there] = await Promise.all([from, to].map((path) => lstat(path).catch(ifMissing)));
  if (!here) {
    await unlink(to).catch(ifMissing); // It can be a part of it.
    return [from];
  }
  if (there && (there.size === here.size || here.isSymbolicLink())) return [];
  await unlink(to).catch(ifMissing);
  return copyFile(from, to).then(() => [], (error: unknown) => (ifMissing(error), [from]));
}

/** Everything in a folder, also what git does not know. `wants` can leave out names. */
export async function cloneFolder(from: string, to: string, { wants = () => true, signal }: { wants?: (name: string, isTop: boolean) => boolean; signal?: AbortSignal } = {}): Promise<string[]> {
  const batches: Batch[] = [];
  const walk = async (path: string, isTop: boolean): Promise<void> => {
    signal?.throwIfAborted();
    const target = join(to, path);
    await mkdir(target, { recursive: true });
    const inside = (await readdir(join(from, path), { withFileTypes: true }).catch((error: unknown) => ifMissing(error) ?? [])).filter(({ name }) => wants(name, isTop));
    const files = inside.filter((one) => one.isFile() || one.isSymbolicLink()).map(({ name }) => join(from, path, name));
    if (files.length) batches.push({ from: files, to: target });
    await Promise.all(inside.filter((one) => one.isDirectory()).map(({ name }) => walk(join(path, name), false)));
  };
  await walk('', true);
  return cloneFiles(batches, signal);
}

/** Whether all of it worked. After a stop it waits until nothing writes any more. */
function runs(script: string, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-s'], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid); // With the `cp` that it is in.
      } catch {
        // It just ended.
      }
    };
    signal?.addEventListener('abort', stop, { once: true });
    child.once('error', reject);
    child.once('close', (code) => {
      signal?.removeEventListener('abort', stop);
      resolve(code === 0);
    });
    child.stdin.on('error', () => {}); // It ended before it read everything.
    child.stdin.end(script);
  });
}
