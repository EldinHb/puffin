import { lstatSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { StepItem } from '../../protocol/index.ts';

export type ToolInput = Record<string, unknown>;

export interface ToolDescription {
  action: StepItem['action'];
  title: string;
  detail: string | null;
  /** What the agent itself says about it. */
  note: string | null;
  /** Not a step for the user, such as the agent's own notes. */
  hidden?: boolean;
}

/** The tool that `claude` gets from us. */
export const PUSH_TOOL = 'mcp__puffin__push';
const MAX_OUTPUT = 20_000;
const HIDDEN = new Set(['AskUserQuestion', 'TodoWrite', 'ToolSearch', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate']);

/** A tool call of Claude Code in words. The titles are ours: the agent does not write what the user decides on. */
export function describeTool(folder: string, tool: string, input: ToolInput): ToolDescription {
  const text = (name: string) => (typeof input[name] === 'string' ? input[name] : null);
  const path = shortPath(folder, text('file_path') ?? text('notebook_path') ?? text('path'));
  const describe = (action: StepItem['action'], title: string, detail: string | null, note: string | null = null) => ({ action, title, detail, note });
  if (HIDDEN.has(tool)) return { ...describe('other', tool, null), hidden: true };
  switch (tool) {
    case 'Bash':
      return describe('command', 'Run a command', text('command'), text('description'));
    case 'Read':
      return describe('read', 'Read a file', path);
    case 'Edit':
      return describe('edit', input.replace_all === true ? 'Change every match in a file' : 'Change a file', path);
    case 'Write':
      return describe('edit', 'Write a file', path);
    case 'NotebookEdit':
      return describe('edit', NOTEBOOK_TITLES[text('edit_mode') ?? 'replace'] ?? 'Change a notebook', path);
    case 'Glob':
      return describe('search', 'Find files', text('pattern'));
    case 'Grep':
    case 'LSP':
      return describe('search', 'Search the code', text('pattern') ?? path);
    case 'WebSearch':
      return describe('web', 'Search the web', text('query'));
    case 'WebFetch':
      return describe('web', 'Read a web page', text('url'));
    case 'SandboxNetworkAccess':
      return describe('web', 'Connect to a network address', text('host'));
    case 'Task':
    case 'Agent':
      return describe('other', 'Ask a helper agent', null, text('description'));
    case PUSH_TOOL:
      return describe('other', 'Ask to push', text('branch'));
    default:
      return describe('other', tool, null);
  }
}

const NOTEBOOK_TITLES: Record<string, string> = {
  replace: 'Change a cell in a notebook',
  insert: 'Add a cell to a notebook',
  delete: 'Delete a cell from a notebook',
};

/** Everything that decides what a tool does, for an approval. The agent's own description is not part of that. */
export function approvalDetail(folder: string, input: ToolInput, note: string | null): string {
  const text = (name: string | undefined) => (name !== undefined && typeof input[name] === 'string' ? input[name] : null);
  const first = (...names: string[]) => names.find((name) => text(name));
  const main = first('command', 'file_path', 'notebook_path', 'host', 'url', 'query');
  const added = first('new_string', 'content', 'new_source');
  const change = [marked('- ', text('old_string')), marked('+ ', text(added))].filter(Boolean).join('\n');
  const parts = [main?.endsWith('_path') ? shortPath(folder, text(main)) : text(main), change];
  // Every other field is shown by its name.
  const shown = new Set([main, added, text('old_string') ? 'old_string' : undefined]);
  const others = Object.entries(input)
    .filter(([name, value]) => !shown.has(name) && value !== undefined && !(name === 'description' && value === note))
    .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`);
  return [...parts, others.join('\n')].filter(Boolean).join('\n\n') || 'It has no options.';
}

/**
 * Asks before a file outside the project is written, and before files that can run commands are:
 * git's own and Claude's settings. A link inside the project may lead out of it.
 */
export function leavesFolder(folder: string, tool: string, input: ToolInput): string | null {
  if (!['Edit', 'Write', 'NotebookEdit'].includes(tool)) return null;
  const path = pathOf(folder, input);
  if (path === null) return null;
  if (!isInside(folder, path)) return 'The file is outside the project.';
  const parts = relative(folder, path).toLowerCase().split(sep);
  if (parts.includes('.git')) return 'Git’s own files can run commands.';
  if (parts.includes('.claude')) return 'Claude’s own files can run commands.';
  return null;
}

/** True when a tool names something in this folder, or the folder itself. */
export function reaches(target: string, folder: string, input: ToolInput): boolean {
  const path = pathOf(folder, input);
  return path !== null && isInside(target, path);
}

function pathOf(folder: string, input: ToolInput): string | null {
  const named = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof named !== 'string') return null;
  const home = /^~(?=\/|$)/.test(named) ? homedir() + named.slice(1) : named;
  return realPath(resolve(folder, home));
}

function isInside(folder: string, path: string): boolean {
  // The disk does not tell capitals apart.
  const inside = relative(folder.toLowerCase(), path.toLowerCase());
  return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** Tool output is text, or a list of parts of which only the text is shown. */
export function outputOf(content: unknown): string | null {
  const parts = Array.isArray(content) ? (content as { type: string; text?: string }[]) : [{ type: 'text', text: content as string | undefined }];
  const text = parts.map((part) => (part.type === 'text' ? (part.text ?? '') : `[${part.type}]`)).join('\n');
  if (text.length <= MAX_OUTPUT) return text || null;
  return `${text.slice(0, MAX_OUTPUT)}\n… ${text.length - MAX_OUTPUT} more characters`;
}

function shortPath(folder: string, path: string | null): string | null {
  if (path === null) return null;
  const inside = relative(folder, resolve(folder, path));
  return inside.startsWith('..') || isAbsolute(inside) ? path : inside || '.';
}

/** The real place of a file that may not exist yet. Also follows a link to something that is not there. */
function realPath(path: string, links = 0): string {
  const parent = dirname(path);
  if (parent === path) return path;
  const here = join(realPath(parent, links), basename(path));
  if (!lstatSync(here, { throwIfNoEntry: false })?.isSymbolicLink()) return here;
  if (links > 40) return sep; // A circle leads nowhere, so not into the project either.
  return realPath(resolve(dirname(here), readlinkSync(here)), links + 1);
}

const marked = (mark: string, text: string | null) => text && text.split('\n').map((line) => mark + line).join('\n');
