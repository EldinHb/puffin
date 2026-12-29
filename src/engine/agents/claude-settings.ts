import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { ProblemError } from '../../protocol/index.ts';
import { settingsFolders } from '../folder.ts';
import { isInside } from '../paths.ts';

// `claude` does not read settings files itself. It gets a copy, so that Puffin's mode for the chat
// counts, hooks run in the project, and a project cannot do more than what is listed here. From the
// user's own settings everything counts, as in a terminal. A setting that is new in `claude` does
// nothing in a project until it is added.

type Json = Record<string, unknown>;

export interface CheckedSettings extends Json {
  env: Record<string, string>;
  hooks: Record<string, unknown[]>;
  permissions: Json & { allow: string[]; deny: string[]; ask: string[]; additionalDirectories: string[] };
  /** The user's own, for when Puffin does not ask for a sandbox. */
  sandbox: Json | undefined;
  /** What makes Puffin's sandbox stricter, from the user and the project. */
  limits: {
    network: { deniedDomains: string[] };
    filesystem: { denyRead: string[]; denyWrite: string[] };
    credentials: { preset: 'standard'; files: { path: string; mode: 'deny' }[]; envVars: { name: string; mode: 'deny' }[] };
  };
}

/** How it answers and writes, and which skills there are. Of a project, only this counts. */
const FROM_ALL = [
  'language', 'outputStyle', 'attribution', 'includeCoAuthoredBy', 'includeGitInstructions', 'alwaysThinkingEnabled', 'effortLevel',
  'respectGitignore', 'claudeMdExcludes', 'bashOutputMaxChars', 'autoCompactEnabled', 'skillOverrides', 'disableBundledSkills',
];
/** Only from the user: ways to sign in, which can start programs, and what decides where the conversation goes. The trust question names these. */
const FROM_USER = [
  'apiKeyHelper', 'customHeadersHelper', 'proxyAuthHelper', 'awsCredentialExport', 'awsAuthRefresh', 'gcpAuthRefresh', 'otelHeadersHelper',
  'forceLoginMethod', 'forceLoginGatewayUrl', 'forceLoginOrgUUID', 'inferenceIdpOidc', 'availableModels', 'modelOverrides', 'cleanupPeriodDays',
];
/** The variables that a project may set. None of them names an address, a key, a file or a program. */
const PROJECT_ENV = new Set([
  'BASH_DEFAULT_TIMEOUT_MS', 'BASH_MAX_TIMEOUT_MS', 'MAX_THINKING_TOKENS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS', 'NODE_ENV', 'CI', 'TZ', 'LANG', 'LC_ALL', 'NO_COLOR', 'FORCE_COLOR',
]);

/** These can say yes to a tool, or change what it does after the user saw it. A project may not. */
const ANSWERING_HOOKS = ['PreToolUse', 'PermissionRequest', 'PermissionDenied'];
/** Handled one by one below, or by Puffin: plugins come as copies, the mode belongs to the chat. */
const NOT_COPIED = new Set(['env', 'hooks', 'disableAllHooks', 'permissions', 'sandbox', 'enabledPlugins', 'extraKnownMarketplaces', 'statusLine', 'subagentStatusLine', 'enableAllProjectMcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers', 'useAutoModeDuringPlan']);

/** Keys an agent could push with. */
export const PUSH_KEYS = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'SSH_AUTH_SOCK', 'SSH_AGENT_PID'];
export const settingsFolder = (env: Record<string, string>) => env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

/** The user's own settings, and then the project's as the user trusted them. A later one wins. */
export function checkedSettings(env: Record<string, string>, projectSettings: string[]): CheckedSettings {
  return check(readOwn(env, 'settings.json') || '{}', projectSettings);
}

/** Only how the user signs in: for a question that gets nothing else of them. */
export function signInSettings(env: Record<string, string>): Json {
  const own = parse(readOwn(env, 'settings.json') || '{}', 'settings.json');
  return Object.fromEntries([...FROM_USER, 'env'].flatMap((key) => (own[key] === undefined ? [] : [[key, own[key]]])));
}

/** Only what a project says. The user can still turn all hooks off. */
export function projectSettings(env: Record<string, string>, texts: string[]): CheckedSettings {
  return check(JSON.stringify({ disableAllHooks: hasNoHooks(env) }), texts);
}

/** The user's own instructions. `claude` only reads those itself together with the settings beside them. */
export const ownInstructions = (env: Record<string, string>): string => readOwn(env, 'CLAUDE.md');

/** The instructions of a repository beside the one where `claude` starts, which it does not read there. */
export const besideInstructions = (origin: string, folder: string): string[] => [
  ...settingsFolders(folder).flatMap((from) => ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'].flatMap((name) => {
    const text = readFile(join(from, name));
    return text ? [`From ${join(from, name)}:\n\n${text}`] : [];
  })),
  ...leftOutInstructions(origin, folder),
];

/**
 * Instructions that `claude` would read in the user's folder and cannot find from a copy of it: files
 * that git ignores, such as CLAUDE.local.md, and those in the folders above the repository. Without a copy: all of them.
 */
export function leftOutInstructions(origin: string, folder: string | null): string[] {
  if (origin === folder) return [];
  const found: string[] = [];
  const top = settingsFolders(origin)[0]!;
  for (let from = origin; ; from = dirname(from)) {
    const inCopy = folder !== null && isInside(top, from) ? resolve(folder, relative(origin, from)) : null;
    // A folder above both is read all the same.
    if (inCopy !== null || folder === null || !isInside(from, folder)) {
      for (const name of ['CLAUDE.local.md', '.claude/CLAUDE.md', 'CLAUDE.md']) {
        const text = inCopy !== null && existsSync(join(inCopy, name)) ? '' : readFile(join(from, name));
        if (text) found.unshift(`From ${join(from, name)}:\n\n${text}`);
      }
    }
    if (dirname(from) === from) return found;
  }
}

export function check(own: string, projectSettings: string[]): CheckedSettings {
  const user = parse(own, 'your Claude settings');
  const projects = projectSettings.map((text) => parse(text, 'the Claude settings of this project'));
  const { defaultMode, ...permissions } = object(user.permissions);
  void defaultMode; // The chat has a mode.
  const checked: CheckedSettings = {
    ...Object.fromEntries(Object.entries(user).filter(([name]) => !NOT_COPIED.has(name))),
    env: {},
    hooks: {},
    permissions: { ...permissions, allow: [], deny: [], ask: [], additionalDirectories: texts(permissions.additionalDirectories) },
    sandbox: user.sandbox === undefined ? undefined : object(user.sandbox),
    limits: {
      network: { deniedDomains: [] },
      filesystem: { denyRead: [], denyWrite: [] },
      credentials: { preset: 'standard', files: [], envVars: [] },
    },
    enableAllProjectMcpServers: true, // The trust question named them.
    disabledMcpjsonServers: [user, ...projects].flatMap((one) => texts(one.disabledMcpjsonServers)),
    useAutoModeDuringPlan: false, // A plan changes nothing, also not what a model judges to be safe.
  };
  for (const settings of [user, ...projects]) {
    const isUser = settings === user;
    if (!isUser) for (const key of FROM_ALL) if (settings[key] !== undefined) checked[key] = settings[key];
    for (const [name, value] of Object.entries(object(settings.env))) if (isUser || PROJECT_ENV.has(name)) checked.env[name] = String(value);
    for (const [event, hooks] of Object.entries(object(settings.hooks))) {
      if ((isUser || !ANSWERING_HOOKS.includes(event)) && Array.isArray(hooks)) checked.hooks[event] = [...(checked.hooks[event] ?? []), ...(hooks as unknown[])];
    }
    for (const kind of ['allow', 'deny', 'ask'] as const) checked.permissions[kind].push(...texts(object(settings.permissions)[kind]));
    const { network, filesystem, credentials } = checked.limits;
    const given = object(settings.sandbox);
    network.deniedDomains.push(...texts(object(given.network).deniedDomains));
    filesystem.denyRead.push(...texts(object(given.filesystem).denyRead));
    filesystem.denyWrite.push(...texts(object(given.filesystem).denyWrite));
    const { files, envVars } = object(given.credentials);
    credentials.files.push(...texts(list(files).map((file) => object(file).path)).map((path) => ({ path, mode: 'deny' as const })));
    credentials.envVars.push(...texts(list(envVars).map((one) => object(one).name)).map((name) => ({ name, mode: 'deny' as const })));
  }
  // Passing this on would turn off Puffin's own hook too, which asks before a push.
  if (user.disableAllHooks === true) checked.hooks = {};
  return checked;
}

/** Modes that the user turned off for themselves, by the name Puffin gives them. */
export function modesTurnedOff(env: Record<string, string>): string[] {
  const own = parse(readOwn(env, 'settings.json') || '{}', 'your Claude settings');
  const permissions = object(own.permissions);
  return [
    ...(own.disableAutoMode === 'disable' || permissions.disableAutoMode === 'disable' ? ['auto'] : []),
    ...(permissions.disableBypassPermissionsMode === 'disable' ? ['full'] : []),
  ];
}

/** The user wants no hooks, so also none of plugins. */
export const hasNoHooks = (env: Record<string, string>) => parse(readOwn(env, 'settings.json') || '{}', 'your Claude settings').disableAllHooks === true;

/** The plugins that the user turned on or off, by their full name. */
export const ownPlugins = (env: Record<string, string>): Record<string, unknown> => object(parse(readOwn(env, 'settings.json') || '{}', 'your Claude settings').enabledPlugins);

/** What a project lets the agent do without a question. */
export const allowRules = (text: string): string[] => texts(object(parse(text, 'the Claude settings of this project').permissions).allow);

/** The MCP servers in these files, by name. A later file wins. */
export function serversIn(files: string[]): Record<string, Json> {
  const all = files.flatMap((text) => Object.entries(object(parse(text, 'the .mcp.json of this project').mcpServers)));
  return Object.fromEntries(all.map(([name, server]) => [name, object(server)]));
}

/**
 * The user's own MCP servers for all projects, as they are. `claude` only reads those itself together
 * with the user's settings; the ones for this project alone and those of their account it does read.
 */
export function ownServers(env: Record<string, string>, folder: string): Record<string, Json> {
  const all = ownRecord(env);
  const here = object(object(all.projects)[folder]);
  const others = [...Object.keys(object(here.mcpServers)), ...texts(here.disabledMcpServers)];
  return Object.fromEntries(Object.entries(object(all.mcpServers)).flatMap(([name, server]) => (others.includes(name) ? [] : [[name, object(server)]])));
}

function ownRecord(env: Record<string, string>): Json {
  const text = readFile(join(env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'));
  return text ? parse(text, 'your .claude.json') : {};
}

/** The address of who is signed in, which `claude` tells its model. */
export function ownEmail(env: Record<string, string>): string | undefined {
  const { emailAddress } = object(ownRecord(env).oauthAccount);
  return typeof emailAddress === 'string' ? emailAddress : undefined;
}

/** What is in the settings of a project and only counts in those of the user. Names only: a value can be a secret. */
export function notFromProject(text: string): string[] {
  const settings = parse(text, 'the Claude settings of this project');
  const { defaultMode, additionalDirectories } = object(settings.permissions);
  return [
    ...FROM_USER.filter((key) => settings[key] !== undefined),
    ...(defaultMode === undefined ? [] : ['permissions.defaultMode']),
    ...(additionalDirectories === undefined ? [] : ['permissions.additionalDirectories']),
    ...Object.keys(object(settings.env)).filter((name) => !PROJECT_ENV.has(name)).map((name) => `env.${name}`),
  ];
}

const readOwn = (env: Record<string, string>, name: string) => readFile(join(settingsFolder(env), name));

function readFile(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw new ProblemError('agent-unavailable', `Puffin cannot read your ${basename(path)} for Claude Code.`, 'Check who may read it.');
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
  throw new ProblemError('invalid', `Puffin cannot read ${what}, because it is not valid JSON.`, 'Correct the file, then try again.');
}

const object = (value: unknown): Json => (typeof value === 'object' && value !== null ? (value as Json) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const texts = (value: unknown): string[] => list(value).filter((one) => typeof one === 'string');
