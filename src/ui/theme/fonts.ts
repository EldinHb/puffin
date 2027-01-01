import { engineState, request, subscribe } from '../client.ts';
import { appearance, lookNow } from './theme.ts';
import { isDrawnHere } from '../plugins/registry.ts';

// The fonts that the theme in use brings. Until they are here, and when one cannot be used, the letters are those of the next font in its list.

/** In the list of a .woff2, the table of a font that has all weights in one file. */
const FVAR = 47;
/** A table with a name of its own, and those that say twice how long they are. */
const OTHER = 63;
const CHANGED = [10, 11];

/** Whether one file has every weight, as it says at its start. */
export function hasAllWeights(font: Uint8Array): boolean {
  const tables = (font[12]! << 8) | font[13]!;
  let at = 48;
  const skipNumber = () => {
    while (font[at++]! & 0x80);
  };
  for (let count = 0; count < tables && at < font.length; count++) {
    const flags = font[at++]!;
    const table = flags & 63;
    const how = flags >> 6;
    if (table === FVAR) return true;
    if (table === OTHER) {
      if (String.fromCharCode(...font.subarray(at, at + 4)) === 'fvar') return true;
      at += 4;
    }
    skipNumber();
    if (CHANGED.includes(table) ? how === 0 : how !== 0) skipNumber();
  }
  return false;
}

let shown = '';
let faces: FontFace[] = [];
/** The same, for the panels of plugins. */
export let fontFiles: { name: string; data: string; weight: string }[] = [];
/** One did not come. It is asked again when the engine is back, and not at every change. */
let hasFailed = false;
let wasOnline = false;

function follow() {
  const { plugins, connection } = engineState();
  const isBack = connection === 'online' && !wasOnline;
  wasOnline = connection === 'online';
  if (!plugins.length) return; // Before the engine says which there are.
  const { theme: wanted } = appearance.get();
  const plugin = plugins.find((one) => one.id === wanted && one.isOn && isDrawnHere(one));
  const fonts = plugin?.manifest.theme?.fonts ?? [];
  const hash = plugin?.outside?.hash;
  const next = hash && fonts.length ? `${plugin.id} ${hash}` : '';
  if (next === shown && !(hasFailed && isBack)) return;
  shown = next;
  hasFailed = false;
  for (const face of faces) document.fonts.delete(face);
  faces = [];
  fontFiles = [];
  if (!hash) return;
  for (const { name, file } of fonts) {
    void (async () => {
      try {
        const { data } = await request('loadPluginFont', { pluginId: plugin.id, hash, file });
        const font = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
        const weight = hasAllWeights(font) ? '1 1000' : 'normal';
        const face = await new FontFace(name, font, { weight }).load();
        if (shown !== next) return;
        document.fonts.add(face);
        faces.push(face);
        fontFiles.push({ name, data, weight });
        lookNow.set((now) => ({ ...now })); // For what measures letters.
      } catch (error) {
        console.error(`The font ${name} of a theme cannot be used.`, error);
        if (shown === next) hasFailed = true;
      }
    })();
  }
}

export function followFonts() {
  follow();
  appearance.subscribe(follow);
  subscribe(follow);
}
