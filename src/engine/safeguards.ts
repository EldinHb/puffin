import { SAFEGUARDS, SafeguardId, type Safeguard } from '../protocol/index.ts';
import type { Store } from './store.ts';

// Which of Puffin's safeguards the user turned off. Only a request of the window writes this: no agent, plugin,
// tool or file of a repository has a way to it. What is kept is what is off, so that anything that cannot be
// read for certain, or that Puffin does not know, is on.

const OFF = 'safeguardsOff';

function offIn(store: Store): Set<SafeguardId> {
  try {
    const kept: unknown = JSON.parse(store.setting(OFF) ?? '[]');
    return new Set(Array.isArray(kept) ? kept.flatMap((one) => SafeguardId.safeParse(one).data ?? []) : []);
  } catch {
    return new Set(); // Damaged: then all are on.
  }
}

/** Read each time, so that a change counts from the next thing that an agent does. */
export const isSafeguardOn = (store: Store, id: SafeguardId): boolean => !offIn(store).has(id);

export function safeguards(store: Store): Safeguard[] {
  const off = offIn(store);
  return SAFEGUARDS.map((one) => ({ ...one, isOn: !off.has(one.id) }));
}

export function setSafeguard(store: Store, id: SafeguardId, isOn: boolean) {
  const off = offIn(store);
  if (isOn) off.delete(id);
  else off.add(id);
  keep(store, [...off]);
}

export const resetSafeguards = (store: Store) => keep(store, []);

function keep(store: Store, off: SafeguardId[]) {
  store.write(() => {
    store.setSetting(OFF, JSON.stringify(off));
    store.announce({ type: 'safeguards', safeguards: safeguards(store) });
  });
}
