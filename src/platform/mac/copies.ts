import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { Batch, Copies } from '../types.ts';

// Node has a setting for a copy that shares its room, but on a Mac it makes a full copy without saying so. `cp` does
// it well, and makes a full copy only where the disk cannot share.

const inShell = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** `cp` for many files, and what it needs for one and for a folder. */
export const copiesWith = (cp: string, forFile: string, forFolder: string): Omit<Copies, 'unlock'> => ({
  file: async (from, to) => void (await promisify(execFile)('/bin/cp', [forFile, from, to])),
  folder: ['/bin/cp', [forFolder]],
  clone(batches: Batch[], signal) {
    const lines = batches.map(({ from, to }) => `${cp} ${from.map(inShell).join(' ')} ${inShell(`${to}/`)} || bad=1\n`);
    return runs(`bad=0\n${lines.join('')}exit $bad\n`, signal);
  },
});

export const copies: Copies = {
  ...copiesWith('/bin/cp -cfP', '-cp', '-cpR'),
  unlock: async (folder, signal) => void (await runs(`/usr/bin/chflags -R nouchg ${inShell(folder)}\n`, signal)),
};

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
