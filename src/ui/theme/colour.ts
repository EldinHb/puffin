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
import { readable, type Colours, type ColourToken, type Theme } from '../../protocol/index.ts';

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

/** Of any theme, with each text that can be read. */
export function coloursOf(theme: Theme | null, seed: string, isDark: boolean, isMore = false): { colours: Colours; moved: number } {
  const colours: Colours = coloursFrom({ seed, isDark, contrast: isMore ? 1 : 0 });
  const own = theme?.colours?.[isDark ? 'dark' : 'light'];
  if (!own) return { colours, moved: 0 };
  const checked = readable({ ...colours, ...own }, { isDark, isMore });
  return { colours: checked.colours, moved: checked.changed.length };
}
