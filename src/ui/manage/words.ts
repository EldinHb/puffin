import { addsOf, type AddedLine, type Manifest } from '../../protocol/index.ts';

// The words of a plugin that agents will read. They are instructions, so the user opens each before agreeing.

export interface WordLine {
  text: string;
  /** "gone" was in the version before, and is not in this one. */
  is: 'same' | 'new' | 'gone';
}

export interface Added extends Omit<AddedLine, 'words'> {
  words: WordLine[] | null;
  /** The version before had it too, with other words. */
  isChanged: boolean;
  isFolded: boolean;
  /** Not agreed to before, and not in view by itself. */
  hasToOpen: boolean;
}

/** More than this is folded, so that the list stays a list. */
const MOST_LINES = 6;
const MOST_LETTERS = 400;
const isLong = (words: string) => words.length > MOST_LETTERS || words.split('\n').length > MOST_LINES;

export function addedWords(manifest: Manifest, before: Manifest | null): Added[] {
  const old = before ? addsOf(before, null) : [];
  return addsOf(manifest, before).map(({ words, ...line }) => {
    const was = line.isNew ? old.find(({ kind, text }) => kind === line.kind && text === line.text)?.words : undefined;
    const isFolded = words !== undefined && isLong(words);
    return {
      ...line,
      words: words === undefined ? null : was === undefined ? words.split('\n').map((text) => ({ text, is: 'same' })) : compared(was, words),
      isChanged: was !== undefined,
      isFolded,
      hasToOpen: isFolded && (before === null || line.isNew),
    };
  });
}

/** Above this it would take long, and all of the middle counts as another text. */
const MOST_PAIRS = 1_000_000;

/** Line by line, what an update did to a text. */
export function compared(before: string, after: string): WordLine[] {
  const [old, now] = [before.split('\n'), after.split('\n')];
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let end = 0;
  while (end < old.length - start && end < now.length - start && old.at(-1 - end) === now.at(-1 - end)) end++;
  const as = (is: WordLine['is']) => (text: string): WordLine => ({ text, is });
  return [...now.slice(0, start).map(as('same')), ...between(old.slice(start, old.length - end), now.slice(start, now.length - end)), ...now.slice(now.length - end).map(as('same'))];
}

function between(old: string[], now: string[]): WordLine[] {
  const whole = [...old.map((text): WordLine => ({ text, is: 'gone' })), ...now.map((text): WordLine => ({ text, is: 'new' }))];
  if (old.length * now.length > MOST_PAIRS) return whole;
  // How many lines are the same from here to the end.
  const same = Array.from({ length: old.length + 1 }, () => new Uint32Array(now.length + 1));
  for (let i = old.length - 1; i >= 0; i--) for (let j = now.length - 1; j >= 0; j--) same[i]![j] = old[i] === now[j] ? same[i + 1]![j + 1]! + 1 : Math.max(same[i + 1]![j]!, same[i]![j + 1]!);
  const lines: WordLine[] = [];
  let [i, j] = [0, 0];
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) {
      lines.push({ text: now[j++]!, is: 'same' });
      i++;
    } else if (i < old.length && (j === now.length || same[i + 1]![j]! >= same[i]![j + 1]!)) lines.push({ text: old[i++]!, is: 'gone' });
    else lines.push({ text: now[j++]!, is: 'new' });
  }
  return lines;
}
