import { expect, test } from 'vitest';
import { BOXES, COLOUR_TOKENS, contrastOf, LEAVES, partsCss, readable, sizesCss, Theme, unreadable, type Colours } from '../src/protocol/index.ts';
import { ledger } from '../src/plugins/ledger/engine.ts';
import { coloursFrom } from '../src/ui/theme/colour.ts';
import { corners, polygon, square } from '../src/ui/theme/shapes.ts';
import { THEMES } from '../src/ui/theme/tokens.ts';

const seeds = ['#1c7c8c', '#e8622c', '#5f8a3a', '#8a5cc2', '#c2486b', '#5b6b7f', '#ffff00', '#000000', '#ffffff'];
const looks = [false, true].flatMap((isDark) => [false, true].map((isMore) => ({ isDark, isMore })));

/** Always the same row of numbers for a seed. */
function chance(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('every palette of Puffin itself can be read as it is', () => {
  for (const seed of seeds) for (const isDark of [false, true]) expect([seed, isDark, unreadable(coloursFrom({ seed, isDark, contrast: 0 }))]).toEqual([seed, isDark, []]);
  for (const seed of seeds) for (const isDark of [false, true]) expect([seed, isDark, readable(coloursFrom({ seed, isDark, contrast: 0 }), { isDark, isMore: false }).changed]).toEqual([seed, isDark, []]);
});

test('whatever colours a theme has, text can be read afterwards', () => {
  const next = chance(7);
  const any = () => `#${Array.from({ length: 3 }, () => Math.floor(next() * 256).toString(16).padStart(2, '0')).join('')}`;
  for (let round = 0; round < 300; round++) {
    const colours = Object.fromEntries(COLOUR_TOKENS.map((one) => [one, round < 5 ? '#777777' : any()])) as Colours;
    for (const look of looks) {
      const { colours: now, changed } = readable(colours, look);
      expect([round, unreadable(now)]).toEqual([round, []]);
      expect(changed.length).toBeGreaterThan(0);
      if (look.isMore) expect(contrastOf(now['on-surface'], now.pane)).toBeGreaterThanOrEqual(7);
      expect(readable(now, look).changed).toEqual([]); // It is done in one go.
    }
  }
});

test('Ledger is a folder with the same values as before', () => {
  const theme = ledger.manifest.theme!;
  const css = sizesCss(theme);
  const { tokens, icons } = THEMES.ledger;
  for (const [token, value] of Object.entries(css)) {
    const was = tokens[token as keyof typeof tokens];
    if (token === 'font-display') expect([was.split(',')[0], value.split(',')[0]]).toEqual(['"Roboto Slab"', '"Roboto Slab"']);
    else expect([token, value.replaceAll(/\s|\b0(?=\.)/g, '')]).toEqual([token, was.replaceAll(/\s/g, '')]);
  }
  const same = Object.keys(tokens).filter((token) => !(token in css) && tokens[token as keyof typeof tokens] !== THEMES.standard.tokens[token as keyof typeof tokens]);
  expect(same).toEqual(['shape-a', 'shape-b', 'shape-c', 'shape-d']);
  const turned = (degrees: number) => (degrees * Math.PI) / 180;
  expect(theme.shapes!.map((one) => (one.is === 'corners' ? polygon(corners(one.count, turned(one.turn))) : polygon(square)))).toEqual(same.map((token) => tokens[token as 'shape-a']));
  expect(theme.icons).toBe(icons);
});

test('a theme is only names, numbers and colours: nothing in it can be CSS', () => {
  const theme = (change: object) => Theme.safeParse(change).success;
  expect(theme({})).toBe(true);
  for (const text of ['red', 'url(https://x.test)', '#fff', '#1c7c8c; display: none', 'var(--x)', '#1c7c8c\n'])
    expect([text, theme({ colours: { light: { surface: text } } })]).toEqual([text, false]);
  for (const name of ['x"; } * { display: none } .y { font: "', 'url(x)', 'Webdings', 'Zapf Dingbats', 'Apple Color Emoji', '', 'a, b']) expect([name, theme({ sizes: { font: [name] } })]).toEqual([name, false]);
  for (const sizes of [{ 't-body': 2 }, { 't-body': 99 }, { lh: 0 }, { 't-body': '14px' }, { 't-body': NaN }, { 't-body': Infinity }, { side: 5000 }, { spring: [0, 0, 5, 1] }, { spring: 'ease' }, { fast: 60 }, { 'z-index': 1 }]) expect([sizes, theme({ sizes })]).toEqual([sizes, false]);
  for (const path of ['M0 0"/><script>', 'url(#x)', 'M0 0;']) expect([path, theme({ paths: { folder: path } })]).toEqual([path, false]);
  for (const file of ['../x.woff2', '/x.woff2', 'https://x.test/x.woff2', 'a//b.woff2', 'x.ttf', '.x.woff2']) expect([file, theme({ fonts: [{ name: 'X', file }] })]).toEqual([file, false]);
  for (const parts of [
    { approval: { background: 'card' } }, { tab: { display: 'none' } }, { tab: { opacity: 0 } }, { tab: { background: '#ffffff' } }, { tab: { background: 'on-surface' } }, { tab: { color: 'card' } },
    { pane: { background: 'primary' } }, { pane: { height: 0 } }, { tab: { size: 1 } }, { tab: { hover: { size: 40 } } }, { tab: { padding: [-20, 0] } }, { tab: { border: { width: 40, colour: 'outline' } } },
  ]) expect([parts, theme({ parts })]).toEqual([parts, false]);
});

test('the rules for parts reach only parts, and nothing that is of Puffin itself', () => {
  const css = partsCss(Theme.parse({ parts: { tab: { background: 'primary-container', radius: 0, padding: [2, 8], letters: 'capitals', selected: { background: 'primary' }, hover: { border: { width: 1, colour: 'outline' } } }, sidebar: { background: 'card' }, chip: {} } }));
  const own = ':not([data-own], [data-own] *)';
  expect(css.split('\n')).toEqual([
    `[data-part="sidebar"]${own} { background: var(--card); color: var(--on-surface) }`,
    `[data-part="tab"]${own} { background: var(--primary-container); color: var(--on-primary-container); --on-surface-variant: var(--on-primary-container); border-radius: 0px; padding: 2px 8px; text-transform: uppercase }`,
    `[data-part="tab"]${own}:hover { border: 1px solid var(--outline) }`,
    expect.stringMatching(/^\[data-part="tab"\]:not\(\[data-own\], \[data-own\] \*\):is\(.*\) \{ background: var\(--primary\); color: var\(--on-primary\); --on-surface-variant: var\(--on-primary\) \}$/),
  ]);
  // Every background that a part can have goes with a text that can be read on it.
  const all = [...BOXES, ...LEAVES];
  expect(new Set(all).size).toBe(all.length);
  const tokens = new Set<string>(COLOUR_TOKENS);
  const accents = ['primary', 'primary-container', 'secondary', 'secondary-container', 'tertiary', 'tertiary-container', 'inverse-surface', 'raised'];
  for (const background of accents) {
    const [, text] = /; color: var\(--([a-z-]+)\)/.exec(partsCss(Theme.parse({ parts: { tab: { background } } })))!;
    expect([text, tokens.has(text!)]).toEqual([text, true]);
    expect(unreadable({ [background]: '#777777', [text!]: '#777777' })).toHaveLength(1);
  }
});
