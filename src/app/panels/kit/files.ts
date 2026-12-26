import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import code from '../../../ui/theme/fonts/google-sans-code-latin-wght-normal.woff2?asset';
import flex from '../../../ui/theme/fonts/google-sans-flex-latin-rond-normal.woff2?asset';
import slab from '../../../ui/theme/fonts/roboto-slab-latin-wght-normal.woff2?asset';
import css from './kit.css?raw';
import theme from './theme.html?raw';

/** What Puffin adds to the folder of each plugin, in `puffin/`. */
const FILES: Record<string, () => Buffer> = {
  'puffin/kit.css': () => Buffer.from(css),
  // Pieces of Puffin, on which an agent sees the theme that it makes.
  'puffin/theme.html': () => Buffer.from(theme),
  // Built beside the preloads, because it runs in the panel and not here.
  'puffin/kit.js': () => readFileSync(join(import.meta.dirname, '../preload/kit.cjs')),
  'puffin/fonts/google-sans-code.woff2': () => readFileSync(code),
  'puffin/fonts/google-sans-flex.woff2': () => readFileSync(flex),
  'puffin/fonts/roboto-slab.woff2': () => readFileSync(slab),
};
const read = new Map<string, Buffer>();

export function kitFile(path: string): Buffer | undefined {
  if (!Object.hasOwn(FILES, path)) return undefined;
  const known = read.get(path) ?? FILES[path]!();
  read.set(path, known);
  return known;
}
