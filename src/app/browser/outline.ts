import { visible } from '../../protocol/index.ts';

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
const STATES = ['checked', 'pressed', 'expanded', 'selected', 'disabled', 'invalid', 'required'];
const LONGEST_NAME = 300;

const textOf = (given: { value?: unknown } | undefined) => {
  const value = given?.value;
  return typeof value === 'string' || typeof value === 'number' ? visible(String(value)).replace(/\s+/g, ' ').trim() : '';
};
const quoted = (text: string) => JSON.stringify(text.length > LONGEST_NAME ? `${text.slice(0, LONGEST_NAME)}…` : text);

/** One line for each element. `numberOf` gives it its number, and `isSecret` says of a field that its value stays here. */
export function outlineOf(nodes: AxNode[], numberOf: (backendNodeId: number) => number, isSecret: (backendNodeId: number) => boolean): string[] {
  const all = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: string[] = [];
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
      const isField = FIELDS.has(role);
      const value = isField && isSecret(id) ? '(hidden)' : textOf(node.value);
      const states = (node.properties ?? []).flatMap(({ name, value }) => (STATES.includes(name) && ![false, 'false', undefined].includes(value.value as never) ? [value.value === true || value.value === 'true' ? name : `${name}: ${textOf(value)}`] : []));
      lines.push(`${'  '.repeat(Math.min(depth, 12))}[${numberOf(id)}] ${role === 'StaticText' ? 'text' : role}${name ? ` ${quoted(name)}` : ''}${value && value !== name ? ` = ${quoted(value)}` : ''}${states.length ? ` (${states.join(', ')})` : ''}${role === 'Iframe' ? ' (what is in it is not shown)' : ''}`);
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
