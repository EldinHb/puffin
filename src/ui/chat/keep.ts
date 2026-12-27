const MOST = 500;

const cut = (text: string) => (text.length > MOST ? `${text.slice(0, MOST - 1).trimEnd()}…` : text);

/** What to show of a message that the user keeps in view: what they selected, or else its first question, or else how it begins. */
export function wordsToKeep(message: string, selected: string): string {
  if (selected.trim()) return cut(selected.trim());
  const sentences = message
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[.!?…])\s+/))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  return cut(sentences.find((sentence) => sentence.endsWith('?')) ?? sentences[0] ?? 'This message');
}
