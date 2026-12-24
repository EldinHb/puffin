// Text from an agent arrives in small pieces. Cutting it in blocks means that only the last block is
// read and drawn again, and `settle` keeps half-written marks from flickering.

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const LIST_ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])(\s|$)/;
const DEFINITION = /^ {0,3}\[[^\]]+\]:\s/m;

/** Returns the fence that is open after this line, if any. */
function fenceAfter(line: string, open: string | null): string | null {
  const [, mark = '', rest = ''] = FENCE.exec(line) ?? [];
  if (!mark) return open;
  if (open === null) return mark[0] === '`' && rest.includes('`') ? null : mark;
  return mark[0] === open[0] && mark.length >= open.length && !rest.trim() ? null : open;
}

/** Cuts Markdown between blocks that do not depend on each other. */
export function splitBlocks(text: string): string[] {
  // "[name]: address" works for the whole text, so then it has to stay in one piece.
  if (DEFINITION.test(text)) return [text];
  const blocks: string[] = [];
  let block: string[] = [];
  let fence: string | null = null;
  let isAfterBlank = false;
  for (const line of text.split('\n')) {
    if (fence === null && !line.trim()) {
      isAfterBlank = true;
      if (block.length) block.push(line);
      continue;
    }
    const isInList = LIST_ITEM.test(block[0] ?? '');
    const belongs = isInList && (/^\s{2,}/.test(line) || LIST_ITEM.test(line));
    if (fence === null && isAfterBlank && block.length && !belongs) {
      blocks.push(block.join('\n').trimEnd());
      block = [];
    }
    block.push(line);
    isAfterBlank = false;
    fence = fenceAfter(line, fence);
  }
  if (block.length) blocks.push(block.join('\n').trimEnd());
  return blocks;
}

const DIVIDER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** Makes text that is still being written look like what it is about to be. */
export function settle(text: string): string {
  const lines = text.split('\n');
  let fence: string | null = null;
  for (const line of lines.slice(0, -1)) fence = fenceAfter(line, fence);
  const last = lines.at(-1)!;

  // Half a closing fence is not code.
  if (fence !== null) return /^\s*[`~]{1,2}$/.test(last) ? lines.slice(0, -1).join('\n') : text;
  // "-" or "1." can still become a list, a line or a heading, and "``" a fence.
  if (/^\s*([-=+*#>|_~`]+|\d+[.)]?)\s*$/.test(last)) lines.pop();
  if (FENCE.test(last)) return lines.join('\n');

  // A table is shown from its second line on. Before that it looks like text with bars in it.
  let start = lines.length;
  while (start > 0 && lines[start - 1]!.trimStart().startsWith('|')) start--;
  const table = lines.slice(start);
  if (table.length && !(table.length > 2 || (table.length === 2 && DIVIDER_ROW.test(table[1]!) && text.endsWith('\n')))) {
    return lines.slice(0, start).join('\n');
  }

  const from = lines.findLastIndex((line) => !line.trim()) + 1;
  return [...lines.slice(0, from), closeMarks(lines.slice(from).join('\n'))].join('\n');
}

/** Ends bold text, code and links that have only begun. */
function closeMarks(paragraph: string): string {
  let text = paragraph;
  if ((text.match(/`/g)?.length ?? 0) % 2) return text.endsWith('`') ? text.slice(0, -1) : `${text}\``;
  text = text.replace(/!?\[([^\]\n]*)(\](\([^)\n]*)?)?$/, '$1');
  text = text.replace(/(?<![*\w])\*{1,2}$|(?<=\*\*[^*\n]+)\*$/, '');
  if ((text.match(/\*\*/g)?.length ?? 0) % 2) text = `${text.trimEnd()}**`;
  return text;
}
