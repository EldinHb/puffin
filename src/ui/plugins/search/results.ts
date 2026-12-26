import { createStore } from '../../lib/store.ts';
import { linkTo } from '../link.ts';
import type { Found, search as contract } from '../../../plugins/search/contract.ts';
import type { Place } from '../../../protocol/index.ts';
import { aboutFile } from '../files/files.ts';

const link = linkTo<typeof contract>('search');

export interface Asked {
  text: string;
  isPattern: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  /** Paths, with commas between them. */
  only: string;
}

export interface FileFound {
  key: string;
  place: Place;
  path: string;
  lines: Found[];
}

export interface Results {
  files: FileFound[];
  count: number;
  state: 'none' | 'busy' | 'done' | 'cut' | { wrong: string };
}

const NONE: Results = { files: [], count: 0, state: 'none' };
export const LEAST = 2;

// Not in the component, so that the question and what was found are still there after a look at another list.
export const asked = createStore<Asked>({ text: '', isPattern: false, matchCase: false, wholeWord: false, only: '' });
export const results = createStore<Results>(NONE);
export const shutFiles = createStore<ReadonlySet<string>>(new Set());

const ASK_AFTER = 150;
let timer: ReturnType<typeof setTimeout> | undefined;
let stop: (() => void) | null = null;
let last = '';

/** Searches when this differs from the last time, a moment after the last key. */
export function ask(places: Place[], now: Asked, { isNow = false } = {}) {
  const key = JSON.stringify([places, now]);
  if (key === last && !isNow) return;
  last = key;
  clearTimeout(timer);
  stop?.();
  stop = null;
  if (now.text.trim().length < LEAST || !places.length) return results.set(NONE);
  timer = setTimeout(() => begin(places, now), isNow ? 0 : ASK_AFTER);
}

function begin(places: Place[], { only, ...now }: Asked) {
  let isFirst = true; // What was found before stays until there is something else to show.
  const files = new Map<string, FileFound>();
  const show = (state: Results['state']) => results.set({ files: [...files.values()], count: [...files.values()].reduce((sum, { lines }) => sum + lines.length, 0), state });
  results.set((before) => ({ ...before, state: 'busy' }));
  stop = link.watch('results', { places, ...now, only: only.split(',').map((one) => one.trim()).filter(Boolean) }, {
    value: (value) => {
      if (isFirst) shutFiles.set(new Set());
      isFirst = false;
      if (value.type === 'wrong') {
        files.clear();
        return show({ wrong: value.message });
      }
      if (value.type === 'done') return show(value.isCut ? 'cut' : 'done');
      for (const one of value.found) {
        const key = aboutFile(one.place, one.path);
        const file = files.get(key);
        // Another object, so that only what changed is drawn again.
        files.set(key, file ? { ...file, lines: [...file.lines, one] } : { key, place: one.place, path: one.path, lines: [one] });
      }
      show('busy');
    },
    state: (state) => {
      if (state.is === 'refused') show({ wrong: [state.problem.message, state.problem.fix].filter(Boolean).join(' ') });
      if (state.is === 'offline') files.clear(); // It searches again by itself.
    },
  });
}
