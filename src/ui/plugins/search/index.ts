import type { WindowPlugin } from '../../../plugin-api/index.ts';
import { showSide } from '../../shell/state.ts';
import { whereNow } from '../where.ts';
import { asked } from './results.ts';
import { SearchList, wantsFocus } from './SearchList.tsx';

function open(text?: string) {
  if (text !== undefined) asked.set((now) => ({ ...now, text }));
  showSide('search.search');
  wantsFocus.set(1);
}

export const searchWindow: WindowPlugin = {
  id: 'search',
  sidebars: { search: SearchList },
  tabs: {},
  commands: () => ({ search: { run: () => open(), cannot: whereNow().places.length ? null : 'Open a folder first.' } }),
  find: (text) => Promise.resolve(whereNow().places.length ? [{ id: 'search', title: `Search for “${text}” in files`, icon: 'search', kind: 'Search', run: () => open(text) }] : []),
};
