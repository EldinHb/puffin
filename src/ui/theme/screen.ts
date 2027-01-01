import { createStore, useStore } from '../lib/store.ts';

// What kind of screen this is, said on <html> for the styles and here for the code. Nothing asks for a width of its own.
// Puffin's own window is always wide and without touch, also zoomed in, so it never changes.

export interface Screen {
  kind: 'phone' | 'tablet' | 'wide';
  /** Fingers, not a pointer. */
  isTouch: boolean;
  /** The keyboard of the screen is open. */
  isKeyboard: boolean;
}

export const screen = createStore<Screen>({ kind: 'wide', isTouch: false, isKeyboard: false });
export const isPhone = () => screen.get().kind === 'phone';
export const useIsPhone = () => useStore(screen, ({ kind }) => kind === 'phone');

const PHONE = 640;
const WIDE = 1024;
const PHONE_SHORT = 480;
/** This much less of the page in view is a keyboard, not a bar of the browser. */
const KEYBOARD = 120;

const isTextField = () => document.activeElement?.matches('textarea, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button])') ?? false;

export function followScreen() {
  // Also the window of another Mac, which is a page from afar in the app.
  if (!window.puffin.afar || window.puffin.afar.isInApp) return;
  const coarse = matchMedia('(pointer: coarse)');
  const root = document.documentElement;
  /** The highest that the page was at this width: some browsers make the page itself lower for a keyboard. */
  let highest = { width: innerWidth, height: innerHeight };
  const read = () => {
    const width = innerWidth;
    const short = Math.min(window.screen.width, window.screen.height);
    const kind: Screen['kind'] = width <= PHONE || (coarse.matches && short <= PHONE_SHORT) ? 'phone' : width < WIDE ? 'tablet' : 'wide';
    const isTouch = coarse.matches || kind === 'phone';
    const view = window.visualViewport;
    const seen = view?.height ?? innerHeight;
    if (width !== highest.width || innerHeight > highest.height) highest = { width, height: innerHeight };
    const isKeyboard = coarse.matches && isTextField() && (innerHeight - seen > KEYBOARD || highest.height - innerHeight > KEYBOARD);
    root.dataset.screen = kind;
    root.toggleAttribute('data-touch', isTouch);
    root.toggleAttribute('data-turned', kind === 'phone' && width > PHONE);
    root.toggleAttribute('data-keyboard', isKeyboard);
    root.style.setProperty('--keyboard', `${isKeyboard ? Math.max(0, innerHeight - seen - (view?.offsetTop ?? 0)) : 0}px`);
    const now = screen.get();
    if (now.kind !== kind || now.isTouch !== isTouch || now.isKeyboard !== isKeyboard) screen.set({ kind, isTouch, isKeyboard });
  };
  read();
  addEventListener('resize', read);
  coarse.addEventListener('change', read);
  window.visualViewport?.addEventListener('resize', read);
  window.visualViewport?.addEventListener('scroll', read);
  document.addEventListener('focusin', read);
  document.addEventListener('focusout', () => setTimeout(read)); // Once the focus is where it went.
}
