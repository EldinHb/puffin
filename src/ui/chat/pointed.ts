import { Pointed } from '../../protocol/index.ts';
import { isRecord } from '../lib/check.ts';
import { sharedStore } from '../lib/saved.ts';
import { showSnack } from '../shell/state.ts';

// What the user pointed at in the browser, and did not send yet. It belongs to the draft with the same key.

export const points = sharedStore<Record<string, Pointed>>('points', {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).flatMap(([key, one]) => { const { data } = Pointed.safeParse(one); return data ? [[key, data]] : []; })) : null,
);

export const setPoint = (key: string, pointed: Pointed | null) =>
  points.set((now) => {
    if (!pointed && !(key in now)) return now;
    const others = Object.fromEntries(Object.entries(now).filter(([one]) => one !== key));
    return pointed ? { ...others, [key]: pointed } : others;
  });

/** Puts it back at a draft. A message has room for one, so the one that is there already stays. */
export function addPoint(key: string, pointed: Pointed | null | undefined) {
  if (!pointed) return;
  if (points.get()[key]) showSnack(`A message can point at one thing, so ${nameOfPointed(pointed)} was left out.`);
  else setPoint(key, pointed);
}

/** All of it is written by the page. */
export const nameOfPointed = ({ role, name, text, tag }: Pointed) => {
  const words = name || text;
  return `${role && role !== 'generic' ? role : tag}${words && ` “${words.length > 60 ? `${words.slice(0, 60)}…` : words}”`}`;
};
