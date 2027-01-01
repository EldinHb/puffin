import { useEffect, useState } from 'react';
import { useEngine } from '../client.ts';
import { INBOX_KEYS, PALETTE_KEY, paneKeysOf, WINDOW_KEYS } from '../commands/keys.ts';
import { comboOf, DEFAULT_PREFIX, nameOf, prefix, recorder, whyNot } from '../commands/prefix.ts';
import { useStore } from '../lib/store.ts';

export function Keyboard() {
  const plugins = useEngine((state) => state.plugins);
  return (
    <>
      <h2>Keyboard</h2>
      <PaneKey />
      <table className="keys">
        <tbody>
          <tr>
            <th colSpan={2}>
              Pane keys. <span>{nameOf(useStore(prefix))}, then:</span>
            </th>
          </tr>
          {paneKeysOf({ plugins }).map(({ does, keys }) => (
            <Row key={does} does={does} keys={keys} />
          ))}
          <tr>
            <th colSpan={2}>In the Inbox, when you are not typing</th>
          </tr>
          {INBOX_KEYS.map(({ does, keys }) => (
            <Row key={does} does={does} keys={keys} />
          ))}
          <tr>
            <th colSpan={2}>Everywhere</th>
          </tr>
          <Row does="Find anything" keys={PALETTE_KEY} />
          {WINDOW_KEYS.filter(({ does }) => window.puffin.here.zoom || !does.startsWith('Zoom in')).map(({ does, keys }) => (
            <Row key={does} does={does} keys={keys} />
          ))}
        </tbody>
      </table>
    </>
  );
}

/** Which keys turn on the pane keys, and a way to choose others. */
function PaneKey() {
  const now = nameOf(useStore(prefix));
  const [isAsking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!isAsking) return;
    const take = (event: KeyboardEvent) => {
      if (['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return; // More is coming.
      if (event.key === 'Escape') return setAsking(false);
      const combo = comboOf(event);
      const why = whyNot(combo);
      setProblem(why);
      if (why) return;
      prefix.set(combo);
      setAsking(false);
    };
    recorder.set({ take });
    return () => recorder.set(null);
  }, [isAsking]);

  const original = nameOf(DEFAULT_PREFIX);
  return (
    <div className="panekey">
      <span>Start the pane keys</span>
      <kbd>{isAsking ? 'Press the new keys' : now}</kbd>
      <button
        type="button"
        className="tonal"
        aria-label={isAsking ? 'Stop choosing keys' : `Change ${now}`}
        onClick={() => {
          setProblem(null);
          setAsking(!isAsking);
        }}
        onBlur={() => setAsking(false)}
      >
        {isAsking ? 'Cancel' : 'Change'}
      </button>
      {now !== original && !isAsking && (
        <button type="button" className="text" onClick={() => prefix.set(DEFAULT_PREFIX)}>
          Use {original} again
        </button>
      )}
      {isAsking && problem && (
        <p className="dim" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function Row({ does, keys }: { does: string; keys: string }) {
  return (
    <tr>
      <td>{does}</td>
      <td>
        <kbd>{keys}</kbd>
      </td>
    </tr>
  );
}
