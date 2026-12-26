import { partsCss, type PartName, type Theme } from '../../protocol/index.ts';

/**
 * Where each part of a theme is in this window. The names are a promise to who makes a theme; what is behind
 * them can change with our screens.
 */
const PLACES: Record<PartName, string> = {
  'title-bar': '#top',
  'rail': '#rail',
  'sidebar': '#side',
  'pane': '.pane',
  'tab-row': '.strip',
  'composer': '.composer',
  'card': '.card, .tcard',
  'code': '.code',
  'quote': '.md blockquote',
  'table': '.md .table',
  'menu': '.menu',
  'palette': '.palette',
  'field': '.input',
  'strip': '.keystrip',
  'rail-button': '#rail button',
  'sidebar-heading': '#side h3',
  'sidebar-row': '#side .item',
  'tab': '.tab',
  'start-title': '.chat.new h1',
  'heading': '.page h2, .page h3, .md :is(h1, h2, h3, h4, h5, h6)',
  'your-message': '.bubble',
  'step': '.step',
  'button': '.filled',
  'button-soft': '.tonal',
  'button-quiet': '.text',
  'chip': '.chip',
  'segment': '.seg button',
  'badge': '.badge',
  'menu-row': '.menu button',
  'palette-row': '.pal-row',
  'list-row': '.rowbtn',
  'agent-mark': '.mark',
  'link': '.md a',
  'tooltip': '.tip',
};

/** Only of Puffin, with all that is in it: approvals and trust, what is reviewed before it is sent or thrown away, the yes to Full access, the card of Accept, and the window with rights. */
const OWN = '.approval, .result, .proposal, .sending, .gitask, .fullask';

const rulesOf = (theme: Theme) =>
  partsCss(theme)
    .replaceAll(/\[data-part="([a-z-]+)"\]/g, (_, name: PartName) => `:is(${PLACES[name]})`)
    .replaceAll('[data-own]', `:is(${OWN})`);

/** The rules for the window. A sample of another theme is left out of them. */
export function partRules(theme: Theme): string {
  const rules = rulesOf(theme);
  return rules && `@scope (:root) to (.themesample) {\n${rules}\n}`;
}

/** The same for a sample, in which the large parts of the window have a class such as `s-rail`, because the window itself is there once. */
export const sampleRules = (theme: Theme) => `@scope (.themesample) {\n${rulesOf(theme).replaceAll(/[#.](top|rail|side|pane|strip|tab|composer)\b/g, '.s-$1')}\n}`;
