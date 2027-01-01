import { createStore } from '../lib/store.ts';

/** The dialog “Add a device” is open here, which says itself when one came. */
export const isAdding = createStore(false);
