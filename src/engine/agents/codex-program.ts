import { homedir } from 'node:os';
import { join } from 'node:path';
import { ProblemError } from '../../protocol/index.ts';
import { shellEnv } from '../shell-env.ts';
import { compareVersions, findProgram, versionOf, withoutDebugger, type AgentProgram } from './program.ts';

/** The version that all of this was tried with. */
export const TESTED = [0, 177, 4];
/** Not tried with older ones. They may not stop for our hook. */
const OLDEST = [0, 177, 0];

/** Set when Puffin was started from inside a Codex session; they would tie ours to that one. */
const OUTER_SESSION = /^CODEX_(THREAD_ID|SANDBOX.*|SESSION.*|INTERNAL.*|CI|MANAGED.*|TURN.*)$/;

export async function findCodex(): Promise<AgentProgram> {
  const env = await shellEnv();
  const path = findProgram('codex', env.PATH);
  if (!path) throw new ProblemError('agent-not-installed', 'Codex is not installed on this computer.', 'Install it with `npm install -g @openai/codex`. Puffin notices it by itself.');
  return { path, env: withoutDebugger(Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !OUTER_SESSION.test(entry[0])))) };
}

/** Gives a warning for a version that we did not try. */
export async function checkCodex(program: AgentProgram): Promise<string[]> {
  const version = await versionOf(program);
  if (compareVersions(version, OLDEST) < 0) throw new ProblemError('agent-unavailable', `Codex ${version.join('.')} is too old for Puffin.`, 'Run `codex update` in a terminal.');
  if (compareVersions(version.slice(0, 2), TESTED.slice(0, 2)) <= 0) return [];
  return [`Puffin was tested with Codex ${TESTED.join('.')}, and you have ${version.join('.')}. When something is off, that can be why.`];
}

/** `then` is what the user does after signing in. */
export const notSignedIn = (then = 'Then choose Continue.') => new ProblemError('agent-not-signed-in', 'Nobody is signed in to Codex.', `Run \`codex login\` in a terminal and sign in there. ${then}`);

export const codexHome = (env: Record<string, string>) => env.CODEX_HOME || join(homedir(), '.codex');

/** Dollars for a million tokens: read, from the cache, written to the cache, answered. From OpenAI's price list of 24 December 2026. */
const PRICES: Record<string, [input: number, cached: number, written: number, output: number]> = {
  'gpt-6.3-astra': [8, 0.4, 10, 40],
  'gpt-6.2-astra': [8, 0.4, 10, 40],
  'gpt-6.2-sol': [2, 0.1, 2.5, 10],
  'gpt-6.1-terra': [1, 0.05, 1.25, 5],
  'gpt-6.1-sol': [2, 0.1, 2.5, 10],
  'gpt-6-astra': [10, 1, 12.5, 50],
  'gpt-6-sol': [2, 0.2, 2.5, 10],
  'gpt-6-luna': [0.1, 0.01, 0.125, 0.5],
  'gpt-5.6-sol': [5, 0.5, 6.25, 30],
  'gpt-5.6-terra': [2, 0.2, 2.5, 12],
  'gpt-5.6-luna': [0.2, 0.02, 0.25, 1.2],
};
/** A call with more than this costs twice as much for what it reads, and half more for its answer. */
const LONG = 272_000;

export const hasPrice = (model: string) => Object.hasOwn(PRICES, model);

/** What Codex counts. The input has the tokens of the cache in it. */
export interface Tokens {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
}

/** What one call of the model would cost with an API key, or null when we do not know its price. */
export function dollarsFor(model: string, { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens }: Tokens): number | null {
  if (!hasPrice(model)) return null;
  const [input, cached, written, output] = PRICES[model]!;
  const isLong = inputTokens > LONG;
  const read = (inputTokens - cachedInputTokens - cacheWriteInputTokens) * input + cachedInputTokens * cached + cacheWriteInputTokens * written;
  return (read * (isLong ? 2 : 1) + outputTokens * output * (isLong ? 1.5 : 1)) / 1e6;
}
