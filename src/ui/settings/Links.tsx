import { useEngine } from '../client.ts';
import { useStore } from '../lib/store.ts';
import { pluginsOn } from '../plugins/registry.ts';
import { linksOpenIn, type LinkPlace } from '../shell/links.ts';

const PLACES: { id: LinkPlace; name: string }[] = [
  { id: 'puffin', name: 'In Puffin' },
  { id: 'own', name: 'In your own browser' },
];

/** Where a click on a link opens it. */
export function Links() {
  const now = useStore(linksOpenIn);
  const isOn = useEngine((state) => pluginsOn(state).some(({ id }) => id === 'browser'));
  return (
    <>
      <h2>Browser</h2>
      <section aria-label="Links">
        <h3>Links</h3>
        <p className="dim">Where a click on a web link opens it, in a chat, on a card or in a terminal. With Command and a click it is always your own browser.</p>
        <div className="seg" role="group" aria-label="Open links">
          {PLACES.map(({ id, name }) => (
            <button key={id} type="button" aria-pressed={id === now} onClick={() => linksOpenIn.set(id)}>
              {name}
            </button>
          ))}
        </div>
        {!isOn && <p className="dim">The browser of Puffin is off, so for now all links open in your own.</p>}
      </section>
      <p className="dim">What pages keep, such as sign-ins, is in Projects, for each project.</p>
    </>
  );
}
