import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { argbFromHex, Hct } from '@material/material-color-utilities';
import { slab } from '../src/plugins/moss/files.ts';
import { BACKGROUNDS, BOXES, COLOUR_TOKENS, contrastOf, LEAVES, partsCss, readable, sizesCss, Theme, unreadable, type Colours } from '../src/protocol/index.ts';
import { ledger } from '../src/plugins/ledger/engine.ts';
import { coloursFrom, coloursOf } from '../src/ui/theme/colour.ts';
import { corners, polygon } from '../src/ui/theme/shapes.ts';
import { partRules, sampleRules } from '../src/ui/theme/parts.ts';
import { tokensOf } from '../src/ui/theme/tokens.ts';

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

test('two colours are enough: backgrounds that clearly have the first, light and dark, and what can be clicked has the second', () => {
  const hct = (colour: string) => Hct.fromInt(argbFromHex(colour));
  const apart = (a: string, b: string) => Math.abs(((hct(a).hue - hct(b).hue + 540) % 360) - 180);
  const next = chance(11);
  const any = () => `#${Array.from({ length: 3 }, () => Math.floor(next() * 256).toString(16).padStart(2, '0')).join('')}`;
  const pairs = [['#0b1d3a', '#ffc857'], ['#dbe8d3', '#a8480f'], ['#808080', '#ff0000'], ['#000000', '#ffffff'], ['#ffffff', '#000000'], ['#ffff00', '#ffff00'], ...Array.from({ length: 200 }, () => [any(), any()])] as [string, string][];
  for (const [background, accent] of pairs) for (const { isDark, isMore } of looks) {
    const about = `${background} ${accent} ${isDark ? 'dark' : 'light'}`;
    const theme = Theme.parse({ [isDark ? 'dark' : 'light']: { background, accent } });
    const { colours, moved } = coloursOf(theme, accent, isDark, isMore);
    expect([about, unreadable(colours), moved]).toEqual([about, [], 0]);
    for (const one of BACKGROUNDS) expect(contrastOf(colours[one], isDark ? '#000000' : '#ffffff'), `${about} ${one}`).toBeLessThan(2.2);
    // No two that lie on each other are the same.
    for (const [on, under] of [['card', 'pane'], ['raised', 'card'], ['surface-container', 'pane'], ['surface-container-high', 'pane'], ['secondary-container', 'pane-2'], ['primary-container', 'pane']] as const) expect(colours[on], `${about} ${on} on ${under}`).not.toBe(colours[under]);
    if (hct(background).chroma < 8) continue;
    for (const one of ['surface-container', 'card', 'pane-2', 'surface-container-highest'] as const) {
      expect(hct(colours[one]).chroma, `${about} ${one}`).toBeGreaterThan(isDark ? 6 : 4);
      expect(apart(colours[one], background), `${about} ${one}`).toBeLessThan(isDark ? 25 : 12);
    }
    if (!isDark) for (const one of ['surface-container-high', 'secondary-container', 'primary-container'] as const) expect(hct(colours[one]).chroma, `${about} ${one}`).toBeGreaterThan(11);
    if (hct(accent).chroma > 15 && !isMore) expect(apart(colours.primary, accent), `${about} primary`).toBeLessThan(20);
  }
});

test('the messages of the user have the normal colour of text wherever that can be read, and else one that can', () => {
  const next = chance(5);
  const any = () => `#${Array.from({ length: 3 }, () => Math.floor(next() * 256).toString(16).padStart(2, '0')).join('')}`;
  const all = (colour: () => string) => Object.fromEntries(COLOUR_TOKENS.map((one) => [one, colour()]));
  const both = (colour: () => string) => Theme.parse({ colours: { light: all(colour), dark: all(colour) } });
  for (const { isDark, isMore } of looks) {
    for (const theme of [null, ledger.manifest.theme!]) for (const seed of seeds) {
      const { colours } = coloursOf(theme, seed, isDark, isMore);
      // With more contrast the background is dark in light too, and the text on it white.
      if (!isMore) expect([seed, isDark, colours['on-message']]).toEqual([seed, isDark, colours['on-surface']]);
      expect(contrastOf(colours['on-message'], colours['secondary-container'])).toBeGreaterThanOrEqual(isMore ? 7 : 4.5);
    }
    for (const theme of [both(() => '#ffffff'), both(() => '#000000'), both(() => '#777777'), ...Array.from({ length: 200 }, () => both(any)), ...Array.from({ length: 200 }, () => Theme.parse({ dark: { background: any(), accent: any() } }))]) {
      const { colours } = coloursOf(theme, '#1c7c8c', isDark, isMore);
      // Of two colours in the middle neither black nor white gives more than this.
      expect(contrastOf(colours['on-message'], colours['secondary-container'])).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('one mode is enough for both, the user can take another accent, and themes without the two are as they were', () => {
  const night = Theme.parse({ dark: { background: '#0b1d3a', accent: '#ffc857' } });
  const plain = Theme.parse({ light: { background: '#0b1d3a', accent: '#ffc857' }, dark: { background: '#0b1d3a', accent: '#ffc857' } });
  for (const isDark of [false, true]) {
    expect(coloursOf(night, '#ffc857', isDark)).toEqual(coloursOf(plain, '#ffc857', isDark));
    const [own, chosen] = [coloursOf(night, '#ffc857', isDark).colours, coloursOf(night, '#c2486b', isDark).colours];
    expect(BACKGROUNDS.map((one) => chosen[one])).toEqual(BACKGROUNDS.map((one) => own[one]));
    expect(chosen.primary).not.toBe(own.primary);
    expect(coloursOf(Theme.parse({ seed: '#5f8a3a' }), '#5f8a3a', isDark).colours).toMatchObject(coloursFrom({ seed: '#5f8a3a', isDark, contrast: 0 }));
  }
  // A single colour goes over what was made, and only that counts as another tone.
  const single = Theme.parse({ dark: { background: '#0b1d3a' }, colours: { dark: { card: '#203a66', 'on-surface': '#203a66' } } });
  const { colours, moved } = coloursOf(single, '#0b1d3a', true);
  expect([colours.card, moved]).toEqual(['#203a66', 1]);
});

test('Ledger is square, tight and quiet, and what it leaves out is as in Puffin', () => {
  const theme = ledger.manifest.theme!;
  const [own, tokens] = [tokensOf(null), tokensOf(theme)];
  expect(Object.keys(tokens)).toEqual(Object.keys(own));
  expect(tokens).toMatchObject({ 'r-pane': '0px', 'ctl': '28px', 'fast': '0.16s', 'lh': '1.42', 'glide': 'cubic-bezier(0.2,0,0,1)', 'font-display': '"Roboto Slab", "Georgia", system-ui, sans-serif' });
  expect(tokens['shape-c']).toBe(polygon(corners(8, Math.PI / 8)));
  const left = Object.keys(own).filter((token) => !(token in sizesCss(theme)) && !/^(shape|own)-/.test(token)) as (keyof typeof own)[];
  expect(left).toEqual(['font', 'font-code', 'wave', 'rail', 'side', 'side-narrow']);
  for (const token of left) expect(tokens[token]).toBe(own[token]);
});

test('what you agree to, commands and changes never use a font of a theme that is its own or cannot be read', () => {
  const theme = Theme.parse({ sizes: { 'font': ['Loud'], 'font-code': ['loud code', 'Menlo'] }, fonts: [{ name: 'Loud', file: 'loud.woff2' }, { name: 'Loud Code', file: 'code.woff2' }] });
  const [own, tokens] = [tokensOf(null), tokensOf(theme)];
  expect(tokens).toMatchObject({ 'font': '"Loud", system-ui, sans-serif', 'own-font': own.font, 'own-font-display': own['font-display'], 'font-code': '"loud code", "Menlo", ui-monospace, monospace', 'own-font-code': '"Menlo", ui-monospace, monospace' });
  // Every Mac has these two: one draws ornaments, in the other nobody can read a path.
  expect(tokensOf(Theme.parse({ sizes: { 'font': ['Bodoni Ornaments', 'Zapfino'], 'font-code': ['Zapfino'] } }))).toMatchObject({ 'own-font': own.font, 'own-font-code': own['font-code'] });
  const known = tokensOf(ledger.manifest.theme!);
  expect(known['own-font-display']).toBe(known['font-display']);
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

test('every part of a theme has its place in the window, and nothing reaches what is only of Puffin', () => {
  for (const name of [...BOXES, ...LEAVES]) {
    const rules = partRules(Theme.parse({ parts: { [name]: { radius: 3 } } }));
    expect([name, rules]).toEqual([name, expect.stringMatching(/^@scope \(:root\) to \(\.themesample\) \{\n:is\([#.][^{]+\):not\(:is\(\.approval, [^{]+\) \*\) \{ border-radius: 3px \}\n\}$/)]);
    // A sample never reaches the window itself, which has these by id.
    expect(sampleRules(Theme.parse({ parts: { [name]: { radius: 3 } } }))).toMatch(/^@scope \(\.themesample\) \{\n:is\(\.[^#]+$/);
  }
});

test('a font says itself whether it has every weight', async () => {
  vi.stubGlobal('window', { puffin: { listen: () => {} } });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('CSSStyleSheet', class {});
  const { hasAllWeights } = await import('../src/ui/theme/fonts.ts');
  const font = (path: string) => hasAllWeights(readFileSync(join(import.meta.dirname, '../src', path)));
  expect(['google-sans-flex-latin-rond', 'google-sans-code-latin-wght', 'roboto-slab-latin-wght'].map((name) => font(`ui/theme/fonts/${name}-normal.woff2`))).toEqual([true, true, true]);
  expect([hasAllWeights(new Uint8Array(Buffer.from(slab, 'base64'))), hasAllWeights(new Uint8Array(20)), hasAllWeights(new Uint8Array())]).toEqual([false, false, false]);
  vi.unstubAllGlobals();
});
