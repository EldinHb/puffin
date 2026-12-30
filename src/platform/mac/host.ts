import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Host } from '../types.ts';

const run = promisify(execFile);

export const host: Host = {
  longestSocketPath: 103,

  async commandOf(pid) {
    const [, state, command] = await run('/bin/ps', ['-ww', '-o', 'stat=,command=', '-p', String(pid)]).then(({ stdout }) => /^\s*(\S+)\s+([^]*)$/.exec(stdout) ?? [], () => []);
    return command === undefined || state!.startsWith('Z') ? null : command;
  },

  processorTime: (pid) => run('/bin/ps', ['-o', 'time=', '-p', String(pid)]).then(({ stdout }) => stdout, () => null),

  async processorTimeOfAll(pid) {
    const { stdout } = await run('/bin/ps', ['-ax', '-o', 'pid=,ppid=,time='], { maxBuffer: 16 << 20 }).catch(() => ({ stdout: '' }));
    const all = stdout.split('\n').map((line) => line.trim().split(/\s+/)).filter((one) => one.length === 3);
    if (!all.some(([one]) => one === String(pid))) return null;
    const ours = new Set([String(pid)]);
    for (let before = 0; before !== ours.size; ) {
      before = ours.size;
      for (const [one, parent] of all) if (ours.has(parent!)) ours.add(one!);
    }
    return all.filter(([one]) => ours.has(one!)).map((one) => one.join(' ')).join('\n');
  },

  // It ends with 1 when nobody has it open, and then says nothing.
  openedBy: (path) => run('/usr/sbin/lsof', ['-nPw', '-Fp', '--', path], { timeout: 5000 }).then(({ stdout }) => [...stdout.matchAll(/^p(\d+)$/gm)].map(([, pid]) => Number(pid)), () => null),

  end(pid) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // It ended just now.
    }
  },
};
