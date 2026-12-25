import { PRODUCT } from '../../protocol/index.ts';
import type { IconStyle } from '../icons/icons.ts';
import { corners, polygon, square, wave } from './shapes.ts';

// Every token a theme can set. In CSS, the token `r-pane` is `var(--r-pane)`.

/** Set from one seed colour by colour.ts. */
export const COLOUR_TOKENS = [
  'primary', 'on-primary', 'primary-container', 'on-primary-container',
  'secondary', 'on-secondary', 'secondary-container', 'on-secondary-container',
  'tertiary', 'on-tertiary', 'tertiary-container', 'on-tertiary-container',
  'error', 'on-error', 'error-container', 'on-error-container',
  'surface', 'surface-container-lowest', 'surface-container-low', 'surface-container',
  'surface-container-high', 'surface-container-highest',
  'on-surface', 'on-surface-variant', 'outline', 'outline-variant',
  'inverse-surface', 'inverse-on-surface', 'inverse-primary',
  // Our own, beside the Material roles.
  'good', 'good-container', 'on-good-container', 'bad-container', 'on-bad-container',
  /** The pane with the focus, and the others. */
  'pane', 'pane-2',
  'card', 'raised',
  'code-key', 'code-str', 'code-num', 'code-fn', 'code-dim',
] as const;

export type ColourToken = (typeof COLOUR_TOKENS)[number];

const SPRING =
  'linear(0, .009, .035 2.1%, .141, .281 6.7%, .723 12.9%, .938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, .991, .977 51%, .974 53.8%, .975 57.1%, .997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)';
const GLIDE = 'linear(0, .021, .082 4.8%, .3 11.2%, .62 20.5%, .8 28.2%, .905 36%, .968 46%, .996 61%, 1)';
const CALM = 'cubic-bezier(.2, 0, 0, 1)';

/** Everything that is not a colour, with the values of the standard theme. */
const standard = {
  // Type
  'font': '"Google Sans Flex", system-ui, sans-serif',
  'font-display': '"Google Sans Flex", system-ui, sans-serif',
  'font-code': '"Google Sans Code", ui-monospace, monospace',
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

export type OtherToken = keyof typeof standard;
export type Token = ColourToken | OtherToken;

export interface Theme {
  name: string;
  about: string;
  icons: IconStyle;
  tokens: Record<OtherToken, string>;
}

export const THEMES = {
  standard: { name: PRODUCT, about: 'Round, soft and springy', icons: 'rounded', tokens: standard },
  ledger: {
    name: 'Ledger',
    about: 'Square, tight and quiet',
    icons: 'sharp',
    tokens: {
      ...standard,
      'font-display': '"Roboto Slab", Georgia, serif',
      'rond': '0',
      'w-display': '600',
      't-hero': '30px',
      't-title': '19px',
      't-head': '14px',
      't-body': '13.5px',
      't-small': '12px',
      't-code': '12px',
      'lh': '1.42',
      'r-s': '0px',
      'r-m': '0px',
      'r-l': '0px',
      'r-xl': '0px',
      'r-full': '0px',
      'r-press': '0px',
      'r-pane': '0px',
      'shape-a': polygon(square),
      'shape-b': polygon(corners(4)),
      'shape-c': polygon(corners(8, Math.PI / 8)),
      'shape-d': polygon(corners(3, Math.PI / 6 + Math.PI)),
      'ctl': '28px',
      'row': '27px',
      'pad': '13px',
      'spring': CALM,
      'glide': CALM,
      'fast': '.16s',
      'move': '.22s',
    },
  },
} satisfies Record<string, Theme>;

export type ThemeId = keyof typeof THEMES;
