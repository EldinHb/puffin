import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Shell } from '../types.ts';

const FALLBACK = '/bin/zsh';

export const shell: Shell = {
  async environment(from) {
    const mark = '__PUFFIN_ENV__';
    const { stdout } = await promisify(execFile)(from.SHELL ?? FALLBACK, ['-ilc', `printf ${mark}; umask; printf ${mark}; /usr/bin/env -0`], { timeout: 10_000, env: from });
    const [, umask = '', ...rest] = stdout.split(mark);
    const pairs = rest.join(mark).split('\0').filter(Boolean);
    return { umask: umask.trim(), env: Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)])) };
  },

  run: (command) => ['/bin/sh', ['-c', `exec 2>&1 </dev/null\n${command}`]],
  script: (text, ...args) => ['/bin/sh', ['-c', text, ...args]],
  fallback: FALLBACK,
  utf8: 'en_US.UTF-8',
  programFolders: () => [join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'],

  isInFront: (pid) =>
    new Promise((done) => {
      execFile('/bin/ps', ['-o', 'tpgid=', '-p', String(pid)], (error, text) => done(!!error || Number(text) === pid));
    }),
};
