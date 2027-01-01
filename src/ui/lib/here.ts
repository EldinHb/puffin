// The words for the computer that the engine is on. In its own window that is "this Mac"; a page from another device
// calls it by its name, because there "this" would be the phone in the hand.

/** Null in its own window, and where there is no window at all, such as in a test of words. */
export const macName = (): string | null => (typeof window === 'undefined' ? null : window.puffin.here.mac);
export const theMac = () => macName() ?? 'this Mac';
export const theComputer = () => macName() ?? 'this computer';
