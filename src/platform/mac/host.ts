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

  end: (pid) => void process.kill(pid, 'SIGKILL'),
};
