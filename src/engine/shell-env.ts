import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { logFault } from './log.ts';

const run = promisify(execFile);
let found: Promise<NodeJS.ProcessEnv> | undefined;

/** The environment of the user's terminal. An app that was opened from the Dock lacks PATH and more. */
export function shellEnv(): Promise<NodeJS.ProcessEnv> {
  return (found ??= readShellEnv());
}

async function readShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.env.SHLVL) return process.env; // Started from a terminal.
  const mark = '__PUFFIN_ENV__';
  try {
    const shell = process.env.SHELL ?? '/bin/zsh';
    const { stdout } = await run(shell, ['-ilc', `printf ${mark}; /usr/bin/env -0`], { timeout: 10_000 });
    const pairs = stdout.slice(stdout.indexOf(mark) + mark.length).split('\0').filter(Boolean);
    return Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
  } catch (error) {
    logFault('reading the environment of the shell', error);
    return process.env;
  }
}
