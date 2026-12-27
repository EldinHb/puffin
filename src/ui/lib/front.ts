import { createStore } from './store.ts';

/** Whether the window is the one that the user looks at. The app says so. */
export const isFront = createStore(false);

/** Another number each time that the computer wakes up. Timers did not count while it slept. */
export const wakes = createStore(0);
