// What agents write beyond plain Markdown: tables, ~~strikethrough~~, bare addresses and task lists.
// react-markdown knows how to draw these, but its parser leaves them as text. This turns that text into
// the right nodes. (The plugin that does all of GitHub's Markdown is not on the project's list of libraries.)

interface Node {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
  align?: ('left' | 'right' | 'center' | null)[];
  checked?: boolean | null;
  position?: { start: { offset?: number }; end: { offset?: number } };
}

const DIVIDER_CELL = /^\s*(:?)-+(:?)\s*$/;
const ADDRESS_OR_STRUCK = /(https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]*_])|~~(?=\S)(.+?)(?<=\S)~~/g;

export function extras() {
  return (tree: Node, file: { value: unknown }) => visit(tree, String(file.value));
}

function visit(node: Node, source: string) {
  if (!node.children || node.type === 'link') return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'paragraph') return withTable(child, source);
    if (child.type === 'text') return inline(child.value ?? '');
    return child;
  });
  if (node.type === 'listItem') readTask(node);
  for (const child of node.children) visit(child, source);
}

function inline(text: string): Node[] {
  const nodes: Node[] = [];
  let at = 0;
  for (const match of text.matchAll(ADDRESS_OR_STRUCK)) {
    const [all, url, struck] = match;
    if (match.index > at) nodes.push({ type: 'text', value: text.slice(at, match.index) });
    nodes.push(
      url
        ? { type: 'link', url, children: [{ type: 'text', value: url }] }
        : { type: 'delete', children: [{ type: 'text', value: struck }] },
    );
    at = match.index + all.length;
  }
  if (at < text.length || !nodes.length) nodes.push({ type: 'text', value: text.slice(at) });
  return nodes;
}

function readTask(item: Node) {
  const first = item.children?.[0]?.children?.[0];
  const match = first?.type === 'text' ? /^\[([ xX])\]\s/.exec(first.value ?? '') : null;
  if (!first || !match) return;
  item.checked = match[1] !== ' ';
  first.value = first.value!.slice(match[0].length);
}

// ---- Tables ----

type Line = Node[];

/** A table reads as a paragraph with bars in it. Text before the table stays a paragraph. */
function withTable(paragraph: Node, source: string): Node[] {
  const lines = linesOf(paragraph, source);
  const divider = lines.findIndex((line, index) => index > 0 && isDivider(line, cellsOf(lines[index - 1]!)));
  if (divider === -1) return [paragraph];
  const align = cellsOf(lines[divider]!).map((cell) => {
    const [, left, right] = DIVIDER_CELL.exec(cell[0]?.value ?? '') ?? [];
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
  });
  const rows = [lines[divider - 1]!, ...lines.slice(divider + 1)].map((line): Node => {
    const cells = cellsOf(line);
    return { type: 'tableRow', children: align.map((_, index) => ({ type: 'tableCell', children: cells[index] ?? [] })) };
  });
  const before = lines.slice(0, divider - 1);
  const text = before.flatMap((line, index) => (index ? [{ type: 'text', value: '\n' }, ...line] : line));
  return [...(before.length ? [{ type: 'paragraph', children: text }] : []), { type: 'table', align, children: rows }];
}

/** Bars that were written as \| stay part of the text. They are kept apart with a private sign. */
const ESCAPED_BAR = '\uE000';

function linesOf(paragraph: Node, source: string): Line[] {
  const lines: Line[] = [[]];
  for (const child of paragraph.children ?? []) {
    if (child.type === 'break') lines.push([]);
    else if (child.type !== 'text') lines.at(-1)!.push(child);
    else {
      const raw = source.slice(child.position?.start.offset, child.position?.end.offset);
      const value = raw.includes('\\|') ? raw.replaceAll('\\|', ESCAPED_BAR) : (child.value ?? '');
      value.split('\n').forEach((text, index) => {
        if (index) lines.push([]);
        if (text) lines.at(-1)!.push({ type: 'text', value: text });
      });
    }
  }
  return lines;
}

function cellsOf(line: Line): Line[] {
  const cells: Line[] = [[]];
  for (const node of line) {
    if (node.type !== 'text') cells.at(-1)!.push(node);
    else {
      node.value!.split('|').forEach((text, index) => {
        if (index) cells.push([]);
        if (text.trim()) cells.at(-1)!.push({ type: 'text', value: text.replaceAll(ESCAPED_BAR, '|') });
      });
    }
  }
  for (const cell of cells) {
    const [first, last] = [cell[0], cell.at(-1)];
    if (first?.type === 'text') first.value = first.value!.trimStart();
    if (last?.type === 'text') last.value = last.value!.trimEnd();
  }
  // The bars at the outside do not make cells.
  if (cells.length > 1 && !cells[0]!.length) cells.shift();
  if (cells.length > 1 && !cells.at(-1)!.length) cells.pop();
  return cells;
}

function isDivider(line: Line, header: Line[]): boolean {
  const cells = cellsOf(line);
  const hasBar = line.some((node) => node.value?.includes('|'));
  return hasBar && cells.length === header.length && cells.every((cell) => cell.length === 1 && DIVIDER_CELL.test(cell[0]?.value ?? ''));
}
