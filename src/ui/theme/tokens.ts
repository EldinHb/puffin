import { sizesCss, type ColourToken, type Shape, type Theme } from '../../protocol/index.ts';
import { corners, polygon, square, wave } from './shapes.ts';

// Every token that is not a colour, with the values of Puffin's own look. In CSS, the token `r-pane` is `var(--r-pane)`.
// What a theme can set of them is in protocol/look.ts.

const SPRING =
  'linear(0, .009, .035 2.1%, .141, .281 6.7%, .723 12.9%, .938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, .991, .977 51%, .974 53.8%, .975 57.1%, .997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)';
const GLIDE = 'linear(0, .021, .082 4.8%, .3 11.2%, .62 20.5%, .8 28.2%, .905 36%, .968 46%, .996 61%, 1)';

const FONTS = {
  'font': '"Google Sans Flex", system-ui, sans-serif',
  'font-display': '"Google Sans Flex", system-ui, sans-serif',
  'font-code': '"Google Sans Code", ui-monospace, monospace',
};

const STANDARD = {
  // Type
  ...FONTS,
  // The same without fonts of a theme in which one letter can look like another. See base.css.
  'own-font': FONTS.font,
  'own-font-display': FONTS['font-display'],
  'own-font-code': FONTS['font-code'],
  /** How round the letters are, 0 to 100. */
  'rond': '100',
  'w-display': '620',
  't-hero': '32px',
  't-title': '20px',
  't-head': '15px',
  't-body': '14px',
  't-small': '12.5px',
  't-code': '12.5px',
  'lh': '1.5',
  // Shape
  'r-s': '8px',
  'r-m': '12px',
  'r-l': '18px',
  'r-xl': '26px',
  'r-full': '99px',
  /** While something is pressed. */
  'r-press': '8px',
  'r-pane': '20px',
  'shape-a': polygon(wave(4, 0.14, Math.PI)),
  'shape-b': polygon(wave(9, 0.07)),
  'shape-c': polygon(wave(5, 0.12, Math.PI / 2)),
  'shape-d': polygon(wave(3, 0.13, Math.PI / 2)),
  /** One wave of the line that says how much is done. */
  'wave': `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='10'%3E%3Cpath d='M-6 5q3-5.5 6 0t6 0 6 0 6 0 6 0' fill='none' stroke='%23000' stroke-width='3.4'/%3E%3C/svg%3E")`,
  // Spacing
  'ctl': '32px',
  'row': '32px',
  'pad': '16px',
  'rail': '60px',
  'side': '256px',
  /** In a window of 1200 pixels or less. */
  'side-narrow': '232px',
  // Motion
  'spring': SPRING,
  'glide': GLIDE,
  'fast': '.38s',
  'move': '.5s',
};

export type { ColourToken };
export type OtherToken = keyof typeof STANDARD;
export type Token = ColourToken | OtherToken;

const turned = (degrees: number) => (degrees * Math.PI) / 180;
function outlineOf(shape: Shape): string {
  if (shape.is === 'square') return polygon(square);
  return polygon(shape.is === 'wave' ? wave(shape.bumps, shape.depth, turned(shape.turn)) : corners(shape.count, turned(shape.turn)));
}

/** Puffin's own fonts and well-known ones for text and code. A Mac also has fonts that draw ornaments, or letters nobody can read. */
const READABLE = new Set([
  'google sans flex', 'google sans code', 'roboto slab',
  'arial', 'avenir', 'avenir next', 'charter', 'georgia', 'helvetica', 'helvetica neue', 'inter', 'palatino', 'roboto', 'sf pro', 'times new roman', 'verdana',
  'cascadia code', 'courier new', 'fira code', 'hack', 'ibm plex mono', 'jetbrains mono', 'menlo', 'monaco', 'sf mono', 'source code pro',
]);

/** The fonts of a theme for what has to be read as it is: only such a font, and never a file of the theme with that name. */
function ownFonts({ sizes, fonts = [] }: Theme) {
  const brought = new Set(fonts.map(({ name }) => name.toLowerCase()));
  const known = (all: string[] | undefined) => all?.filter((one) => READABLE.has(one.toLowerCase()) && !brought.has(one.toLowerCase()));
  const css = (name: keyof typeof FONTS) => {
    const names = known(sizes[name]);
    return names?.length ? sizesCss({ sizes: { [name]: names } })[name]! : FONTS[name];
  };
  return { 'own-font': css('font'), 'own-font-display': css('font-display'), 'own-font-code': css('font-code') };
}

/** All of them for a theme. What it leaves out stays as Puffin has it. Null is Puffin's own look. */
export function tokensOf(theme: Theme | null): Record<OtherToken, string> {
  if (!theme) return STANDARD;
  const [a, b, c, d] = theme.shapes?.map(outlineOf) ?? [];
  return { ...STANDARD, ...sizesCss(theme), ...ownFonts(theme), ...(a && { 'shape-a': a, 'shape-b': b!, 'shape-c': c!, 'shape-d': d! }) };
}
