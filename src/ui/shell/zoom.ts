import { savedStore } from '../lib/saved.ts';

// How large everything is drawn, as in a browser.

const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export const zoom = savedStore('zoom', 1, (saved) => (STEPS.includes(saved as number) ? (saved as number) : null));

export const canZoom = (by: 1 | -1) => STEPS[STEPS.indexOf(zoom.get()) + by] !== undefined;
export const zoomBy = (by: 1 | -1) => zoom.set((now) => STEPS[STEPS.indexOf(now) + by] ?? now);

function apply() {
  window.puffin.zoom(zoom.get());
  // The system's three buttons do not grow along, so the title bar has to know.
  document.documentElement.style.setProperty('--zoom', String(zoom.get()));
}

export function followZoom() {
  if (!window.puffin.here.zoom) return; // The browser does that itself.
  apply();
  zoom.subscribe(apply);
}
