import { ALWAYS_SHOWN, type Layout } from '../../protocol/index.ts';

// What a layout means for the rail and for the sizes. It knows nothing of the window.

export type Arrangement = Required<Layout>;

/** A layout can say "files" for "files.files", because most plugins have one category. */
const isNamed = (id: string) => (name: string) => name === id || name === id.split('.')[0];

/** In the order of the rail, each with whether it is hidden there. */
export function inOrder<C extends { id: string; isLast?: boolean }>(all: C[], { rail, hidden }: Pick<Arrangement, 'rail' | 'hidden'>): (C & { isHidden: boolean })[] {
  const placeOf = ({ id, isLast }: C) => {
    const at = rail.findIndex(isNamed(id));
    if (isLast) return rail.length + 1;
    if (at >= 0) return at;
    return id === 'inbox' ? -1 : rail.length; // What waits comes first.
  };
  return all
    .map((one) => ({ ...one, isHidden: !ALWAYS_SHOWN.includes(one.id) && hidden.some(isNamed(one.id)) }))
    .sort((a, b) => placeOf(a) - placeOf(b));
}

const SCALES = { compact: 0.875, standard: 1, roomy: 1.125 };
/** Smaller is hard to hit. */
const SMALLEST = 24;

/** The sizes that say how much room things get, for a density. Those of a theme are scaled too. */
export function spaced<T extends Record<'ctl' | 'row' | 'pad', string>>(tokens: T, density: Arrangement['density']): T {
  if (density === 'standard') return tokens;
  const scaled = (size: string, least = 0) => `${Math.max(least, Math.round(parseFloat(size) * SCALES[density]))}px`;
  return { ...tokens, ctl: scaled(tokens.ctl, SMALLEST), row: scaled(tokens.row, SMALLEST), pad: scaled(tokens.pad) };
}
