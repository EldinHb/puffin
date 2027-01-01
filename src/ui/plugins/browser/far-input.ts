import type { PageInput } from '../../../protocol/index.ts';

// From what the user does here to what goes to a page on the other computer.

/** From a place on this screen to one in the page, whose picture is as large as it fits in `box`, at its left top (`.webpicture > .still`). */
export function placeIn(box: { left: number; top: number; width: number; height: number }, page: { width: number; height: number }, at: { clientX: number; clientY: number }) {
  const scale = Math.min(box.width / page.width, box.height / page.height);
  return { x: Math.round((at.clientX - box.left) / scale), y: Math.round((at.clientY - box.top) / scale), scale };
}

/** What one input can take, as `PageInput` says. */
export const MOST = { text: 100_000, replaces: 1000 };

/** Text for the page, after so many Backspaces, in as many pieces as it takes. They are done in this order. */
export function textInputs(text: string, replaces = 0): Extract<PageInput, { type: 'text' }>[] {
  const all: Extract<PageInput, { type: 'text' }>[] = [];
  let left = replaces;
  for (; left > MOST.replaces; left -= MOST.replaces) all.push({ type: 'text', text: '', replaces: MOST.replaces });
  for (let from = 0; from < text.length || left > 0; left = 0) {
    let to = Math.min(text.length, from + MOST.text);
    if (to < text.length && /[\uD800-\uDBFF]/.test(text[to - 1]!)) to--; // Not through the middle of a letter.
    all.push({ type: 'text', text: text.slice(from, to), replaces: left });
    from = to;
  }
  return all;
}
