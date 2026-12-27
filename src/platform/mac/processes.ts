import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { Processes } from '../types.ts';

export const processes: Processes = {
  bootId() {
    try {
      return execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return '';
    }
  },

  folderOf: (pid) =>
    new Promise((resolve) =>
      execFile('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeout: 10_000 }, (error, out) => resolve(error ? null : (/^n(\/.*)$/m.exec(out)?.[1] ?? null))),
    ),

  async useOf(pids) {
    // An answer without them all has another exit code.
    const { stdout } = await promisify(execFile)('/bin/ps', ['-o', 'pid=,rss=,time=', '-p', pids.join()], { env: { LC_ALL: 'C' } }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
    return stdout.split('\n').flatMap((line) => {
      const [pid, memory, time] = line.trim().split(/\s+/);
      return time ? [{ pid: Number(pid), memory: Number(memory), time: millisecondsOf(time) }] : [];
    });
  },
};

/** `1:02:03.45` or `2:03.45`, as `ps` says it. */
const millisecondsOf = (time: string) => time.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000;
