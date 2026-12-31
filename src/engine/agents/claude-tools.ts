import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { disk } from '../../platform/index.ts';
import type { StepItem } from '../../protocol/index.ts';
import { isInside, realPath } from '../paths.ts';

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

/** The tools that `claude` gets from us. */
export const PUSH_TOOL = 'mcp__puffin__push';
export const ADD_TOOL = 'mcp__puffin__add_repository';
export const GIT_TOOL = 'mcp__puffin__git';
export const MESSAGE_TOOL = 'mcp__puffin__propose_commit_message';
export const LIST_BRANCHES_TOOL = 'mcp__puffin__list_branches';
export const REMOVE_BRANCHES_TOOL = 'mcp__puffin__remove_branches';
/** About the old branches of the user. The one changes nothing, and the other asks the user itself. */
export const isOfBranches = (tool: string) => tool === LIST_BRANCHES_TOOL || tool === REMOVE_BRANCHES_TOOL;
/** One that only proposes or asks something, or belongs to a team. It changes nothing, and the user sees elsewhere what it did. */
export const isProposal = (tool: string) => /^mcp__puffin__(propose_|team_|ask_without_waiting$|ask_specialist$|take_back_question$)/.test(tool);
/** One of the browser or of a plugin, which asks the user itself what the mode wants, and shows its own steps. Not for an agent that works alone. */
export const asksItself = (tool: string) => /^mcp__puffin__(browser|plugin|studio)_/.test(tool);
const MAX_OUTPUT = 20_000;
const HIDDEN = new Set(['AskUserQuestion', 'ExitPlanMode', 'TodoWrite', 'ToolSearch', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate']);

/** A tool call of Claude Code in words. The titles are ours: the agent does not write what the user decides on. */
export function describeTool(folder: string, tool: string, input: ToolInput, beside: string[] = []): ToolDescription {
  const text = (name: string) => (typeof input[name] === 'string' ? input[name] : null);
  const path = shortPath(folder, text('file_path') ?? text('notebook_path') ?? text('path'), beside);
  const describe = (action: StepItem['action'], title: string, detail: string | null, note: string | null = null) => ({ action, title, detail, note });
  // One of those is only seen in a question, when the check of Auto hands it to the user.
  if (HIDDEN.has(tool) || isProposal(tool) || asksItself(tool)) return { ...describe('other', asksItself(tool) ? `Use the tool ${tool.split('__')[2]} of Puffin` : tool, null), hidden: true };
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
      return describe('other', `Ask the helper agent ${helperName(input)}`, text('prompt'), text('description'));
    case 'Skill':
      return describe('other', 'Use a skill', [text('skill'), text('args')].filter(Boolean).join(' ') || null);
    case GIT_TOOL:
      return describe('other', 'Change git’s settings', ['action', 'name', 'branch', 'value'].map(text).filter(Boolean).join(' ') || null);
    case ADD_TOOL:
      return describe('other', 'Ask for another repository', text('folder'));
    case PUSH_TOOL:
      return describe('other', 'Ask to push', text('branch'));
    case LIST_BRANCHES_TOOL:
      return describe('other', 'Look at the branches', null);
    case REMOVE_BRANCHES_TOOL: {
      const names = Array.isArray(input.branches) ? input.branches.filter((one) => typeof one === 'string').join(', ') : '';
      return describe('other', 'Ask to remove branches', [names, text('where')].filter(Boolean).join(' · ') || null);
    }
    default: {
      const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
      return describe('other', server ? `Use the tool ${name} of ${server}` : tool, null);
    }
  }
}

/** Without a kind, `claude` takes the general one. */
export const helperName = (input: ToolInput) => (typeof input.subagent_type === 'string' ? input.subagent_type : 'general-purpose');

const NOTEBOOK_TITLES: Record<string, string> = {
  replace: 'Change a cell in a notebook',
  insert: 'Add a cell to a notebook',
  delete: 'Delete a cell from a notebook',
};

/** Everything that decides what a tool does, for an approval. The agent's own description is not part of that. */
export function approvalDetail(folder: string, input: ToolInput, note: string | null, beside: string[] = []): string {
  const text = (name: string | undefined) => (name !== undefined && typeof input[name] === 'string' ? input[name] : null);
  const first = (...names: string[]) => names.find((name) => text(name));
  const main = first('command', 'file_path', 'notebook_path', 'host', 'url', 'query');
  const added = first('new_string', 'content', 'new_source');
  const change = [marked('- ', text('old_string')), marked('+ ', text(added))].filter(Boolean).join('\n');
  const parts = [main?.endsWith('_path') ? shortPath(folder, text(main), beside) : text(main), change];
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
  if (parts.at(-1) === '.mcp.json') return 'This file names programs that start with the agent.';
  return null;
}

/** Where people keep keys. The sandbox keeps commands away from most of these too. */
export const KEY_PLACES = disk.keyPlaces.map((place) => join(homedir(), place));

/** Reading is free, but not where keys are, and not a search through a folder that has such a place in it. */
export function readsKeys(folder: string, tool: string, input: ToolInput): string | null {
  if (!['Read', 'Glob', 'Grep', 'LSP'].includes(tool)) return null;
  const path = pathOf(folder, input);
  if (path === null || isInside(folder, path)) return null;
  return KEY_PLACES.some((place) => isInside(place, path) || isInside(path, place)) ? 'Your keys and passwords can be in this place.' : null;
}

/** The file that a tool changes, or null. */
export const changedFile = (folder: string, tool: string, input: ToolInput) => (['Edit', 'Write', 'NotebookEdit'].includes(tool) ? pathOf(folder, input) : null);

/** The computer that a web page comes from, as the sandbox would name it. */
export function hostOf(input: ToolInput): string | null {
  const given = typeof input.host === 'string' ? `http://${input.host}` : input.url;
  try {
    return new URL(given as string).hostname.replace(/\.$/, '') || null;
  } catch {
    return null;
  }
}

/** True when a tool names something in this folder, or the folder itself. */
export function reaches(target: string, folder: string, input: ToolInput): boolean {
  const path = pathOf(folder, input);
  return path !== null && isInside(target, path);
}

export function pathOf(folder: string, input: ToolInput): string | null {
  const named = input.file_path ?? input.notebook_path ?? input.path ?? input.filePath; // The last one is of LSP.
  if (typeof named !== 'string') return null;
  return placeAt(folder, named);
}

const placeAt = (folder: string, named: string) => realPath(resolve(folder, /^~(?=\/|$)/.test(named) ? homedir() + named.slice(1) : named));

/** The folder or file in which a Grep or a Glob looks, also by the fixed start of a Glob pattern. Null for another tool. */
export function searchedBy(folder: string, tool: string, input: ToolInput): string | null {
  if (tool !== 'Grep' && tool !== 'Glob') return null;
  const at = pathOf(folder, input) ?? realPath(folder);
  if (tool === 'Grep' || typeof input.pattern !== 'string') return at;
  // Of "a/b*/c" only "a/" is fixed.
  const fixed = input.pattern.split(/[*?[{]/)[0]!;
  return placeAt(at, fixed === input.pattern ? fixed : fixed.slice(0, fixed.lastIndexOf('/') + 1) || '.');
}

/** Around the answer of a helper agent `claude` puts text that is only for the agent itself. */
function withoutFrame(text: string): string {
  const inside = /^\[Subagent hand-back\][^\n]*\n([^]*?)(?:\nagentId: [^]*)?$/.exec(text)?.[1];
  return inside === undefined ? text : inside.replace(/^ {2}/gm, '');
}

/** Tool output is text, or a list of parts of which only the text is shown. */
export function outputOf(content: unknown): string | null {
  const parts = Array.isArray(content) ? (content as { type: string; text?: string }[]) : [{ type: 'text', text: content as string | undefined }];
  const text = withoutFrame(parts.map((part) => (part.type === 'text' ? (part.text ?? '') : `[${part.type}]`)).join('\n'));
  if (text.length <= MAX_OUTPUT) return text || null;
  const left = text.length - MAX_OUTPUT;
  return `${text.slice(0, MAX_OUTPUT)}\n… ${left} more ${left === 1 ? 'character' : 'characters'}`;
}

/** `beside` are the other repositories of the chat, whose copies lie beside this one. */
function shortPath(folder: string, path: string | null, beside: string[]): string | null {
  if (path === null) return null;
  const inside = relative(folder, resolve(folder, path));
  if (beside.some((one) => isInside(one, resolve(folder, path)))) return inside;
  return inside.startsWith('..') || isAbsolute(inside) ? path : inside || '.';
}

const marked = (mark: string, text: string | null) => text && text.split('\n').map((line) => mark + line).join('\n');

export interface Rule {
  toolName: string;
  ruleContent?: string;
}

/** What a rule allows, in words. Null when we are not sure to say it exactly. */
export function ruleInWords({ toolName, ruleContent }: Rule): string | null {
  if (toolName.startsWith('mcp__')) return ruleContent === undefined ? describeTool('/', toolName, {}).title.replace(/^Use t/, 't') : null;
  if (toolName === 'WebFetch') {
    const host = /^domain:([\w.-]+)$/.exec(ruleContent ?? '')?.[1];
    return host ? `web pages of ${host}` : null;
  }
  if (toolName !== 'Bash' || !ruleContent || /[`\n]/.test(ruleContent)) return null;
  const start = ruleContent.replace(/ \*$/, '');
  if (/\*|:$/.test(start)) return null; // A star further on counts too, and that is hard to say.
  return start === ruleContent ? `exactly \`${start}\`` : `any single \`${start} …\` command`;
}

/** As in the settings of `claude`. */
export const ruleText = ({ toolName, ruleContent }: Rule) => (ruleContent === undefined ? toolName : `${toolName}(${ruleContent.replace(/[\\()]/g, '\\$&')})`);
