import { PRODUCT, readable, Theme, type Colours, type Plugin } from '../../protocol/index.ts';
import { engineState, subscribe } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { coloursFrom } from './colour.ts';
import { partRules } from './parts.ts';
import { tokensOf } from './tokens.ts';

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

/** Puffin's own look. All others are of plugins, by their id. */
export const STANDARD = 'standard';

export interface Appearance {
  /** Of a plugin that is off or gone too: it counts again when that is back. */
  theme: string;
  mode: Mode;
  /** The one colour that all others come from. */
  seed: string;
  /** The same, chosen for a theme that brings a colour of its own. Null: the one of the theme. */
  seedForTheme: string | null;
}

const isColour = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

export const appearance = savedStore<Appearance>('appearance', { theme: STANDARD, mode: 'system', seed: SEEDS[0].seed, seedForTheme: null }, (saved) => {
  if (!isRecord(saved)) return null;
  const { theme, mode, seed, seedForTheme } = saved;
  if (typeof theme !== 'string' || !MODES.includes(mode as Mode) || !isColour(seed)) return null;
  return { theme, mode: mode as Mode, seed, seedForTheme: isColour(seedForTheme) ? seedForTheme : null };
});

export const setMode = (mode: Mode) => appearance.set((now) => ({ ...now, mode }));
export const chooseTheme = (theme: string) => appearance.set((now) => (now.theme === theme ? now : { ...now, theme, seedForTheme: null }));
export const chooseSeed = (seed: string) => appearance.set((now) => (themeNow.get()?.seed ? { ...now, seedForTheme: seed } : { ...now, seed }));
/** Which colour that is now. */
export const seedOf = ({ seed, seedForTheme }: Appearance, theme: Theme | null) => (theme?.seed ? (seedForTheme ?? theme.seed) : seed);

export interface ThemeChoice {
  id: string;
  name: string;
  about: string;
  /** Null for Puffin's own look. */
  theme: Theme | null;
}

export const themesOf = (plugins: Plugin[]): ThemeChoice[] => [
  { id: STANDARD, name: PRODUCT, about: 'Round, soft and springy', theme: null },
  ...plugins.flatMap(({ id, isOn, manifest: { name, description, theme } }) => (isOn && theme ? [{ id, name, about: description, theme }] : [])),
];

/** The theme in use. Kept for the next start, because the window is drawn before the engine says which there are. */
export const themeNow = savedStore<Theme | null>('theme', null, (saved) => Theme.safeParse(saved).data ?? null);

function findTheme() {
  const { plugins } = engineState();
  const { theme: wanted } = appearance.get();
  if (wanted === STANDARD) return themeNow.set(null);
  if (!plugins.length) return;
  const found = themesOf(plugins).find(({ id }) => id === wanted)?.theme ?? null;
  // The engine sends everything again after a lost connection, and the same theme has nothing to draw anew.
  if (JSON.stringify(found) !== JSON.stringify(themeNow.get())) themeNow.set(found);
}

/** What is on the page now. It tells when the colours or sizes there are other ones. */
export const lookNow = createStore({ /** How many colours of the theme got another tone, because a text could not be read. */ moved: 0 });

const prefersDark = matchMedia('(prefers-color-scheme: dark)');
const prefersContrast = matchMedia('(prefers-contrast: more)');
const parts = new CSSStyleSheet();
let partsNow = '';

/** Of the look in use, in this mode. */
export function coloursNow(isDark: boolean): { colours: Colours; moved: number } {
  const now = appearance.get();
  const theme = themeNow.get();
  const isMore = prefersContrast.matches;
  let colours: Colours = coloursFrom({ seed: seedOf(now, theme), isDark, contrast: isMore ? 1 : 0 });
  const own = theme?.colours?.[isDark ? 'dark' : 'light'];
  let moved = 0;
  if (own) {
    const checked = readable({ ...colours, ...own }, { isDark, isMore });
    colours = checked.colours;
    moved = checked.changed.length;
  }
  return { colours, moved };
}

function apply() {
  const { mode } = appearance.get();
  const theme = themeNow.get();
  const isDark = mode === 'dark' || (mode === 'system' && prefersDark.matches);
  const { colours, moved } = coloursNow(isDark);
  const root = document.documentElement;
  for (const [token, value] of Object.entries({ ...tokensOf(theme), ...colours })) root.style.setProperty(`--${token}`, value);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  const rules = theme ? partRules(theme) : '';
  if (rules !== partsNow) parts.replaceSync((partsNow = rules));
  // A line that waves is only for a theme with round shapes.
  root.toggleAttribute('data-square', theme?.sizes['r-full'] === 0);
  lookNow.set({ moved });
}

/** Puts the tokens on the page, now and after every change. */
export function followAppearance() {
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, parts];
  if (window.puffin.bare) themeNow.set(null); // The one that was kept can be what went wrong. It is chosen still.
  findTheme();
  apply();
  appearance.subscribe(() => {
    findTheme();
    apply();
  });
  themeNow.subscribe(apply);
  subscribe(findTheme);
  prefersDark.addEventListener('change', apply);
  prefersContrast.addEventListener('change', apply);
}
