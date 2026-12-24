import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { StepItem } from '../../protocol/index.ts';

export type ToolInput = Record<string, unknown>;

export interface ToolDescription {
  action: StepItem['action'];
  title: string;
  detail: string | null;
  /** All of it, for an approval. Left out when the detail says everything. */
  full?: string;
  /** Not a step for the user, such as the agent's own notes. */
  hidden?: boolean;
}

const MAX_OUTPUT = 20_000;
const HIDDEN = new Set(['AskUserQuestion', 'TodoWrite', 'ToolSearch', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate']);

/** A tool call of Claude Code in words. */
export function describeTool(folder: string, tool: string, input: ToolInput): ToolDescription {
  const text = (name: string) => (typeof input[name] === 'string' ? input[name] : null);
  const path = shortPath(folder, text('file_path') ?? text('notebook_path') ?? text('path'));
  if (HIDDEN.has(tool)) return { action: 'other', title: tool, detail: null, hidden: true };
  switch (tool) {
    case 'Bash':
      return {
        action: 'command',
        title: input.dangerouslyDisableSandbox === true ? 'Run a command outside the sandbox' : (text('description') ?? 'Run a command'),
        detail: text('command'),
      };
    case 'Read':
      return { action: 'read', title: 'Read a file', detail: path };
    case 'Edit':
      return { action: 'edit', title: 'Change a file', detail: path, full: `${path}\n\n${marked('- ', text('old_string'))}\n${marked('+ ', text('new_string'))}` };
    case 'Write':
      return { action: 'edit', title: 'Write a file', detail: path, full: `${path}\n\n${marked('+ ', text('content'))}` };
    case 'NotebookEdit':
      return { action: 'edit', title: 'Change a notebook', detail: path, full: `${path}\n\n${marked('+ ', text('new_source'))}` };
    case 'Glob':
      return { action: 'search', title: 'Find files', detail: text('pattern') };
    case 'Grep':
    case 'LSP':
      return { action: 'search', title: 'Search the code', detail: text('pattern') ?? path };
    case 'WebSearch':
      return { action: 'web', title: 'Search the web', detail: text('query') };
    case 'WebFetch':
      return { action: 'web', title: 'Read a web page', detail: text('url') };
    case 'SandboxNetworkAccess':
      return { action: 'web', title: 'Connect to a network address', detail: text('host') };
    case 'Task':
    case 'Agent':
      return { action: 'other', title: 'Ask a helper agent', detail: text('description') };
    case 'Skill':
      return { action: 'other', title: 'Use a skill', detail: text('skill') };
    default:
      return { action: 'other', title: tool, detail: null };
  }
}

/**
 * Asks before a file outside the project is written, and before git's own files are, because hooks
 * and settings in there can run commands. A link inside the project may lead out of it.
 */
export function leavesFolder(folder: string, tool: string, input: ToolInput): string | null {
  if (!['Edit', 'Write', 'NotebookEdit'].includes(tool)) return null;
  const named = input.file_path ?? input.notebook_path;
  if (typeof named !== 'string') return null;
  const inside = relative(folder, realPath(resolve(folder, named)));
  if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return 'The file is outside the project.';
  if (inside.toLowerCase().split(sep).includes('.git')) return 'Git’s own files can run commands.';
  return null;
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

/** The real place of a file that may not exist yet. */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : resolve(realPath(parent), relative(parent, path));
}

const marked = (mark: string, text: string | null) => (text ?? '').split('\n').map((line) => mark + line).join('\n');
