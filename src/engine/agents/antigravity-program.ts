import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ProblemError, type AgentModel, type Usage } from '../../protocol/index.ts';
import { shellEnv } from '../shell-env.ts';
import { compareVersions, findProgram, versionOf, withoutDebugger, type AgentProgram } from './program.ts';

const run = promisify(execFile);

/** The version that all of this was tried with. */
export const TESTED = [1, 6, 4];
/** Not tried with older ones. They may not stop for our hook. */
const OLDEST = [1, 6, 0];

export async function findAntigravity(): Promise<AgentProgram> {
  const env = await shellEnv();
  const path = findProgram('agy', env.PATH);
  if (!path) throw new ProblemError('agent-not-installed', 'Antigravity is not installed on this computer.', 'Install Antigravity CLI from https://antigravity.google. Puffin notices it by itself.');
  // Set when Puffin was started from inside a session of Antigravity.
  const own = Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith('ANTIGRAVITY_'));
  // Or it replaces itself while it works.
  return { path, env: { ...withoutDebugger(Object.fromEntries(own)), AGY_CLI_DISABLE_AUTO_UPDATE: '1' } };
}

/** Gives a warning for a version that we did not try. */
export async function checkAntigravity(program: AgentProgram): Promise<string[]> {
  const version = await versionOf(program);
  if (compareVersions(version, OLDEST) < 0) throw new ProblemError('agent-unavailable', `Antigravity ${version.join('.')} is too old for Puffin.`, 'Run `agy update` in a terminal.');
  if (compareVersions(version.slice(0, 2), TESTED.slice(0, 2)) <= 0) return [];
  return [`Puffin was tested with Antigravity ${TESTED.join('.')}, and you have ${version.join('.')}. When something is off, that can be why.`];
}

/** `then` is what the user does after signing in. */
export const notSignedIn = (then = 'Then choose Continue.') => new ProblemError('agent-not-signed-in', 'Nobody is signed in to Antigravity.', `Run \`agy login\` in a terminal and sign in there. ${then}`);

/** A session would tell more, but would also leave an empty conversation in the user's list. */
export async function listModels({ path, env }: AgentProgram): Promise<string> {
  try {
    return (await run(path, ['models'], { env, timeout: 30_000 })).stdout;
  } catch (error) {
    const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
    if (/sign in/i.test(stdout + stderr)) throw notSignedIn('Puffin notices it by itself.');
    throw error;
  }
}

/** Each line has a model with one of its efforts: "gemini-helium-low	Gemini Helium (Low)". The best effort for it comes first. */
export function readModels(list: string): AgentModel[] {
  const models = new Map<string, AgentModel>();
  for (const line of list.split('\n')) {
    const [, full, label] = /^([a-z][\w.-]*)\t(.+?)\s*$/.exec(line) ?? [];
    if (!full || !label) continue;
    const [, id, effort] = /^(.+)-(none|low|medium|high|xhigh|max)$/.exec(full) ?? [null, full, null];
    const known = models.get(id) ?? { id: id, name: effort ? label.replace(/ \([^)]*\)$/, '') : label, efforts: [], defaultEffortId: effort ?? null, hasPrice: Object.hasOwn(PRICES, id), withoutModes: [] };
    if (effort) known.efforts.push({ id: effort, name: effort === 'xhigh' ? 'Extra high' : effort.charAt(0).toUpperCase() + effort.slice(1) });
    models.set(id, known);
  }
  for (const { efforts } of models.values()) efforts.sort((one, other) => EFFORTS.indexOf(one.id) - EFFORTS.indexOf(other.id));
  return [...models.values()];
}
const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

/** Dollars for a million tokens: read, from the cache, answered. From Google's price list of 24 December 2026. */
const PRICES: Record<string, [input: number, cached: number, output: number]> = {
  'gemini-4-neon': [3, 0.15, 15],
  'gemini-4-carbon': [4, 0.2, 20],
  'gemini-helium': [1.5, 0.075, 7.5],
  'gemini-4-hydrogen': [1.5, 0.075, 7.5],
};

/** What Antigravity counts. The input is without the tokens of the cache, and the output with those of its thoughts. */
export interface Tokens {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens: number;
  cachedWriteTokens: number;
}

/** With what it would cost with an API key, or null when we do not know its price. */
export function usageOf(model: string, { inputTokens, outputTokens, cachedReadTokens, cachedWriteTokens }: Tokens): Usage {
  const price = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  const read = inputTokens + cachedWriteTokens;
  return { inputTokens: read + cachedReadTokens, cachedTokens: cachedReadTokens, outputTokens, dollars: price ? (read * price[0] + cachedReadTokens * price[1] + outputTokens * price[2]) / 1e6 : null };
}
