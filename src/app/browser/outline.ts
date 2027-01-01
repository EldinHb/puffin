import { visible, type PageLine } from '../../protocol/index.ts';
import { SECRET, within, type Ask } from './point.ts';

// A page as text for an agent, from what a screen reader gets. All of it is written by the page.

export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

/** They only group others. */
const PLAIN = new Set(['none', 'generic', 'RootWebArea', 'LineBreak', 'InlineTextBox', 'paragraph', 'Section']);
const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider']);
export const STATES = ['checked', 'pressed', 'expanded', 'selected', 'disabled', 'invalid', 'required'];
const LONGEST_NAME = 300;

const textOf = (given: { value?: unknown } | undefined) => {
  const value = given?.value;
  return typeof value === 'string' || typeof value === 'number' ? visible(String(value)).replace(/\s+/g, ' ').trim() : '';
};
const quoted = (text: string) => JSON.stringify(text.length > LONGEST_NAME ? `${text.slice(0, LONGEST_NAME)}…` : text);

/** Shows dots instead of what is in it: a password, or what the page hides in the same way. */
export const IS_MASKED = `(one) => one.type === 'password' || getComputedStyle(one).webkitTextSecurity !== 'none'`;
const ARE_SECRET = `function (...all) {
  const isMasked = ${IS_MASKED};
  return all.map((one) => one.nodeType === 1 && (one.matches('${SECRET}') || isMasked(one)));
}`;

let groups = 0;

/**
 * What is on the page, and which of it has a value that nobody gets. `contextId` is a world of our own. Each one that could show a value is asked by itself:
 * a look through the page would not find what is in a closed shadow root, and the tree has that too.
 */
export async function treeOf(ask: Ask, contextId: number): Promise<{ nodes: AxNode[]; secret: Set<number> }> {
  const { nodes } = (await within(ask('Accessibility.getFullAXTree'))) as { nodes: AxNode[] };
  const ids = [...new Set(nodes.flatMap((one) => (one.backendDOMNodeId !== undefined && (FIELDS.has(textOf(one.role)) || textOf(one.value)) ? [one.backendDOMNodeId] : [])))];
  const secret = new Set(ids); // Until the page says otherwise. What is gone meanwhile stays one.
  if (!ids.length) return { nodes, secret };
  const objectGroup = `outline-${++groups}`; // Its own, as two can read at the same time.
  const found = await within(Promise.all(ids.map((backendNodeId) => ask('DOM.resolveNode', { backendNodeId, executionContextId: contextId, objectGroup }).then((said) => ({ backendNodeId, objectId: (said as { object: { objectId: string } }).object.objectId }), () => null))));
  const there = found.filter((one) => one !== null);
  const { result } = (await within(ask('Runtime.callFunctionOn', { executionContextId: contextId, functionDeclaration: ARE_SECRET, arguments: there.map(({ objectId }) => ({ objectId })), returnByValue: true }))) as { result: { value?: unknown } };
  void ask('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  const said = Array.isArray(result.value) ? (result.value as unknown[]) : [];
  there.forEach(({ backendNodeId }, at) => said[at] === false && secret.delete(backendNodeId));
  return { nodes, secret };
}

/** One line for each element. `numberOf` gives it its number, and `isSecret` says that its value stays here. */
export const outlineOf = (nodes: AxNode[], numberOf: (backendNodeId: number) => number, isSecret: (backendNodeId: number) => boolean): string[] =>
  linesOf(nodes, numberOf, isSecret).map(({ number, depth, role, name, value, states }) => `${'  '.repeat(depth)}[${number}] ${role}${name ? ` ${quoted(name)}` : ''}${value ? ` = ${quoted(value)}` : ''}${states.length ? ` (${states.join(', ')})` : ''}${role === 'Iframe' ? ' (what is in it is not shown)' : ''}`);

export function linesOf(nodes: AxNode[], numberOf: (backendNodeId: number) => number, isSecret: (backendNodeId: number) => boolean, known = STATES): PageLine[] {
  const all = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: PageLine[] = [];
  const seen = new Set<string>();
  // Not by calling itself: a page can be as deep as it wants.
  const waiting = nodes.filter((node) => node.parentId === undefined || !all.has(node.parentId)).reverse().map((node) => ({ node, depth: 0, said: '', isInField: false }));
  while (waiting.length) {
    const { node, depth, said, isInField } = waiting.pop()!;
    if (seen.has(node.nodeId)) continue;
    seen.add(node.nodeId);
    const role = textOf(node.role);
    const name = textOf(node.name);
    const isShown = !node.ignored && node.backendDOMNodeId !== undefined && !(PLAIN.has(role) && !name) && role !== 'RootWebArea' && role !== 'InlineTextBox' && !(role === 'StaticText' && (!name || isInField || said.includes(name)));
    if (isShown) {
      const id = node.backendDOMNodeId!;
      const value = isSecret(id) ? '(hidden)' : textOf(node.value);
      const states = (node.properties ?? []).flatMap(({ name, value }) => (known.includes(name) && ![false, 'false', undefined].includes(value.value as never) ? [value.value === true || value.value === 'true' ? name : `${name}: ${textOf(value)}`] : []));
      lines.push({ number: numberOf(id), depth: Math.min(depth, 12), role: role === 'StaticText' ? 'text' : role, name, value: value === name ? '' : value, states });
    }
    const next = { depth: isShown ? depth + 1 : depth, said: isShown && role !== 'StaticText' ? name : said, isInField: isInField || FIELDS.has(role) };
    for (const id of [...(node.childIds ?? [])].reverse()) if (all.has(id)) waiting.push({ node: all.get(id)!, ...next });
  }
  return lines;
}

/** The lines that were not there before, without looking at numbers. */
export function newIn(before: string[], after: string[]): string[] {
  const had = new Map<string, number>();
  for (const line of before) had.set(line.trim(), (had.get(line.trim()) ?? 0) + 1);
  return after.filter((line) => {
    const left = had.get(line.trim()) ?? 0;
    if (left) had.set(line.trim(), left - 1);
    return !left;
  });
}

/** From this character on, whole lines, and where the rest begins. */
export function partOf(lines: string[], from: number, longest: number): { text: string; next: number | null } {
  let at = 0;
  let text = '';
  for (const line of lines) {
    const start = at;
    at += line.length + 1;
    if (start < from) continue;
    if (text && text.length + line.length > longest) return { text: text.trimEnd(), next: start };
    text += `${line}\n`;
  }
  return { text: text.trimEnd(), next: null };
}
