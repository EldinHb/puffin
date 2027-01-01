import { savedStore } from '../lib/saved.ts';
import { opened, showOneAtATime, workspace } from '../panes/workspace.ts';
import { screen } from '../theme/screen.ts';
import { listAsked, side, type MenuItem } from './state.ts';

// A phone shows one thing at a time: a list, or a tab.

export const view = savedStore<'list' | 'tab'>('phone-view', 'list', (saved) => (saved === 'list' || saved === 'tab' ? saved : null));

/** What the view of a tab adds to “More for this tab”, by the id of the tab. */
export const tabExtras = new Map<string, () => MenuItem[]>();

export function followPhone() {
  const one = () => showOneAtATime(screen.get().kind === 'phone' ? () => view.get() === 'tab' : null);
  screen.subscribe(one);
  one();
  // What is in view is read from the panes, so whoever follows them hears of it: a page that is left stops its pictures.
  const seen = () => workspace.set((now) => ({ ...now }));
  screen.subscribe(seen);
  view.subscribe(seen);
  // On a tablet the list lies over the work, so it begins closed, also after turning or resizing into one.
  let was: string | null = null;
  const begin = () => {
    const { kind } = screen.get();
    if (kind === 'tablet' && was !== 'tablet') side.set((now) => (now.isOpen ? { ...now, isOpen: false } : now));
    was = kind;
  };
  screen.subscribe(begin);
  begin();
  opened.subscribe(() => {
    const { kind } = screen.get();
    if (kind === 'phone') view.set('tab');
    // On a tablet the list lies over the work, and has done its part.
    else if (kind === 'tablet') side.set((now) => (now.isOpen ? { ...now, isOpen: false } : now));
  });
  // Going back puts the focus on the row that was come from, or else on the title of the list.
  view.subscribe(() => {
    if (screen.get().kind !== 'phone' || view.get() !== 'list') return;
    requestAnimationFrame(() => {
      if (document.activeElement?.closest('#side, dialog, .menu')) return;
      const title = document.querySelector<HTMLElement>('#side .sidehead h2');
      if (title) title.tabIndex = -1;
      (document.querySelector<HTMLElement>('#side .item.cur') ?? title)?.focus({ preventScroll: true });
    });
  });
  listAsked.subscribe(() => {
    if (screen.get().kind === 'phone') view.set('list');
  });
  addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && screen.get().kind === 'tablet' && side.get().isOpen) side.set((now) => ({ ...now, isOpen: false }));
  });
  addEventListener('pointerdown', ({ target }) => {
    if (screen.get().kind === 'tablet' && side.get().isOpen && (target as Element).closest('#work')) side.set((now) => ({ ...now, isOpen: false }));
  });
}
