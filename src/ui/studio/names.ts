/** The type of the tab with the live preview. It is about a chat. */
export const PREVIEW = 'preview';

/** As long as the engine takes. */
const LONGEST = 40;

/** What a new plugin is called until the agent gives it a better name: the first words of the user. */
export function nameFrom(text: string): string {
  const words = text.trim().split(/[.!?:;,\n]/).find((one) => one.trim())?.trim().replace(/\s+/g, ' ') ?? '';
  const letters = [...words];
  if (letters.length <= LONGEST) return words || 'New plugin';
  const cut = letters.slice(0, LONGEST + 1).join('');
  return cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : letters.slice(0, LONGEST).join('');
}
