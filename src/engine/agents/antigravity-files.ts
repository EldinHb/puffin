import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { settingsFolders } from '../folder.ts';

// What Antigravity takes from a project, and from the user. It starts the hooks, MCP servers and
// plugins of a project by itself, and nothing turns that off. So the user has to have trusted them.

/** Skills and rules are only text for the model. */
const ONLY_TEXT = new Set(['skills', 'rules', 'node_modules', '.git']);
const MOST = 500;
const MAX_SIZE = 1024 * 1024;

/** The files that can start something, with a fingerprint of each, by their path from the folder. */
export function antigravityFiles(folder: string): Map<string, string> {
  const found = new Map<string, string>();
  const look = (path: string, isAgent: boolean, depth: number) => {
    try {
      const stat = statSync(path); // Follows links, as Antigravity does. Nothing of what is in it is shown.
      if (stat.isDirectory()) {
        if (depth > 6) return;
        for (const name of readdirSync(path).sort()) if (!ONLY_TEXT.has(name)) look(join(path, name), isAgent || name === 'agents', depth + 1);
      } else if ((isAgent || path.endsWith('.json')) && found.size < MOST) {
        const text = stat.size > MAX_SIZE ? `${stat.size} ${stat.mtimeMs}` : readFileSync(path);
        found.set(relative(folder, path), createHash('sha256').update(text).digest('hex'));
      }
    } catch {
      // It is not there, or Antigravity cannot read it either.
    }
  };
  for (const from of settingsFolders(folder)) for (const name of ['.agents', '.agent']) look(join(from, name), false, 0);
  return found;
}

/** The first file of a chat's copy that is not as the user trusted it in their own folder. */
export function notAsTrusted(copy: string, origin: string): string | undefined {
  const trusted = antigravityFiles(origin);
  return [...antigravityFiles(copy)].find(([path, fingerprint]) => trusted.get(path) !== fingerprint)?.[0];
}

/** Where it keeps its settings and conversations. */
export const antigravityHome = () => join(homedir(), '.gemini');

/** What in there decides what it may do and starts, also in a turn after this one. */
export const antigravitySettings = () => ['config', 'GEMINI.md', 'plugins', ...['settings.json', 'hooks.json', 'plugins'].map((name) => `antigravity-cli/${name}`)].map((name) => join(antigravityHome(), name));

export interface UserSettings {
  /** As its list of models names it. */
  model?: string;
  toolPermission?: string;
  permissions?: unknown;
}

/** Whether Antigravity still has the memory of it. */
export const hasConversation = (id: string) => existsSync(join(antigravityHome(), 'antigravity-cli/conversations', `${id}.db`));

export const userSettings = (home = antigravityHome()) => readJson(join(home, 'antigravity-cli/settings.json')) as UserSettings;

/** The commands that hooks of the user or the project start, in the shape that `hookScripts` reads. */
export function hooksFor(folder: string): { all: { hooks: object[] }[] } {
  const files = [join(antigravityHome(), 'config/hooks.json'), ...[...antigravityFiles(folder).keys()].filter((path) => path.endsWith('hooks.json')).map((path) => join(folder, path))];
  const commands = (value: unknown): string[] => {
    if (typeof value !== 'object' || value === null) return [];
    const { command } = value as { command?: unknown };
    return [...(typeof command === 'string' ? [command] : []), ...Object.values(value).flatMap(commands)];
  };
  return { all: [{ hooks: files.flatMap((path) => commands(readJson(path))).map((command) => ({ type: 'command', command })) }] };
}

export function readJson(path: string): object {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof value === 'object' && value !== null ? value : {};
  } catch {
    return {}; // Antigravity says what is wrong with it.
  }
}
