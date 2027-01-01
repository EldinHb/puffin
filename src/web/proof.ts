// What this page has besides its cookie, from when it paired. A browser sends the cookie to every port of that computer, so also to something else that the
// user serves there. This stays in the storage of this address, which no other port can read, and goes only to Puffin.

const KEY = 'puffin-proof';

/** Empty when there is none, such as when the browser emptied its storage. Puffin answers then that this device has to pair again. */
export const proof = () => localStorage.getItem(KEY) ?? '';
export const keepProof = (given: string) => localStorage.setItem(KEY, given);
