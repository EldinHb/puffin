import { delimiter, isAbsolute } from 'node:path';
import { shell } from '../platform/index.ts';
import { envOfUser } from '../system/node-settings.ts';
import { logFault } from './log.ts';

let found: Promise<NodeJS.ProcessEnv> | undefined;

/**
 * The environment of the user's terminal. An app that was opened from the Dock lacks PATH and more. From then on
 * the engine and all that it starts also give new files the rights that they get there. Every git command waits for this.
 */
export function shellEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.env.SHLVL) return Promise.resolve(envOfUser()); // Started from a terminal, with its umask.
  return (found ??= readShellEnv());
}

async function readShellEnv(): Promise<NodeJS.ProcessEnv> {
  try {
    const { env, umask } = await shell.environment(envOfUser());
    // One that would close our own files to ourselves is not used, and a shell can also print none.
    if (/^[0-7]{1,4}$/.test(umask) && !(parseInt(umask, 8) & 0o700)) process.umask(parseInt(umask, 8));
    return env;
  } catch (error) {
    logFault('reading the environment of the shell', error);
    return envOfUser();
  }
}

/**
 * Where to look for programs that run outside the sandbox. Not in places that depend on the current
 * folder or that a project fills, because an agent could put a program there.
 */
export const safePath = (path = '') => path.split(delimiter).filter((folder) => isAbsolute(folder) && !/(^|\/)node_modules(\/|$)/.test(folder)).join(delimiter);
