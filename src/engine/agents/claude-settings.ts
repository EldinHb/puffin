import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ProblemError } from '../../protocol/index.ts';

// `claude` does not read settings files itself, because a setting in there can open the sandbox or
// answer a question that is for the user. It gets a copy with only what is listed here. So a
// setting that is new in `claude` does nothing until it is added.

type Json = Record<string, unknown>;

export interface CheckedSettings extends Json {
  env: Record<string, string>;
  hooks: Record<string, unknown[]>;
  permissions: { deny: string[]; ask: string[] };
  sandbox: {
    network: { deniedDomains: string[] };
    filesystem: { denyRead: string[]; denyWrite: string[] };
    credentials: { preset: 'standard'; files: { path: string; mode: 'deny' }[]; envVars: { name: string; mode: 'deny' }[] };
  };
}

/** How it answers and writes, and which skills there are. A project may say this too. */
const FROM_ALL = [
  'language', 'outputStyle', 'attribution', 'includeCoAuthoredBy', 'includeGitInstructions', 'alwaysThinkingEnabled', 'effortLevel',
  'respectGitignore', 'claudeMdExcludes', 'bashOutputMaxChars', 'autoCompactEnabled', 'skillOverrides', 'disableBundledSkills',
];
/** Only from the user: ways to sign in, which can start programs, and what decides where the conversation goes. */
const FROM_USER = [
  'apiKeyHelper', 'customHeadersHelper', 'proxyAuthHelper', 'awsCredentialExport', 'awsAuthRefresh', 'gcpAuthRefresh', 'otelHeadersHelper',
  'forceLoginMethod', 'forceLoginGatewayUrl', 'forceLoginOrgUUID', 'inferenceIdpOidc', 'availableModels', 'modelOverrides', 'cleanupPeriodDays',
];
/** The variables that a project may set. None of them names an address, a key, a file or a program. */
const PROJECT_ENV = new Set([
  'BASH_DEFAULT_TIMEOUT_MS', 'BASH_MAX_TIMEOUT_MS', 'MAX_THINKING_TOKENS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'NODE_ENV', 'CI', 'TZ', 'LANG', 'LC_ALL', 'NO_COLOR', 'FORCE_COLOR',
]);

/** These can say yes to a tool, or change what it does after the user saw it. */
const ANSWERING_HOOKS = ['PreToolUse', 'PermissionRequest', 'PermissionDenied'];

/** Keys an agent could push with. */
export const PUSH_KEYS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'SSH_AUTH_SOCK', 'SSH_AGENT_PID'];
/** What the way to sign in is made of. */
const SIGN_IN = /^(ANTHROPIC_|AWS_|GOOGLE_|GCLOUD_|CLOUDSDK_|CLOUD_ML_REGION$|VERTEX_|AZURE_|CLAUDE_CODE_(USE_|SKIP_\w+_AUTH$|OAUTH_|API_KEY_|CLIENT_)|DISABLE_PROMPT_CACHING|API_TIMEOUT_MS$)/;

export const settingsFolder = (env: Record<string, string>) => env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

/** The user's own settings, and then the project's as the user trusted them. A later one wins. */
export function checkedSettings(env: Record<string, string>, projectSettings: string[]): CheckedSettings {
  return check(readOwn(env, 'settings.json') || '{}', projectSettings);
}

/** The user's own instructions. `claude` only reads those itself together with the settings beside them. */
export const ownInstructions = (env: Record<string, string>): string => readOwn(env, 'CLAUDE.md');

export function check(own: string, projectSettings: string[]): CheckedSettings {
  const all = [parse(own, 'your Claude settings'), ...projectSettings.map((text) => parse(text, 'the Claude settings of this project'))];
  const checked: CheckedSettings = {
    env: {},
    hooks: {},
    permissions: { deny: [], ask: [] },
    sandbox: {
      network: { deniedDomains: [] },
      filesystem: { denyRead: [], denyWrite: [] },
      credentials: { preset: 'standard', files: [], envVars: [] },
    },
  };
  const { permissions, sandbox } = checked;
  for (const [index, settings] of all.entries()) {
    const isUser = index === 0;
    for (const key of isUser ? [...FROM_ALL, ...FROM_USER] : FROM_ALL) if (settings[key] !== undefined) checked[key] = settings[key];
    for (const [name, value] of Object.entries(object(settings.env))) {
      const isKept = isUser ? SIGN_IN.test(name) || !name.startsWith('CLAUDE') : PROJECT_ENV.has(name);
      if (isKept && !PUSH_KEYS.includes(name)) checked.env[name] = String(value);
    }
    for (const [event, hooks] of Object.entries(object(settings.hooks))) {
      if (!ANSWERING_HOOKS.includes(event) && Array.isArray(hooks)) checked.hooks[event] = [...(checked.hooks[event] ?? []), ...(hooks as unknown[])];
    }
    // Only what makes it stricter.
    permissions.deny.push(...texts(object(settings.permissions).deny));
    permissions.ask.push(...texts(object(settings.permissions).ask));
    const given = object(settings.sandbox);
    sandbox.network.deniedDomains.push(...texts(object(given.network).deniedDomains));
    sandbox.filesystem.denyRead.push(...texts(object(given.filesystem).denyRead));
    sandbox.filesystem.denyWrite.push(...texts(object(given.filesystem).denyWrite));
    const { files, envVars } = object(given.credentials);
    sandbox.credentials.files.push(...texts(list(files).map((file) => object(file).path)).map((path) => ({ path, mode: 'deny' as const })));
    sandbox.credentials.envVars.push(...texts(list(envVars).map((one) => object(one).name)).map((name) => ({ name, mode: 'deny' as const })));
  }
  return checked;
}

/** What is in the settings of a project and only counts in those of the user. Names only: a value can be a secret. */
export function notFromProject(text: string): string[] {
  const settings = parse(text, 'the Claude settings of this project');
  return [...FROM_USER.filter((key) => settings[key] !== undefined), ...Object.keys(object(settings.env)).filter((name) => !PROJECT_ENV.has(name)).map((name) => `env.${name}`)];
}

function readOwn(env: Record<string, string>, name: string): string {
  try {
    return readFileSync(join(settingsFolder(env), name), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw new ProblemError('agent-unavailable', `Puffin cannot read your ${name} for Claude Code.`, 'Check who may read it.');
  }
}

/** A file that cannot be read may hold a limit, so the agent does not start without it. */
function parse(text: string, what: string): Json {
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Json;
  } catch {
    // Explained below.
  }
  throw new ProblemError('invalid', `Puffin cannot read ${what}, because it is not valid JSON.`, 'Correct settings.json, then try again.');
}

const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const texts = (value: unknown): string[] => list(value).filter((one) => typeof one === 'string');
