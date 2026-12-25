import type { ReactNode } from 'react';
import { Icon } from '../../components/Icon.tsx';
import { isTextList } from '../../lib/check.ts';
import { savedStore } from '../../lib/saved.ts';
import { useStore } from '../../lib/store.ts';

/** Which lists are open. Nothing is asked for one that is not. */
const opened = savedStore<string[]>('git-open', [], (saved) => (isTextList(saved) ? saved : null));

/** A list below the changes, closed at first. */
export function Fold({ id, name, children }: { id: string; name: string; children: ReactNode }) {
  const isOpen = useStore(opened, (all) => all.includes(id));
  return (
    <section aria-label={name}>
      <h3>
        <button type="button" aria-expanded={isOpen} onClick={() => opened.set((all) => (isOpen ? all.filter((one) => one !== id) : [...all, id]))}>
          <Icon name="chevron_right" />
          <span>{name}</span>
        </button>
      </h3>
      {isOpen && children}
    </section>
  );
}
