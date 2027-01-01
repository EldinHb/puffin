import type { BrowserEvent, FarBrowserEvent, Page, Pointed } from '../../../protocol/index.ts';
import { createStore } from '../../lib/store.ts';
import { link } from './pages.ts';

/** What the user chose in a page, until they said what should change or let it go. */
export type Chosen = Extract<BrowserEvent, { type: 'pointed' }>;

/** By page. */
export const chosen = createStore<ReadonlyMap<string, Chosen>>(new Map());

export const letGo = (pageId: string) =>
  chosen.set((now) => (now.has(pageId) ? new Map([...now].filter(([id]) => id !== pageId)) : now));

/** Once its picture can be drawn, so that the page does not blink when it makes way. */
async function choose(event: Chosen) {
  if (event.still) {
    const image = new Image();
    image.src = event.still;
    await image.decode().catch(() => {});
  }
  chosen.set((now) => new Map(now).set(event.pageId, event));
}

/** What was chosen goes with the page that it was in. */
export function followPoint(event: FarBrowserEvent) {
  if (event.type === 'pointed') void choose(event);
  else if (event.type === 'closed') letGo(event.pageId);
  else if (event.type === 'page' && (event.page.isLoading || event.page.problem)) letGo(event.page.id);
}

/** With the file that it is written in, when the page said so and the project has it. */
export async function withSource({ projectId, chatId }: Page, { pointed, written }: Chosen): Promise<Pointed> {
  if (!written) return pointed;
  // Without an answer the agent searches for it.
  const { found } = await link.call('whereIs', { projectId, chatId, file: written.file }).catch(() => ({ found: null }));
  return found ? { ...pointed, source: { ...found, line: written.line } } : pointed;
}
