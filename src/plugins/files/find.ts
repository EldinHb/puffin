const MOST = 50;

/** The best ones for these letters. Each word has to be in the path, or its letters in their order. */
export function bestOf(paths: string[], text: string, isThere: (path: string) => boolean): string[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const ranked = paths.flatMap((path) => {
    const lower = path.toLowerCase();
    let rank = 0;
    for (const word of words) {
      const one = rankOf(lower, word);
      if (one === null) return [];
      rank += one;
    }
    return [{ path, rank }];
  });
  ranked.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || (a.path < b.path ? -1 : 1));
  const best: string[] = [];
  for (const { path } of ranked) {
    if (best.length === MOST) break;
    if (isThere(path)) best.push(path);
  }
  return best;
}

function rankOf(path: string, word: string): number | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name === word) return 0;
  if (name.startsWith(word)) return 1;
  if (name.includes(word)) return 2;
  if (path.includes(word)) return 3;
  let at = 0;
  for (const letter of path) if (letter === word[at]) at++;
  return at === word.length ? 4 : null;
}
