import { COLOUR_TOKENS, type PanelLook } from '../../protocol/index.ts';
import { ICONS } from '../icons/icons.ts';
import { fontFiles } from './fonts.ts';
import { coloursNow, lookNow, themeNow } from './theme.ts';
import { tokensOf } from './tokens.ts';

/** By name, so that nothing else that is ever put on the page gets to a plugin. */
const TOKENS = [...COLOUR_TOKENS, ...Object.keys(tokensOf(null))];

/** What is on the page now, for the panels of plugins. */
function lookOfPage(): PanelLook {
  const { style } = document.documentElement;
  const theme = themeNow.get();
  const isDark = style.colorScheme === 'dark';
  const icons = Object.entries(ICONS[theme?.icons ?? 'rounded']).map(([name, [plain, filled]]) => {
    const own = theme?.paths?.[name];
    return [name, own ? [own, own] : [plain, filled]];
  });
  return {
    isDark,
    tokens: Object.fromEntries(TOKENS.map((name) => [name, style.getPropertyValue(`--${name}`)])),
    icons: Object.fromEntries(icons) as PanelLook['icons'],
    fonts: fontFiles,
    other: Object.fromEntries(Object.entries(coloursNow(!isDark).colours).filter(([name]) => TOKENS.includes(name))),
  };
}

/** Panels look as the window does, now and after every change. */
export function followLookForPanels() {
  let last = '';
  const tell = () => {
    const look = lookOfPage();
    const now = JSON.stringify(look);
    if (now === last) return;
    last = now;
    void window.puffin.panel('look', look);
  };
  tell();
  lookNow.subscribe(tell);
}
