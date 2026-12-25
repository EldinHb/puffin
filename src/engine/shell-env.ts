import { execFile } from 'node:child_process';
import { delimiter, isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { logFault } from './log.ts';

const run = promisify(execFile);
let found: Promise<NodeJS.ProcessEnv> | undefined;

/**
 * The environment of the user's terminal. An app that was opened from the Dock lacks PATH and more. From then on
 * the engine and all that it starts also give new files the rights that they get there. Every git command waits for this.
 */
export function shellEnv(): Promise<NodeJS.ProcessEnv> {
  return (found ??= readShellEnv());
}

async function readShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.env.SHLVL) return process.env; // Started from a terminal, with its umask.
  const mark = '__PUFFIN_ENV__';
  try {
    const shell = process.env.SHELL ?? '/bin/zsh';
    const { stdout } = await run(shell, ['-ilc', `printf ${mark}; umask; /usr/bin/env -0`], { timeout: 10_000 });
    const said = stdout.slice(stdout.indexOf(mark) + mark.length);
    const end = said.indexOf('\n');
    const umask = said.slice(0, end).trim();
    // One that would close our own files to ourselves is not used.
    if (/^[0-7]{1,4}$/.test(umask) && !(parseInt(umask, 8) & 0o700)) process.umask(parseInt(umask, 8));
    const pairs = said.slice(end + 1).split('\0').filter(Boolean);
    return Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
  } catch (error) {
    logFault('reading the environment of the shell', error);
    return process.env;
  }
}

/**
 * Where to look for programs that run outside the sandbox. Not in places that depend on the current
 * folder or that a project fills, because an agent could put a program there.
 */
export const safePath = (path = '') => path.split(delimiter).filter((folder) => isAbsolute(folder) && !/(^|\/)node_modules(\/|$)/.test(folder)).join(delimiter);
