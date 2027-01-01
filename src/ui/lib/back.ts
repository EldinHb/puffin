import { closeMenu, menu } from '../shell/state.ts';
import { view } from '../shell/phone.ts';
import { screen } from '../theme/screen.ts';

// On a phone, Back of the browser or the system closes what is on top: a menu or dialog, then the tab, then the page.
// So there is one step in the history for each of those that is open, however it was opened.

const dialogs = () => [...document.querySelectorAll<HTMLDialogElement>('dialog:modal')];

const layers = () => (screen.get().kind === 'phone' ? dialogs().length + (menu.get() ? 1 : 0) + (view.get() === 'tab' ? 1 : 0) : 0);

function closeTop() {
  const dialog = dialogs().at(-1);
  if (menu.get()) return closeMenu({ focusBack: true });
  // As Escape does. One that does not mind is closed.
  if (dialog) return void (dialog.dispatchEvent(new Event('cancel', { cancelable: true })) && dialog.close());
  view.set('list');
}

export function followBack() {
  if (!window.puffin.afar) return;
  /** The steps of ours that the history has. */
  let steps = 0;
  /** A step back that we asked for ourselves is no wish of the user. */
  let ours = false;
  let isDue = false;
  const match = () => {
    isDue = false;
    if (ours) return;
    const want = layers();
    for (; steps < want; steps++) history.pushState({ puffin: steps + 1 }, '');
    if (steps > want) {
      ours = true;
      history.go(want - steps);
      steps = want;
    }
  };
  const soon = () => {
    if (isDue) return;
    isDue = true;
    queueMicrotask(match); // One that closes as another opens is one step, not two.
  };
  addEventListener('popstate', () => {
    if (ours) ours = false;
    else if (steps > 0) {
      steps--;
      closeTop();
    }
    soon();
  });
  menu.subscribe(soon);
  view.subscribe(soon);
  screen.subscribe(soon);
  new MutationObserver(soon).observe(document.getElementById('over')!, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  soon();
}
