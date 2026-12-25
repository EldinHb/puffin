// Finding by a few letters. In order of worth: the start of the name, initials ("nc" is New chat),
// the start of a word, inside a word, and then a small typo ("temrinal").

/** Where to mark the letters that matched: from, and how many. */
export type Marks = [from: number, length: number][];

export interface Findable {
  id: string;
  title: string;
  /** Shown beside the title, and searched with less weight. */
  sub?: string;
  /** Searched as well, but not shown. */
  also?: string;
  /**
   * For what should never happen by a slip. It is only found by the start of the one word or all of the
   * other, and stays below everything else.
   */
  onlyBy?: { start: string; word: string } | undefined;
  /** Why it cannot be done right now. It stays in what is found, or a typo of something else would take its place. */
  cannot?: string | false | undefined;
}

interface Hit {
  score: number;
  /** The letters are not all there as they were typed. */
  isTypo?: boolean;
  marks: Marks;
}

const wordsOf = (text: string) =>
  [...text.matchAll(/\p{Lu}?[\p{Ll}\d]+|\p{Lu}+/gu)].map((match) => ({ word: match[0].toLowerCase(), at: match.index }));

/** Edits between two words. Two swapped letters count as one. */
function edits(a: string, b: string): number {
  const cost = [Array.from({ length: b.length + 1 }, (_, column) => column)];
  for (let i = 1; i <= a.length; i++) {
    cost[i] = [i];
    for (let j = 1; j <= b.length; j++) {
      const replaced = cost[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      let least = Math.min(cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1, replaced);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) least = Math.min(least, cost[i - 2]![j - 2]! + 1);
      cost[i]![j] = least;
    }
  }
  return cost[a.length]![b.length]!;
}

function matchPart(part: string, text: string): Hit | null {
  const at = text.toLowerCase().indexOf(part);
  if (at === 0) return { score: part.length === text.length ? 130 : 100, marks: [[0, part.length]] };
  const words = wordsOf(text);
  const start = words.find(({ word }) => word.startsWith(part));
  if (start) return { score: 88, marks: [[start.at, part.length]] };
  if (at > 0 && part.length > 1) return { score: 60, marks: [[at, part.length]] };

  const allowed = part.length >= 8 ? 2 : part.length >= 4 ? 1 : 0;
  let best: Hit | null = null;
  if (!allowed) return best;
  for (const { word, at } of words) {
    for (const length of [part.length - 1, part.length, part.length + 1]) {
      if (word.length < length) continue;
      const guess = word.slice(0, length);
      const wrong = edits(part, guess);
      // The same letters in another order is the likeliest slip.
      const isSwapped = [...part].sort().join('') === [...guess].sort().join('');
      const score = 48 - wrong * 6 + (isSwapped ? 5 : 0) - (word[0] === part[0] ? 0 : 8);
      if (wrong <= allowed && score > (best?.score ?? 0)) best = { score, isTypo: true, marks: [[at, length]] };
    }
  }
  return best;
}

export function match(query: string, { title, sub, also }: Findable): Hit | null {
  const parts = query.toLowerCase().split(/\s+/).filter(Boolean);
  let score = 0;
  let marks: Marks = [];
  let isTypo = false;
  for (const part of parts) {
    const inTitle = matchPart(part, title);
    if (inTitle) marks.push(...inTitle.marks);
    const beside = [also, sub].flatMap((text) => (text && matchPart(part, text)) || []).sort((a, b) => b.score - a.score)[0];
    const hit = inTitle ?? (beside && { ...beside, score: beside.score * 0.55 });
    if (!hit) {
      score = 0;
      break;
    }
    score += hit.score / parts.length;
    isTypo ||= hit.isTypo ?? false;
  }
  if (parts.length > 1 && title.toLowerCase().startsWith(parts.join(' '))) score = 125;

  const letters = parts.join('');
  if (letters.length > 1) {
    const words = wordsOf(title);
    const at = words.map(({ word }) => word[0]).join('').indexOf(letters);
    const worth = at === 0 ? 92 : at > 0 ? 66 : 0;
    if (worth > score) {
      score = worth;
      isTypo = false;
      marks = words.slice(at, at + letters.length).map((word) => [word.at, 1]);
    }
  }
  return score ? { score, marks, isTypo } : null;
}

/** Whether something with `onlyBy` is really asked for: every word is the start of one in its title, and one is its own. */
function isAskedFor(query: string, { title, onlyBy }: Findable): boolean {
  if (!onlyBy) return true;
  const parts = wordsOf(query.toLowerCase()).map(({ word }) => word);
  const words = wordsOf(title).map(({ word }) => word);
  return parts.every((part) => words.some((word) => word.startsWith(part))) && parts.some((part) => onlyBy.start.startsWith(part) || part === onlyBy.word);
}

/** From here on a match is clear: the title has these words. */
const CLEAR = 88;
/** Below this it is only related: a typo, a part of a word, or another word for it. */
const LOOSE = 72;
/** Typos this much less likely than the best one do not show. */
const UNLIKELY = 5;

/**
 * The best matches first. What was used lately, and short names, win a tie. Loose matches only show when
 * none is clear, and typos when nothing has the letters as they are.
 */
export function search<T extends Findable>(query: string, list: T[], recent: string[]): { found: T; marks: Marks }[] {
  const hits = list.flatMap((found) => {
    const hit = isAskedFor(query, found) ? match(query, found) : null;
    return hit ? [{ found, hit }] : [];
  });
  const isClear = hits.some(({ hit }) => hit.score >= CLEAR);
  const hasExact = hits.some(({ hit }) => !hit.isTypo);
  const likely = Math.max(...hits.map(({ hit }) => hit.score)) - UNLIKELY;
  const isShown = ({ score, isTypo }: Hit) => (isClear ? score >= LOOSE : !isTypo || (!hasExact && score >= likely));
  return hits
    .filter(({ hit }) => isShown(hit))
    .map(({ found, hit }) => {
      const age = recent.indexOf(found.id);
      const score = hit.score - Math.floor(found.title.length / 4) * 0.2 + (age === -1 ? 0 : 6 - age * 0.4);
      return { found, marks: hit.marks, score };
    })
    .sort((a, b) => Number(!!a.found.onlyBy) - Number(!!b.found.onlyBy) || b.score - a.score)
    .slice(0, 30);
}

/** Cuts a text in pieces with and without a mark. */
export function pieces(text: string, marks: Marks): { text: string; isMarked: boolean }[] {
  const out: { text: string; isMarked: boolean }[] = [];
  [...text].forEach((letter, index) => {
    const isMarked = marks.some(([from, length]) => index >= from && index < from + length);
    const last = out.at(-1);
    if (last?.isMarked === isMarked) last.text += letter;
    else out.push({ text: letter, isMarked });
  });
  return out;
}
