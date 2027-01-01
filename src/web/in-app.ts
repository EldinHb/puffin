import type { InApp } from '../protocol/index.ts';

/** What the Puffin app on another Mac gives this page. Null in a browser. */
export const inApp: InApp | null = (window as { puffinApp?: InApp }).puffinApp ?? null;
