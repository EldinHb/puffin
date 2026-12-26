import {
  argbFromHex,
  Blend,
  DynamicScheme,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  SchemeTonalSpot,
  TonalPalette,
  type DynamicColor,
} from '@material/material-color-utilities';
import { contrastOf, plainOf, readable, seedOfTheme, type Colours, type ColourToken, type Theme } from '../../protocol/index.ts';

const GREEN = 0xff2e7d32;
const RED_HUE = 25;

export interface ColourChoice {
  /** As #rrggbb. */
  seed: string;
  isDark: boolean;
  /** 0 is normal, 1 the most. */
  contrast: number;
}

/** The whole palette from one colour. */
export function coloursFrom({ seed, isDark, contrast }: ColourChoice): Record<ColourToken, string> {
  const source = argbFromHex(seed);
  const spot = new SchemeTonalSpot(Hct.fromInt(source), isDark, contrast);
  const scheme = new DynamicScheme({
    sourceColorHct: spot.sourceColorHct,
    variant: spot.variant,
    contrastLevel: contrast,
    isDark,
    primaryPalette: spot.primaryPalette,
    secondaryPalette: spot.secondaryPalette,
    tertiaryPalette: spot.tertiaryPalette,
    // A little more colour in the greys than usual, as on a Pixel.
    neutralPalette: TonalPalette.fromHueAndChroma(spot.neutralPalette.hue, 9),
    neutralVariantPalette: TonalPalette.fromHueAndChroma(spot.neutralVariantPalette.hue, 12),
    errorPalette: spot.errorPalette,
  });
  const role = (colour: DynamicColor) => hexFromArgb(colour.getArgb(scheme));
  const tone = (palette: TonalPalette, light: number, dark: number) => hexFromArgb(palette.tone(isDark ? dark : light));

  const greenHue = Hct.fromInt(Blend.harmonize(GREEN, source)).hue;
  const green = TonalPalette.fromHueAndChroma(greenHue, 42);
  const softGreen = TonalPalette.fromHueAndChroma(greenHue, 20);
  const softRed = TonalPalette.fromHueAndChroma(RED_HUE, 20);
  const { primaryPalette, tertiaryPalette, neutralPalette, neutralVariantPalette } = scheme;
  const material = MaterialDynamicColors;

  return {
    'primary': role(material.primary),
    'on-primary': role(material.onPrimary),
    'primary-container': role(material.primaryContainer),
    'on-primary-container': role(material.onPrimaryContainer),
    'secondary': role(material.secondary),
    'on-secondary': role(material.onSecondary),
    'secondary-container': role(material.secondaryContainer),
    'on-secondary-container': role(material.onSecondaryContainer),
    'tertiary': role(material.tertiary),
    'on-tertiary': role(material.onTertiary),
    'tertiary-container': role(material.tertiaryContainer),
    'on-tertiary-container': role(material.onTertiaryContainer),
    'error': role(material.error),
    'on-error': role(material.onError),
    'error-container': role(material.errorContainer),
    'on-error-container': role(material.onErrorContainer),
    'surface': role(material.surface),
    'surface-container-lowest': role(material.surfaceContainerLowest),
    'surface-container-low': role(material.surfaceContainerLow),
    'surface-container': role(material.surfaceContainer),
    'surface-container-high': role(material.surfaceContainerHigh),
    'surface-container-highest': role(material.surfaceContainerHighest),
    'on-surface': role(material.onSurface),
    'on-surface-variant': role(material.onSurfaceVariant),
    'outline': role(material.outline),
    'outline-variant': role(material.outlineVariant),
    'inverse-surface': role(material.inverseSurface),
    'inverse-on-surface': role(material.inverseOnSurface),
    'inverse-primary': role(material.inversePrimary),
    'good': tone(green, 34, 82),
    'good-container': tone(softGreen, 92, 22),
    'on-good-container': tone(softGreen, 12, 92),
    'bad-container': tone(softRed, 92, 24),
    'on-bad-container': tone(softRed, 16, 92),
    'pane': tone(neutralPalette, 100, 7),
    'pane-2': tone(neutralPalette, 97, 9),
    'card': tone(neutralPalette, 95, 14),
    'raised': tone(neutralPalette, 99, 17),
    'code-key': tone(primaryPalette, 34, 82),
    'code-str': tone(green, 32, 82),
    'code-num': tone(tertiaryPalette, 36, 82),
    'code-fn': tone(tertiaryPalette, 36, 85),
    'code-dim': tone(neutralVariantPalette, 40, 72),
  };
}

export const hueOf = (seed: string) => Math.round(Hct.fromInt(argbFromHex(seed)).hue);

export const seedFromHue = (hue: number) => hexFromArgb(Hct.from(hue, 48, 50).toInt());

const within = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value));

/**
 * The whole palette from a colour for what is behind and one for what can be clicked. A seed only tints the greys;
 * here the backgrounds really have the colour. How light they are belongs to the mode, so a deep blue gives a pale
 * blue in light.
 */
export function coloursOn({ background, accent }: { background: string; accent?: string }, isDark: boolean, isMore: boolean): Colours {
  const [behind, front] = [Hct.fromInt(argbFromHex(background)), Hct.fromInt(argbFromHex(accent ?? background))];
  // One that is made for the other mode only says which colour. A pale one has less of it than a deep one that looks the same.
  const isOfOther = isDark ? behind.tone > 40 : behind.tone < 60;
  const most = isOfOther && !isDark ? 18 : 40;
  // Grey stays grey. Any other colour is so clear that nobody takes it for grey.
  const chroma = behind.chroma < 4 ? behind.chroma : within(isOfOther && isDark ? behind.chroma * 2 : behind.chroma, 14, most);
  const back = TonalPalette.fromHueAndChroma(behind.hue, chroma);
  // Fields, soft buttons and messages are darker than the rest in light, and look grey sooner.
  const soft = isDark || behind.chroma < 4 ? back : TonalPalette.fromHueAndChroma(behind.hue, Math.max(chroma, 20));
  const text = TonalPalette.fromHueAndChroma(behind.hue, Math.min(chroma, 10));
  const click = TonalPalette.fromHueAndChroma(front.hue, accent || behind.chroma < 4 ? front.chroma : Math.max(front.chroma, 40));
  // The window around the panes has the colour itself, when that is as light as the mode allows.
  const middle = isOfOther ? (isDark ? 11 : 92) : isDark ? within(behind.tone, 6, 18) : within(behind.tone, 87, 93);
  const at = (palette: TonalPalette, light: number, dark: number) => hexFromArgb(palette.tone(isDark ? dark : light));
  const near = (light: number, dark: number) => at(light < 0 ? soft : back, Math.min(98, middle + light), Math.max(2, middle + dark));
  const clicked = !accent ? (isDark ? 80 : 40) : isDark ? within(front.tone, 72, 92) : within(front.tone, 25, 40);

  return readable({
    ...coloursFrom({ seed: accent ?? background, isDark, contrast: isMore ? 1 : 0 }),
    'primary': at(click, clicked, clicked),
    'on-primary': at(click, 100, 15),
    'inverse-primary': at(click, 80, 40),
    'primary-container': near(-7, 20),
    'on-primary-container': at(text, 10, 94),
    'secondary-container': near(-9, 14),
    'on-secondary-container': at(click, 25, 88),
    'surface': near(3, -4),
    'surface-container-lowest': near(5, -6),
    'surface-container-low': near(2, -2),
    'surface-container': near(0, 0),
    'surface-container-high': near(-3, 5),
    'surface-container-highest': near(-5, 9),
    'pane': near(5, -5),
    'pane-2': near(3, -3),
    'card': near(1, 3),
    'raised': near(4, 6),
    'on-surface': at(text, 10, 92),
    'on-surface-variant': at(text, 30, 80),
    'outline': at(text, 48, 62),
    'outline-variant': near(-14, 20),
    'inverse-surface': at(text, 20, 90),
    'inverse-on-surface': at(text, 95, 20),
    'code-key': at(click, Math.min(clicked, 34), Math.max(clicked, 82)),
    'code-dim': at(text, 38, 74),
  }, { isDark, isMore }).colours;
}

/** With `on-message`: the user's own messages have the normal colour of text, so that they do not look like something to click. */
export type LookColours = Colours & { 'on-message': string };

/** What a message lies on is chosen for another text. A theme can make it so that only that one can be read there. */
function withMessage(colours: Colours, isMore: boolean): LookColours {
  const [text, behind] = [colours['on-surface'], colours['secondary-container']];
  return { ...colours, 'on-message': contrastOf(text, behind) >= (isMore ? 7 : 4.5) ? text : colours['on-secondary-container'] };
}

/** Of any theme, with each text that can be read. */
export function coloursOf(theme: Theme | null, seed: string, isDark: boolean, isMore = false): { colours: LookColours; moved: number } {
  const plain = plainOf(theme, isDark);
  // A colour that the user chose takes the place of the accent, and what is behind it stays.
  const accent = seed === seedOfTheme(theme) ? plain?.accent : seed;
  const colours: Colours = plain ? coloursOn({ ...plain, accent }, isDark, isMore) : coloursFrom({ seed, isDark, contrast: isMore ? 1 : 0 });
  const own = theme?.colours?.[isDark ? 'dark' : 'light'];
  if (!own) return { colours: withMessage(colours, isMore), moved: 0 };
  const checked = readable({ ...colours, ...own }, { isDark, isMore });
  return { colours: withMessage(checked.colours, isMore), moved: checked.changed.length };
}
