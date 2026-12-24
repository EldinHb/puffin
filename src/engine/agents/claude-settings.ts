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

const KEPT = [
  // Signing in.
  'apiKeyHelper', 'customHeadersHelper', 'proxyAuthHelper', 'awsCredentialExport', 'awsAuthRefresh', 'gcpAuthRefresh', 'otelHeadersHelper',
  'forceLoginMethod', 'forceLoginGatewayUrl', 'forceLoginOrgUUID', 'inferenceIdpOidc',
  // How it answers and writes.
  'language', 'outputStyle', 'attribution', 'includeCoAuthoredBy', 'includeGitInstructions', 'alwaysThinkingEnabled', 'effortLevel',
  'availableModels', 'modelOverrides', 'cleanupPeriodDays', 'respectGitignore', 'claudeMdExcludes', 'bashOutputMaxChars', 'autoCompactEnabled',
  // Which skills there are.
  'skillOverrides', 'disableBundledSkills',
];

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
    for (const key of KEPT) if (settings[key] !== undefined) checked[key] = settings[key];
    for (const [name, value] of Object.entries(object(settings.env))) {
      const isKept = SIGN_IN.test(name) || (index === 0 && !name.startsWith('CLAUDE'));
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
