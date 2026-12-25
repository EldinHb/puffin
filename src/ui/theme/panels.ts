import type { PanelLook } from '../../protocol/index.ts';
import { ICONS } from '../icons/icons.ts';
import { fontFiles } from './fonts.ts';
import { lookNow, themeNow } from './theme.ts';

/** What is on the page now, for the panels of plugins. */
function lookOfPage(): PanelLook {
  const { style } = document.documentElement;
  const theme = themeNow.get();
  const icons = Object.entries(ICONS[theme?.icons ?? 'rounded']).map(([name, [plain, filled]]) => {
    const own = theme?.paths?.[name];
    return [name, own ? [own, own] : [plain, filled]];
  });
  return {
    isDark: style.colorScheme === 'dark',
    tokens: Object.fromEntries([...style].filter((name) => name.startsWith('--')).map((name) => [name.slice(2), style.getPropertyValue(name)])),
    icons: Object.fromEntries(icons) as PanelLook['icons'],
    fonts: fontFiles,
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
