import { existsSync } from 'node:fs';
import { basename, isAbsolute, join, matchesGlob, relative, resolve } from 'node:path';
import { sendingsIn } from '../guard.ts';
import { isInside, realPath } from '../paths.ts';
import { readScript, RESERVED } from '../shell.ts';
import { changedFile, hostOf, type ToolInput } from './claude-tools.ts';

// `claude` has one set of rules for a session. With several repositories, what is allowed in one may
// not count in another, so Puffin judges those rules itself. It only says yes when it is certain where
// something happens; the rest is asked. What is denied or asked in one repository goes to `claude`.

const FILE_TOOLS = /^(Read|Edit|Write|NotebookEdit|Glob|Grep)\((.*)\)$/s;

/** Rules of a repository in which the agent does not start: their paths begin there. */
export const placedRules = (folder: string, rules: string[]): string[] =>
  rules.flatMap((rule) => {
    const [, tool, path] = FILE_TOOLS.exec(rule) ?? [];
    if (path === undefined || /^(\/\/|~)/.test(path)) return [rule];
    const inside = path.replace(/^\.?\//, '');
    // Without a slash in front it counts at any depth.
    return [`${tool}(/${folder}/${inside})`, ...(path === inside ? [`${tool}(/${folder}/**/${inside})`] : [])];
  });

/** The one folder of these in which all of a command happens, with what it does there, or null when that is not certain. */
export function placeOf(source: string, cwd: string, folders: string[]): { folder: string; commands: string[]; rest: string } | null {
  let at = cwd;
  let rest = source.trim();
  // Only like this it is certain that what follows runs there.
  const [, to, after] = /^cd\s+("[^"$`\\]+"|'[^']+'|[^\s"'$`\\;&|()<>*?[\]{}~]+)\s*&&\s*([^]+)$/.exec(rest) ?? [];
  if (to && after) {
    at = resolve(cwd, to.replace(/^(["'])(.*)\1$/s, '$2'));
    rest = after;
  }
  at = realPath(at);
  const folder = folders.find((one) => isInside(one, at));
  if (!folder || !existsSync(at)) return null;
  const { commands, complete } = readScript(rest);
  if (!complete || !commands.length) return null;
  const found: string[] = [];
  for (const { words, writes } of commands) {
    const texts = words.map(({ text }) => text);
    if (!writes.every(({ text, known }) => known && text === '/dev/null')) return null;
    if (!texts.length) continue; // Between two signs, such as && and a new line.
    if (!words.every(({ known, pattern }) => known || pattern)) return null;
    if (RESERVED.has(texts[0]!) || /^(cd|pushd|popd|eval|exec|command|builtin|source|\.)$/.test(texts[0]!)) return null;
    // An option such as --prefix=../web can make it work in another one.
    const paths = texts.flatMap((text) => [text, ...text.split('=').slice(1), text.replace(/^-\w/, '')]).filter((text) => text.includes('/') || text.includes('..'));
    if (paths.some((path) => folders.some((one) => one !== folder && isInside(one, realPath(resolve(at, path)))))) return null;
    found.push(texts.join(' '));
  }
  return found.length ? { folder, commands: found, rest } : null;
}

/** Whether the rules of the repository in `folder` allow this without a question. */
export function isAllowed(rules: string[], folder: string, folders: string[], name: string, input: ToolInput, cwd: string): boolean {
  const of = (tool: string) => rules.flatMap((rule) => (rule === tool ? [null] : rule.startsWith(`${tool}(`) && rule.endsWith(')') ? [rule.slice(tool.length + 1, -1).replace(/\\([\\()])/g, '$1')] : []));
  if (name === 'Bash') {
    const place = typeof input.command === 'string' ? placeOf(input.command, cwd, folders) : null;
    return place?.folder === folder && place.commands.every((command) => of('Bash').some((rule) => rule === null || matches(rule, command)));
  }
  const file = changedFile(folder, name, input);
  if (file !== null) return isInside(folder, file) && of('Edit').some((rule) => rule === null || namesFile(rule, folder, file));
  if (name === 'WebFetch') return of(name).some((rule) => rule === null || rule === `domain:${hostOf(input)}`);
  const [, server] = /^(mcp__.+?)__/.exec(name) ?? [];
  return server !== undefined && rules.some((rule) => rule === name || rule === server || rule === `${server}__*`);
}

/** Whether one of these can let a part of this command run by itself, although Puffin cannot tell what that part does. */
export const skipsCheck = (rules: string[], source: string): boolean => {
  const words = sendingsIn(source)?.map((one) => one.words);
  // Without the words, any rule about a program that is named in it.
  if (!words) return rules.some((rule) => rule === 'Bash' || source.includes(/^Bash\((\w+)/.exec(rule)?.[1] ?? '\n'));
  return rules.some((rule) => {
    const [, content] = /^Bash(?:\((.*)\))?$/s.exec(rule) ?? [undefined, null];
    return content === undefined ? rule === 'Bash' : content !== null && words.some((some) => matches(content, some.map(({ text, known }) => (known ? text : '\u0000')).join(' ')));
  });
};

/** As `claude` reads it: a star stands for anything, and at the end also for nothing. */
function matches(rule: string, command: string): boolean {
  const pattern = rule.replace(/:\*$/, ' *');
  const parts = pattern.replace(/ \*$/, '').split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('[^]*')}${pattern.endsWith(' *') ? '( [^]*)?' : ''}$`).test(command);
}

function namesFile(rule: string, folder: string, file: string): boolean {
  if (rule.startsWith('//')) return matchesGlob(file, rule.slice(1));
  if (rule.startsWith('~')) return false; // Not a place in a project.
  const inside = rule.replace(/^\.?\//, '');
  const path = relative(folder, file);
  return !isAbsolute(path) && (matchesGlob(path, inside) || (rule === inside && (matchesGlob(path, join('**', inside)) || (!inside.includes('/') && matchesGlob(basename(path), inside)))));
}
