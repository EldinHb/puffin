import { MOST_LINKS, Source } from '../../protocol/index.ts';
import { isRecord } from '../lib/check.ts';
import { loadSaved, sharedStore } from '../lib/saved.ts';
import { listed } from '../lib/text.ts';
import { showSnack } from '../shell/state.ts';

// The issues and pull requests that a draft is about. The engine reads them when the message goes.

/** An earlier version kept one, with what a new chat starts with. */
const fromBefore = (): Record<string, Source[]> => {
  const saved = loadSaved('choices');
  return isRecord(saved) ? Object.fromEntries(Object.entries(saved).flatMap(([key, one]) => { const { data } = Source.safeParse(isRecord(one) && one.source); return data ? [[key, [data]]] : []; })) : {};
};

const isFirst = loadSaved('links') === undefined;

/** By draft key, as the text of a draft. */
export const links = sharedStore<Record<string, Source[]>>('links', isFirst ? fromBefore() : {}, (saved) =>
  isRecord(saved) ? Object.fromEntries(Object.entries(saved).flatMap(([key, one]) => { const { data } = Source.array().max(MOST_LINKS).safeParse(one); return data?.length ? [[key, data]] : []; })) : null,
);
if (isFirst) links.set((now) => ({ ...now })); // Saved, because what a new chat starts with is saved without them from now on.

export const linksOf = (key: string): Source[] => links.get()[key] ?? [];

export const setLinks = (key: string, own: Source[]) =>
  links.set((now) => {
    if (!own.length && !(key in now)) return now;
    const others = Object.fromEntries(Object.entries(now).filter(([one]) => one !== key));
    return own.length ? { ...others, [key]: own } : others;
  });

/** Each once. */
export const together = (all: Source[]) => [...new Map(all.map((one) => [one.url, one])).values()];

export const nameOf = ({ kind, number }: Pick<Source, 'kind' | 'number'>) => `${kind === 'issue' ? 'Issue' : 'Pull request'} ${number}`;
/** "issue 12 and pull request 41" */
export const namesOf = (all: Source[]) => listed(all.map((one) => nameOf(one).toLowerCase()));

/** Puts links back at a draft, before what was added since. */
export function returnLinks(key: string, back: Source[] = []) {
  const all = together([...back, ...linksOf(key)]);
  if (back.length) setLinks(key, all.slice(0, MOST_LINKS));
  if (back.length && all.length > MOST_LINKS) showSnack(`A message can have ${MOST_LINKS} links, so ${namesOf(all.slice(MOST_LINKS))} ${all.length === MOST_LINKS + 1 ? 'was' : 'were'} left out.`);
}
