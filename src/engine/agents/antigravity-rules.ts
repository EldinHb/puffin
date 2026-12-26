import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { RUNNERS } from '../guard.ts';
import { isInside, realPath } from '../paths.ts';
import { callsIn } from '../risks.ts';
import { readScript, type Word } from '../shell.ts';
import { readJson, userSettings } from './antigravity-files.ts';
import type { AgyCall } from './antigravity-guard.ts';

// The user's own rules for Antigravity, such as command(npm test) or read_file(/secret). Puffin judges them,
// because its answer takes the place of them: "force_ask" overrules them all, and a yes of ours answers for an ask rule.

export interface UserRules {
  hasAllow: boolean;
  /** Without those of another project of the user in Antigravity: which one counts here is not certain. */
  allow: string[];
  deny: string[];
  /** Of another project of the user in Antigravity. Which one counts here is not certain. */
  denyElsewhere: string[];
  ask: string[];
}

/** From all three places where Antigravity keeps them: of the terminal, of all its apps, and of its projects. */
export function userRules(home = join(homedir(), '.gemini')): UserRules {
  const rules: UserRules = { hasAllow: false, allow: [], deny: [], denyElsewhere: [], ask: [] };
  const take = (found: unknown, isHere: boolean) => {
    const list = (name: string) => {
      const value = field(found, name);
      return Array.isArray(value) ? value.filter((rule): rule is string => typeof rule === 'string') : [];
    };
    rules.hasAllow ||= list('allow').length > 0;
    if (isHere) rules.allow.push(...list('allow'));
    (isHere ? rules.deny : rules.denyElsewhere).push(...list('deny'));
    rules.ask.push(...list('ask'));
  };
  take(userSettings(home).permissions, true);
  take(field(field(readJson(join(home, 'config/config.json')), 'userSettings'), 'globalPermissionGrants'), true);
  const projects = join(home, 'config/projects');
  for (const name of namesIn(projects)) take(field(field(readJson(join(projects, name)), 'permissionGrants'), 'permissionGrants'), name === 'default-cli-project.json');
  return rules;
}

/** Its files may have both ways of writing a name. */
function field(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const found = value as Record<string, unknown>;
  return found[name] ?? found[name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)];
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder).filter((name) => name.endsWith('.json'));
  } catch {
    return [];
  }
}

/** "maybe": it cannot be read in the call whether the rule is about it. */
export type Match = 'yes' | 'maybe' | 'no';
/** A folder in which the agent works, and that of the user for which it stands. */
export type Place = { folder: string; origin: string };

/** The first of these rules that is about this call, one that certainly is before one that may be. */
export function ruleAbout(rules: string[], call: Pick<AgyCall, 'name' | 'args' | 'cwd'>, places: Place[]): { rule: string; isCertain: boolean } | null {
  let maybe: string | null = null;
  for (const rule of rules) {
    const match = matches(rule, call, places);
    if (match === 'yes') return { rule, isCertain: true };
    if (match === 'maybe') maybe ??= rule;
  }
  return maybe === null ? null : { rule: maybe, isCertain: false };
}

/**
 * Whether the user's rules allow all of this call. A deny rule is about a call when any part of it fits, and an allow rule
 * only when nothing is left over, so in doubt this says no and the user is asked.
 */
export function isAllowed(rules: string[], call: Pick<AgyCall, 'name' | 'args' | 'cwd'>, places: Place[]): boolean {
  const { name, args } = call;
  if (name !== 'run_command') return rules.some((rule) => !(name !== 'read_file' && /^\s*read_file\b/.test(rule)) && !/_url\b/.test(rule) && matches(rule, call, places) === 'yes');
  const source = typeof args.CommandLine === 'string' ? args.CommandLine.trim() : '';
  const targets = rules.flatMap((rule) => /^\s*command\s*(?:\(([^]*)\))?\s*$/.exec(rule)?.slice(1).map((target: string | undefined) => (target ?? '*').trim()) ?? []);
  if (!source) return false;
  if (targets.some((target) => target === '*' || target === source)) return true;
  if (!isReadable(source)) return false;
  // As it is written: what `sh -c` or `env` starts is not looked into, so those need a rule of their own.
  const commands = readScript(source).commands.filter(({ words, files }) => words.length || files.length);
  return commands.length > 0 && commands.every(({ words, writes }) => {
    const said = words.map(({ text }) => text);
    return writes.every(({ text }) => text === '/dev/null') && targets.some((target) => (target.startsWith('regex:') ? byPattern(target.slice('regex:'.length), true) : byWords(target))?.(said));
  });
}

function matches(rule: string, { name, args, cwd }: Pick<AgyCall, 'name' | 'args' | 'cwd'>, places: Place[]): Match {
  const [, action, target = '*'] = /^\s*(\w+)\s*(?:\(([^]*)\))?\s*$/.exec(rule) ?? [];
  const text = (key: string) => (typeof args[key] === 'string' ? args[key] : '');
  switch (action) {
    case 'command':
    case 'unsandboxed':
      return name === 'run_command' ? ofCommand(target.trim(), text('CommandLine')) : 'no';
    case 'mcp': {
      if (name !== 'call_mcp_tool') return 'no';
      const [server, tool = '*'] = target.trim().split('/');
      return (server === '*' || server === text('ServerName')) && (tool === '*' || tool === text('ToolName')) ? 'yes' : 'no';
    }
    case 'read_file':
    case 'write_file': {
      // What may not be read, may not be written either.
      if (!['write_file', 'edit_file', ...(action === 'read_file' ? ['read_file'] : [])].includes(name)) return 'no';
      const path = realPath(resolve(cwd, text('Path')));
      return target.trim() === '*' || placesOfPath(target.trim(), places).some((one) => isInside(one, path)) ? 'yes' : 'no';
    }
    case 'read_url':
    case 'execute_url':
    case 'download_url':
      return /url|browser|navigate/.test(name) ? ofHost(target.trim(), JSON.stringify(args)) : 'no';
    default:
      return 'no'; // Antigravity ignores it too, and says so.
  }
}

/** A path of a rule, and where that is in the copies. */
function placesOfPath(target: string, places: Place[]): string[] {
  if (!target.startsWith('/') && !target.startsWith('~')) return places.map(({ folder }) => realPath(resolve(folder, target)));
  const path = realPath(target.replace(/^~(?=\/|$)/, homedir()));
  return [path, ...places.filter(({ origin }) => isInside(realPath(origin), path)).map(({ folder, origin }) => join(realPath(folder), path.slice(realPath(origin).length)))];
}

function ofHost(target: string, args: string): Match {
  if (target === '*') return 'yes';
  const hosts = [...args.matchAll(/https?:\/\/(?:[^\s"'\\/@]*@)?([^\s"'\\/?#]+)/gi)].map(([, host]) => host!.toLowerCase());
  const wanted = target.toLowerCase();
  if (!hosts.length) return 'maybe';
  return hosts.some((host) => [host, host.replace(/:\d+$/, '')].some((one) => one === wanted || one.endsWith(`.${wanted}`))) ? 'yes' : 'no';
}

/** Like Antigravity by the words at the start, and also in what `sh -c`, `$(…)` and `xargs` start. */
function ofCommand(target: string, source: string): Match {
  if (target === '*' || target === source.trim()) return 'yes';
  const fits = target.startsWith('regex:') ? byPattern(target.slice('regex:'.length)) : byWords(target);
  if (fits === null) return 'maybe';
  if (fits([source.trim()])) return 'yes';
  let isClear = isReadable(source);
  for (const found of callsIn(source)) {
    const words: Word[] = [{ text: found.program, known: true, splits: false, pattern: false }, ...found.args];
    // Any word after such a program can be the one that it starts.
    const starts = RUNNERS.has(found.program) ? words.keys() : [0];
    for (const start of starts) {
      const known = words.slice(start);
      const end = known.findIndex(({ known: isKnown }) => !isKnown);
      if (fits((end < 0 ? known : known.slice(0, end)).map(({ text }) => text))) return 'yes';
      if (end >= 0) isClear = false;
    }
  }
  return isClear ? 'no' : 'maybe';
}

function isReadable(source: string): boolean {
  try {
    const { commands, complete } = readScript(source);
    return complete && commands.every(({ words }) => words.every(({ known }) => known));
  } catch {
    return false;
  }
}

const byWords = (target: string) => {
  const wanted = target.split(/\s+/).filter(Boolean).map((word) => word.replace(/^(["'])(.*)\1$/, '$2'));
  const [program = ''] = wanted;
  // `npm` is also meant when it is called by its whole path.
  return (words: string[]) => wanted.length > 0 && wanted.every((word, index) => words[index] === word || (index === 0 && words[0] === program.split('/').at(-1)));
};

/** The whole line, or its first words. Null when it is not a pattern that we can read. */
function byPattern(pattern: string, isWhole = false): ((words: string[]) => boolean) | null {
  try {
    const whole = new RegExp(`^(?:${pattern})$`, 's');
    return (words) => isWhole ? whole.test(words.join(' ')) : words.some((_, index) => whole.test(words.slice(0, index + 1).join(' ')));
  } catch {
    return null;
  }
}
