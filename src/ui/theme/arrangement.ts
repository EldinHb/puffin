import { Layout } from '../../protocol/index.ts';
import { savedStore } from '../lib/saved.ts';
import { useStore } from '../lib/store.ts';
import type { Arrangement } from './layout.ts';

// Where things are in the window, and how much room they get. What the user chose comes first, then the
// layout of the look in use, and then what Puffin does.

/** What the user chose. What is left out they never touched. */
export const ownLayout = savedStore<Layout>('own-layout', {}, (saved) => Layout.safeParse(saved).data ?? null);

/** Of the look in use. Kept for the next start, as the theme is. */
export const layoutNow = savedStore<Layout | null>('layout', null, (saved) => Layout.safeParse(saved).data ?? null);

const STANDARD: Arrangement = { rail: [], hidden: [], sidebar: 'left', density: 'standard' };

const arrange = (own: Layout, layout: Layout | null): Arrangement => ({ ...STANDARD, ...layout, ...own });
export const arrangement = () => arrange(ownLayout.get(), layoutNow.get());
export const useArrangement = () => arrange(useStore(ownLayout), useStore(layoutNow));

export const place = (change: Layout) => ownLayout.set((now) => ({ ...now, ...change }));
