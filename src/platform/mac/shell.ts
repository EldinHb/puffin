import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Shell } from '../types.ts';

export const shell: Shell = {
  async environment() {
    const mark = '__PUFFIN_ENV__';
    const { stdout } = await promisify(execFile)(process.env.SHELL ?? '/bin/zsh', ['-ilc', `printf ${mark}; umask; printf ${mark}; /usr/bin/env -0`], { timeout: 10_000 });
    const [, umask = '', ...rest] = stdout.split(mark);
    const pairs = rest.join(mark).split('\0').filter(Boolean);
    return { umask: umask.trim(), env: Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])) };
  },

  run: (command) => ['/bin/sh', ['-c', `exec 2>&1 </dev/null\n${command}`]],
};
