import { expect, test } from 'vitest';
import { coloursFrom, seedFromHue } from '../../src/ui/theme/colour.ts';
import { THEMES, type ColourToken } from '../../src/ui/theme/tokens.ts';

const light = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = parseInt(hex.slice(at, at + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [high, low] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
};

/** Text, and everything it lies on somewhere. */
const PAIRS: [ColourToken, ColourToken[]][] = [
  ['on-surface', ['pane', 'pane-2', 'card', 'raised', 'surface-container', 'surface-container-high', 'surface-container-highest']],
  ['on-surface-variant', ['pane', 'pane-2', 'card', 'raised', 'surface-container', 'surface-container-high', 'surface-container-highest']],
  ['primary', ['pane', 'pane-2', 'card', 'raised', 'surface-container', 'surface-container-highest']],
  ['on-primary', ['primary']],
  ['on-secondary-container', ['secondary-container']],
  ['on-tertiary-container', ['tertiary-container']],
  ['on-tertiary', ['tertiary']],
  ['inverse-on-surface', ['inverse-surface']],
  ['inverse-primary', ['inverse-surface']],
  ['good', ['card']],
  ['error', ['card', 'pane', 'pane-2']],
  ['on-good-container', ['good-container']],
  ['on-bad-container', ['bad-container']],
  ...(['code-key', 'code-str', 'code-num', 'code-fn', 'code-dim'] as const).map((token): [ColourToken, ColourToken[]] => [token, ['surface-container-high']]),
];

test('text can be read in every colour of the slider, light and dark', () => {
  const bad: string[] = [];
  for (let hue = 0; hue < 360; hue += 10) {
    for (const isDark of [false, true]) {
      const colours = coloursFrom({ seed: seedFromHue(hue), isDark, contrast: 0 });
      for (const [text, grounds] of PAIRS) {
        for (const ground of grounds) {
          const found = contrast(colours[text], colours[ground]);
          if (found < 4.5) bad.push(`${text} on ${ground}, hue ${hue}, ${isDark ? 'dark' : 'light'}: ${found.toFixed(2)}`);
        }
      }
    }
  }
  expect(bad).toEqual([]);
});

test('every theme sets every token', () => {
  const tokens = Object.keys(THEMES.standard.tokens);
  for (const theme of Object.values(THEMES)) expect(Object.keys(theme.tokens)).toEqual(tokens);
});
