import { createStore } from './store.ts';

/** Whether the window is the one that the user looks at. The app says so. */
export const isFront = createStore(false);
