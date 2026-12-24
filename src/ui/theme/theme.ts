import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { coloursFrom } from './colour.ts';
import { THEMES, type Theme, type ThemeId } from './tokens.ts';

export const MODES = ['light', 'dark', 'system'] as const;
export type Mode = (typeof MODES)[number];

export const SEEDS = [
  { name: 'Sea', seed: '#1c7c8c' },
  { name: 'Beak', seed: '#e8622c' },
  { name: 'Moss', seed: '#5f8a3a' },
  { name: 'Heather', seed: '#8a5cc2' },
  { name: 'Rose', seed: '#c2486b' },
  { name: 'Slate', seed: '#5b6b7f' },
] as const;

export interface Appearance {
  theme: ThemeId;
  mode: Mode;
  /** The one colour that all others come from. */
  seed: string;
}

export const appearance = savedStore<Appearance>('appearance', { theme: 'standard', mode: 'system', seed: SEEDS[0].seed }, (saved) => {
  if (!isRecord(saved)) return null;
  const { theme, mode, seed } = saved;
  const isKnown = typeof theme === 'string' && Object.hasOwn(THEMES, theme) && MODES.includes(mode as Mode);
  return isKnown && typeof seed === 'string' && /^#[0-9a-f]{6}$/i.test(seed) ? (saved as unknown as Appearance) : null;
});

export const setAppearance = (change: Partial<Appearance>) => appearance.set((now) => ({ ...now, ...change }));

const prefersDark = matchMedia('(prefers-color-scheme: dark)');
const prefersContrast = matchMedia('(prefers-contrast: more)');

function apply() {
  const { theme, mode, seed } = appearance.get();
  const isDark = mode === 'dark' || (mode === 'system' && prefersDark.matches);
  const { tokens }: Theme = THEMES[theme];
  const root = document.documentElement;
  const all = { ...tokens, ...coloursFrom({ seed, isDark, contrast: prefersContrast.matches ? 1 : 0 }) };
  for (const [token, value] of Object.entries(all)) root.style.setProperty(`--${token}`, value);
  root.style.colorScheme = isDark ? 'dark' : 'light';
}

/** Puts the tokens on the page, now and after every change. */
export function followAppearance() {
  apply();
  appearance.subscribe(apply);
  prefersDark.addEventListener('change', apply);
  prefersContrast.addEventListener('change', apply);
}
