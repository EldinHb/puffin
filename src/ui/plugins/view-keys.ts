import type { Key } from '../../protocol/index.ts';
import { codeOf, IS_MAC, prefix } from '../commands/prefix.ts';

// While a page or a panel has the keyboard and the mouse, the window sees nothing of them. The app then keeps the
// keys of Puffin from the page and tells which came, and when the user clicked there.

const key = (name: string, held: Partial<Key> = {}): Key => ({ shift: false, control: false, option: false, command: false, ...held, key: name });

/** The ways out: the pane keys, the palette, and the next or the previous part of the window. */
const taken = (): Key[] => [{ ...prefix.get(), code: codeOf(prefix.get()) }, key('k', IS_MAC ? { command: true } : { control: true }), key('F6'), key('F6', { shift: true })];

/** Once for each kind of view, at the start. The app forgets them when the window is loaded again. */
export function takeKeys(tell: (taken: Key[]) => void) {
  const take = () => tell(taken());
  take();
  prefix.subscribe(take);
}

/** As if it happened on the place of the view in the window, so that everything else there just works. */
export function passOn(place: HTMLElement | null | undefined, event: { type: 'focused' } | ({ type: 'key'; code: string } & Key)) {
  if (!place) return;
  // A frame in the page keeps the keyboard when the user clicked in it.
  if (event.type !== 'focused' || !place.contains(document.activeElement)) place.focus({ preventScroll: true });
  if (event.type === 'focused') {
    place.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  } else {
    const { key, code, shift: shiftKey, control: ctrlKey, option: altKey, command: metaKey } = event;
    place.dispatchEvent(new KeyboardEvent('keydown', { key, code, shiftKey, ctrlKey, altKey, metaKey, bubbles: true, cancelable: true }));
  }
}
