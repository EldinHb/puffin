import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// What Puffin adds to the folder of each plugin, in `puffin/`. The app gives it to its panels, and the engine to those in
// the browser of another device. Both read it from the built app, with nothing but the file system: the engine also runs
// from its source, where an import of a file that is not code does not work.

/** Those that are copies of a file, by that file. The build puts them in `out/preload/kit`. */
export const KIT_COPIES: Record<string, string> = {
  'kit.css': 'src/app/panels/kit/kit.css',
  // Pieces of Puffin, on which an agent sees the theme that it makes.
  'theme.html': 'src/app/panels/kit/theme.html',
  'fonts/google-sans-code.woff2': 'src/ui/theme/fonts/google-sans-code-latin-wght-normal.woff2',
  'fonts/google-sans-flex.woff2': 'src/ui/theme/fonts/google-sans-flex-latin-rond-normal.woff2',
  'fonts/roboto-slab.woff2': 'src/ui/theme/fonts/roboto-slab-latin-wght-normal.woff2',
};

const PLACES = new Map([
  ...Object.keys(KIT_COPIES).map((name) => [`puffin/${name}`, `preload/kit/${name}`] as const),
  // These two run in the panel, so they are built as the preloads are. far.js is what the preload of a panel is on this
  // computer, for one on another device.
  ['puffin/kit.js', 'preload/kit.cjs'],
  ['puffin/far.js', 'preload/far.cjs'],
]);

/** `built` is the folder of the built app, `out`. Undefined for a path that is not of the kit, or when nothing was built. */
export function kitFiles(built: string): (path: string) => Buffer | undefined {
  const read = new Map<string, Buffer>();
  return (path) => {
    const place = PLACES.get(path);
    if (place === undefined) return undefined;
    let bytes = read.get(path);
    if (!bytes && existsSync(join(built, place))) {
      bytes = readFileSync(join(built, place));
      read.set(path, bytes);
    }
    return bytes;
  };
}
