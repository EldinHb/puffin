import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { ProblemError } from '../../protocol/index.ts';
import { safePath, shellEnv } from '../shell-env.ts';
import { PUSH_KEYS } from './claude-settings.ts';

const run = promisify(execFile);
/** Older versions cannot take their settings the way the SDK sends them. */
const OLDEST = [2, 1, 327];

/** The user's own `claude`, and the environment it would have in their terminal. */
export interface ClaudeProgram {
  path: string;
  env: Record<string, string>;
}

export async function findClaude(): Promise<ClaudeProgram> {
  const env = agentEnv(await shellEnv());
  const folders = [...safePath(env.PATH).split(delimiter), join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const path = folders.filter(Boolean).map((folder) => join(folder, 'claude')).find(isProgram);
  if (!path) {
    throw new ProblemError(
      'agent-not-installed',
      'Claude Code is not installed on this computer.',
      'Install it with `curl -fsSL https://claude.ai/install.sh | bash`. Puffin notices it by itself.',
    );
  }
  return { path, env };
}

export async function checkVersion({ path, env }: ClaudeProgram) {
  const { stdout } = await run(path, ['--version'], { env, timeout: 15_000 });
  const version = stdout.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? [0, 0, 0];
  const difference = version.map((part, index) => part - OLDEST[index]!).find((one) => one !== 0) ?? 0;
  if (difference < 0) {
    throw new ProblemError('agent-unavailable', `Claude Code ${version.join('.')} is too old for Puffin.`, 'Run `claude update` in a terminal.');
  }
}

/** Asks `claude` itself. Only its yes or no is used. */
export async function isSignedIn({ path, env }: ClaudeProgram): Promise<boolean> {
  // It also ends with an error when nobody is signed in.
  const { stdout } = await run(path, ['auth', 'status'], { env, timeout: 15_000 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
  try {
    return (JSON.parse(stdout) as { loggedIn?: boolean }).loggedIn !== false;
  } catch {
    return true; // It did not say. A fault shows up in the turn itself.
  }
}

export const notSignedIn = () =>
  new ProblemError('agent-not-signed-in', 'Nobody is signed in to Claude Code.', 'Run `claude` in a terminal and sign in there. Puffin notices it by itself.');

function isProgram(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** For work in the sandbox: the same without what could push. */
export const withoutPushKeys = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).filter(([name]) => !PUSH_KEYS.includes(name)));

/** Set when Puffin was started from inside a Claude Code session; they would tie ours to that one. */
const OUTER_SESSION = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SESSION_.*|CHILD_.*|MESSAGING_.*|SSE_PORT|STARTER_.*))$/;

/** All that a program in the user's terminal gets, because sign-in and projects need it. */
function agentEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const entries = Object.entries(env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !OUTER_SESSION.test(entry[0]),
  );
  // A turn is one process. Something left in the background would be cut off when the turn ends.
  return { ...Object.fromEntries(entries), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' };
}
