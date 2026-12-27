import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProblemError } from '../../protocol/index.ts';
import { shellEnv } from '../shell-env.ts';
import { PUSH_KEYS } from './claude-settings.ts';
import { compareVersions, findProgram, versionOf, withoutDebugger, type AgentProgram } from './program.ts';

const run = promisify(execFile);
/** Older versions cannot take their settings the way the SDK sends them. */
const OLDEST = [2, 1, 327];

export type ClaudeProgram = AgentProgram;

export async function findClaude(): Promise<ClaudeProgram> {
  const env = agentEnv(await shellEnv());
  const path = findProgram('claude', env.PATH);
  if (!path) {
    throw new ProblemError(
      'agent-not-installed',
      'Claude Code is not installed on this computer.',
      'Install it with `curl -fsSL https://claude.ai/install.sh | bash`. Puffin notices it by itself.',
    );
  }
  return { path, env };
}

export async function checkVersion(program: ClaudeProgram) {
  const version = await versionOf(program);
  if (compareVersions(version, OLDEST) < 0) {
    throw new ProblemError('agent-unavailable', `Claude Code ${version.join('.')} is too old for Puffin.`, 'Run `claude update` in a terminal.');
  }
}

let saidNo = false;

/** Asks `claude` itself. Only its yes or no is used, and a no can be wrong. */
export async function isSignedIn({ path, env }: ClaudeProgram): Promise<boolean> {
  const began = Date.now();
  // It also ends with an error when nobody is signed in.
  const { stdout } = await run(path, ['auth', 'status'], { env, timeout: 15_000 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '' }));
  let said: { loggedIn?: boolean; authMethod?: string } = {};
  try {
    said = JSON.parse(stdout) as typeof said;
  } catch {
    // It did not say. A fault shows up in the turn itself.
  }
  const isNo = said.loggedIn === false;
  // Nobody knows yet why it says a wrong no, so the log has when and how. Nothing of the account is in it.
  if (isNo !== saidNo) console.error(`${new Date().toISOString()} Claude Code says that ${isNo ? 'nobody' : 'somebody'} is signed in: method ${said.authMethod ?? 'not given'}, after ${Date.now() - began} ms`);
  saidNo = isNo;
  return !isNo;
}

/** `then` is what the user does after signing in. */
export const notSignedIn = (then = 'Then choose Continue.') =>
  new ProblemError('agent-not-signed-in', 'Nobody is signed in to Claude Code.', `Run \`claude\` in a terminal and sign in there. ${then}`);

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
  return { ...withoutDebugger(Object.fromEntries(entries)), CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' };
}
