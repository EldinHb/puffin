import { z } from 'zod';

// What a theme can change, and how far. A theme is data: names, numbers and colours, never CSS. So nothing in
// it can hide, move, cover or load something. The window turns it into CSS with the functions below.

/** Material roles, all set from one seed colour by the window. A theme can set each by itself. */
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
export type Colours = Record<ColourToken, string>;

export const Colour = z.string().regex(/^#[0-9a-f]{6}$/i, 'a colour such as #1c7c8c');

/** A font that draws pictures instead of letters would make everything unreadable. */
const FontName = z.string().regex(/^[\p{L}\d][\p{L}\d .-]{0,60}$/u, 'the name of a font').refine((name) => !/dingbat|[wW]ebdings|wingdings|symbol|emoji|braille|last ?resort/i.test(name), 'a font with letters');
const fonts = z.array(FontName).min(1).max(6);
/** In pixels, but `rond`, `w-display` and `lh`. */
const from = (min: number, max: number) => z.number().min(min).max(max);
/** As in CSS: x of a point goes from 0 to 1. */
const bezier = z.tuple([from(0, 1), from(-1, 2), from(0, 1), from(-1, 2)]);

/** Everything that is not a colour. In CSS, `r-pane` is `var(--r-pane)`. */
const SIZES = {
  // Type. Puffin adds a font that is always there.
  'font': fonts,
  'font-display': fonts,
  'font-code': fonts,
  /** How round the letters are, for fonts that know it. */
  'rond': from(0, 100),
  /** How heavy a title is. */
  'w-display': from(300, 900),
  't-hero': from(20, 48),
  't-title': from(16, 28),
  't-head': from(13, 20),
  't-body': from(12, 18),
  't-small': from(11, 16),
  't-code': from(11, 17),
  /** The height of a line, by the size of its letters. */
  'lh': from(1.25, 1.9),
  // Shape: corners.
  'r-s': from(0, 99),
  'r-m': from(0, 99),
  'r-l': from(0, 99),
  'r-xl': from(0, 99),
  'r-full': from(0, 99),
  /** While something is pressed. */
  'r-press': from(0, 99),
  'r-pane': from(0, 40),
  // Spacing: the height of buttons and rows, the room around things, the width of the rail and the sidebar.
  'ctl': from(24, 48),
  'row': from(22, 48),
  'pad': from(6, 28),
  'rail': from(48, 96),
  'side': from(200, 420),
  /** In a window of 1200 pixels or less. */
  'side-narrow': from(180, 320),
  // Motion: two curves, and two times in seconds. A Mac that asks for less motion wins.
  'spring': bezier,
  'glide': bezier,
  'fast': from(0, 1),
  'move': from(0, 1.5),
};
export type SizeToken = keyof typeof SIZES;

/** The outline of the marks of agents, four of them. */
export const Shape = z.discriminatedUnion('is', [
  z.strictObject({ is: z.literal('square') }),
  /** `turn` is in degrees. */
  z.strictObject({ is: z.literal('wave'), bumps: z.number().int().min(2).max(12), depth: from(0, 0.25), turn: from(-360, 360).default(0) }),
  z.strictObject({ is: z.literal('corners'), count: z.number().int().min(3).max(12), turn: from(-360, 360).default(0) }),
]);
export type Shape = z.infer<typeof Shape>;

/** The background of what holds other things. Every text of Puffin can be read on each. */
export const BACKGROUNDS = ['surface', 'surface-container-lowest', 'surface-container-low', 'surface-container', 'surface-container-high', 'surface-container-highest', 'pane', 'pane-2', 'card', 'raised'] as const;
const ACCENTS = ['primary', 'primary-container', 'secondary', 'secondary-container', 'tertiary', 'tertiary-container', 'inverse-surface'] as const;
const LINES = ['outline', 'outline-variant', 'primary', 'secondary', 'tertiary', 'on-surface'] as const;

/** Parts of the window that hold other parts. */
export const BOXES = ['title-bar', 'rail', 'sidebar', 'pane', 'tab-row', 'composer', 'card', 'code', 'quote', 'table', 'menu', 'palette', 'field', 'strip'] as const;
/** Parts with one text in them. */
export const LEAVES = [
  'rail-button', 'sidebar-heading', 'sidebar-row', 'tab', 'start-title', 'heading', 'your-message', 'step', 'button', 'button-soft', 'button-quiet', 'chip', 'segment', 'badge',
  'menu-row', 'palette-row', 'list-row', 'agent-mark', 'link', 'tooltip',
] as const;
export type PartName = (typeof BOXES)[number] | (typeof LEAVES)[number];

const looks = <const B extends readonly [string, ...string[]]>(backgrounds: B) => ({
  /** The text on it gets the colour that goes with it. */
  background: z.enum(backgrounds).optional(),
  border: z.strictObject({ width: from(0, 3), colour: z.enum(LINES) }).optional(),
  radius: from(0, 99).optional(),
});
const partOf = <const B extends readonly [string, ...string[]]>(backgrounds: B) => ({
  ...looks(backgrounds),
  /** Above and below, and at the sides. */
  padding: z.tuple([from(0, 24), from(0, 32)]).optional(),
  gap: from(0, 24).optional(),
  shadow: z.enum(['none', 'small', 'large']).optional(),
  font: z.enum(['font', 'font-display', 'font-code']).optional(),
});
const BoxPart = z.strictObject(partOf(BACKGROUNDS));
const LeafPart = z.strictObject({
  ...partOf([...BACKGROUNDS, ...ACCENTS]),
  size: from(11, 40).optional(),
  weight: from(300, 900).optional(),
  letters: z.enum(['as-is', 'capitals']).optional(),
  /** Between letters. */
  spacing: from(-0.5, 2).optional(),
  height: from(20, 56).optional(),
  /** With the mouse on it. */
  hover: z.strictObject(looks([...BACKGROUNDS, ...ACCENTS])).optional(),
  /** The tab that is open, the row that is chosen. */
  selected: z.strictObject(looks([...BACKGROUNDS, ...ACCENTS])).optional(),
});
type Parts = Partial<Record<(typeof BOXES)[number], z.infer<typeof BoxPart>> & Record<(typeof LEAVES)[number], z.infer<typeof LeafPart>>>;

const optional = <K extends string, S extends z.ZodType>(names: readonly K[], shape: S) => Object.fromEntries(names.map((name) => [name, shape.optional()])) as Record<K, z.ZodOptional<S>>;
const colours = z.strictObject(optional(COLOUR_TOKENS, Colour));

const Plain = z.strictObject({
  /** What is behind everything. Only its colour counts: the window makes the tones of it, pale in light and deep in dark. */
  background: Colour,
  /** What can be clicked. Without it that comes from the background too. */
  accent: Colour.optional(),
});

export const Theme = z.strictObject({
  /** The two colours that most themes need. With only one of the modes, the other is made of the same two. */
  light: Plain.optional(),
  dark: Plain.optional(),
  /** One colour for all others, for a calm look with nearly white and nearly black backgrounds. The user can take another. */
  seed: Colour.optional(),
  /** Colour by colour, in place of what Puffin makes. What cannot be read gets another tone. */
  colours: z.strictObject({ light: colours.optional(), dark: colours.optional() }).optional(),
  sizes: z.strictObject(Object.fromEntries(Object.entries(SIZES).map(([name, shape]) => [name, shape.optional()])) as { [K in SizeToken]: z.ZodOptional<(typeof SIZES)[K]> }).default({}),
  shapes: z.tuple([Shape, Shape, Shape, Shape]).optional(),
  icons: z.enum(['rounded', 'sharp']).default('rounded'),
  /** Icons of its own by the names of Puffin's: the `d` of a path in a box of 960 by 960 that begins at 0 and -960, as Material Symbols have. */
  paths: z.record(z.string().regex(/^[a-z][a-z0-9_]*$/).max(60), z.string().max(8000).regex(/^[MmLlHhVvCcSsQqTtAaZz\d\s,.eE+-]+$/, 'a path of an SVG')).refine((all) => Object.keys(all).length <= 200, 'at most 200 icons').optional(),
  /** Files in its folder, for the names in `font`. Never used for approvals, commands and changes in code. */
  fonts: z.array(z.strictObject({ name: FontName, file: z.string().max(200).regex(/^[\w-]+(\/[\w-]+)*\.woff2$/, 'a .woff2 file in its folder') })).max(6).optional(),
  parts: z.strictObject({ ...optional(BOXES, BoxPart), ...optional(LEAVES, LeafPart) }).optional(),
});
export type Theme = z.infer<typeof Theme>;

/** The two colours of a mode, or null for a theme that has none. */
export const plainOf = (theme: Theme | null, isDark: boolean) => (isDark ? (theme?.dark ?? theme?.light) : (theme?.light ?? theme?.dark)) ?? null;

/** The one colour that a theme brings, in the place of which the user can choose another. */
export function seedOfTheme(theme: Theme | null): string | null {
  const plain = plainOf(theme, true);
  return theme?.seed ?? plain?.accent ?? plain?.background ?? null;
}

// To CSS.

const ALWAYS = { 'font': 'system-ui, sans-serif', 'font-display': 'system-ui, sans-serif', 'font-code': 'ui-monospace, monospace' };
const BARE = new Set(['rond', 'w-display', 'lh']);

/** The values of `sizes` for CSS, by token. What a theme leaves out stays as Puffin has it. */
export function sizesCss({ sizes }: Pick<Theme, 'sizes'>): Partial<Record<SizeToken, string>> {
  return Object.fromEntries(Object.entries(sizes).filter(([, value]) => value !== undefined).map(([name, value]) => {
    if (name in ALWAYS) return [name, [...(value as string[]).map((one) => `"${one}"`), ALWAYS[name as keyof typeof ALWAYS]].join(', ')];
    if (Array.isArray(value)) return [name, `cubic-bezier(${value.join()})`];
    return [name, name === 'fast' || name === 'move' ? `${value}s` : BARE.has(name) ? String(value) : `${value}px`];
  }));
}

const textOn = (background: string) => ((BACKGROUNDS as readonly string[]).includes(background) ? 'on-surface' : background === 'inverse-surface' ? 'inverse-on-surface' : `on-${background}`);
const SHADOWS = { none: 'none', small: '0 1px 3px #0003', large: '0 6px 24px #0004' };
const SELECTED = ':is([aria-selected="true"], [aria-pressed="true"], [aria-current]:not([aria-current="false"]), [data-selected])';

/**
 * The rules for the parts of a theme. The window marks each part with `data-part`. What has `data-own`, and all
 * in it, is only of Puffin and no rule reaches it: approvals, the review before something is sent, Accept, and
 * the bar with the name of a plugin.
 */
export function partsCss({ parts = {} }: Pick<Theme, 'parts'>): string {
  const own = ':not([data-own], [data-own] *)';
  const body = (part: z.infer<typeof LeafPart>) =>
    [
      part.background && `background: var(--${part.background}); color: var(--${textOn(part.background)})`,
      // A softer text in it would be made for a surface.
      part.background && textOn(part.background) !== 'on-surface' && `--on-surface-variant: var(--${textOn(part.background)})`,
      part.border && `border: ${part.border.width}px solid var(--${part.border.colour})`,
      part.radius !== undefined && `border-radius: ${part.radius}px`,
      part.padding && `padding: ${part.padding[0]}px ${part.padding[1]}px`,
      part.gap !== undefined && `gap: ${part.gap}px`,
      part.shadow && `box-shadow: ${SHADOWS[part.shadow]}`,
      part.font && `font-family: var(--${part.font})`,
      part.size !== undefined && `font-size: ${part.size}px`,
      part.weight !== undefined && `font-weight: ${part.weight}`,
      part.letters && `text-transform: ${part.letters === 'capitals' ? 'uppercase' : 'none'}`,
      part.spacing !== undefined && `letter-spacing: ${part.spacing}px`,
      part.height !== undefined && `min-height: ${part.height}px`,
    ].filter(Boolean).join('; ');
  return (Object.entries(parts as Parts) as [PartName, z.infer<typeof LeafPart>][]).flatMap(([name, { hover, selected, ...rest }]) => {
    const at = `[data-part="${name}"]${own}`;
    return [[at, rest], [`${at}:hover`, hover], [`${at}${SELECTED}`, selected]].flatMap(([selector, look]) => {
      const text = look ? body(look as z.infer<typeof LeafPart>) : '';
      return text ? [`${selector as string} { ${text} }`] : [];
    });
  }).join('\n');
}

// Contrast, as WCAG counts it.

const channels = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
const light = (colour: string) => {
  const [r, g, b] = channels(colour).map((one) => (one / 255 <= 0.04045 ? one / 255 / 12.92 : ((one / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrastOf = (a: string, b: string) => {
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

/** The nearest colour on the way to black or white that has this contrast with all of these. With none, the best. */
function moved(colour: string, against: string[], least: number, ends: ('#000000' | '#ffffff')[]): string {
  const worst = (one: string) => Math.min(...against.map((other) => contrastOf(one, other)));
  if (worst(colour) >= least) return colour;
  const found: { colour: string; way: number; worst: number }[] = [];
  for (const end of ends) {
    const [from, to] = [channels(colour), channels(end)];
    for (let way = 1; way <= 50; way++) {
      const next = `#${from.map((one, index) => Math.round(one + ((to[index]! - one) * way) / 50).toString(16).padStart(2, '0')).join('')}`;
      if (worst(next) < least && way < 50) continue;
      found.push({ colour: next, way, worst: worst(next) });
      break;
    }
  }
  const good = found.filter((one) => one.worst >= least).sort((a, b) => a.way - b.way)[0];
  return (good ?? found.sort((a, b) => b.worst - a.worst)[0]!).colour;
}

const ON_SURFACES = ['on-surface', 'on-surface-variant', 'primary', 'error', 'good', 'code-key', 'code-str', 'code-num', 'code-fn', 'code-dim'] as const;
/** A text and what is behind it. */
const PAIRS: [ColourToken, ColourToken][] = [
  ...(['primary', 'secondary', 'tertiary', 'error'] as const).flatMap((one): [ColourToken, ColourToken][] => [[`on-${one}`, one], [`on-${one}-container`, `${one}-container`]]),
  ['on-good-container', 'good-container'], ['on-bad-container', 'bad-container'], ['inverse-on-surface', 'inverse-surface'], ['inverse-primary', 'inverse-surface'],
];
const TEXT = 4.5;
const LINE = 3;
/** So much that every text can still stand out on it. */
const SURFACE = 9;

/**
 * The same colours, with another tone where text could not be read: 4.5 to 1, and 3 to 1 for lines, or 7 and 4.5
 * for who wants more contrast. `changed` names those. Give it every palette in which a theme sets a colour itself.
 */
export function readable(given: Colours, { isDark, isMore }: { isDark: boolean; isMore: boolean }): { colours: Colours; changed: ColourToken[] } {
  const colours = { ...given };
  const far = isDark ? '#ffffff' : '#000000';
  const [text, line] = isMore ? [7, TEXT] : [TEXT, LINE];
  for (const one of BACKGROUNDS) colours[one] = moved(colours[one], [far], SURFACE, [isDark ? '#000000' : '#ffffff']);
  const surfaces = BACKGROUNDS.map((one) => colours[one]);
  for (const one of ON_SURFACES) colours[one] = moved(colours[one], surfaces, text, [far]);
  colours.outline = moved(colours.outline, surfaces, line, [far]);
  for (const [one, behind] of PAIRS) colours[one] = moved(colours[one], [colours[behind]], text, ['#000000', '#ffffff']);
  return { colours, changed: COLOUR_TOKENS.filter((one) => colours[one] !== given[one]) };
}

/** The backgrounds that a theme sets too dark for light, or too light for dark. `readable` gives them another tone, with all that is on them. */
export const surfacesOfOther = (colours: Partial<Colours>, isDark: boolean): ColourToken[] => BACKGROUNDS.filter((one) => colours[one] && contrastOf(colours[one], isDark ? '#ffffff' : '#000000') < SURFACE);

/** The backgrounds that a theme leaves to the seed while it gives others a clear colour. A seed only tints, so those are nearly grey beside it. */
export function surfacesLeft(colours: Partial<Colours>): ColourToken[] {
  const isClear = (colour: string) => {
    const all = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255);
    const [most, least] = [Math.max(...all), Math.min(...all)];
    return (most - least) / (1 - Math.abs(most + least - 1) || 1) > 0.25;
  };
  return BACKGROUNDS.some((one) => colours[one] && isClear(colours[one])) ? BACKGROUNDS.filter((one) => !colours[one]) : [];
}

/** What cannot be read in the colours that a theme sets itself, for who makes it. Only where it sets both. */
export function unreadable(colours: Partial<Colours>): { text: ColourToken; on: ColourToken; contrast: number; least: number }[] {
  const pairs = [...ON_SURFACES.flatMap((one) => BACKGROUNDS.map((on) => [one, on, TEXT] as const)), ...BACKGROUNDS.map((on) => ['outline', on, LINE] as const), ...PAIRS.map(([one, on]) => [one, on, TEXT] as const)];
  return pairs.flatMap(([one, on, least]) => {
    const [a, b] = [colours[one], colours[on]];
    const contrast = a && b ? contrastOf(a, b) : least;
    return contrast < least ? [{ text: one, on, contrast: Math.floor(contrast * 10) / 10, least }] : [];
  });
}
