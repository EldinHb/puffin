import { useEffect, useState, type ReactNode } from 'react';
import type { Pointed } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { nameOfPointed } from './pointed.ts';

/** What goes with a message that points at something in a page: its name, and all the rest in a fold. */
export function PointedNote({ pointed, children }: { pointed: Pointed; children?: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="pointed">
      <div className="about">
        <button type="button" className="sourcelink" aria-expanded={isOpen} data-tip="What the agent gets with it" onClick={() => setOpen(!isOpen)}>
          <Icon name="ads_click" />
          <span>{nameOfPointed(pointed)}</span>
          <Icon name="chevron_right" />
        </button>
        {children}
      </div>
      {isOpen && <PointedFacts pointed={pointed} />}
    </div>
  );
}

/** As plain text: a page wrote it. */
export function PointedFacts({ pointed }: { pointed: Pointed }) {
  const { address, window, selector, text, html, size, color, background, font, component, source, picture } = pointed;
  const facts: [string, string | null][] = [
    ['Page', `${address}, in a window of ${window.width} × ${window.height}`],
    ['Element', selector],
    ['Text', text],
    ['HTML', html],
    ['Looks', `${size.width} × ${size.height}, ${color} on ${background}, ${font}`],
    ['Component', component],
    ['File', source && `${source.path}:${source.line}`],
  ];
  return (
    <div className="pointed-facts">
      {picture && <Picture of={picture} what="What it looked like. Only you see this picture." />}
      <dl>
        {facts.map(([name, value]) =>
          value ? (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
    </div>
  );
}

/** One of the engine, by its id, or one that it does not have yet. */
export function Picture({ of, what }: { of: string; what: string }) {
  const [loaded, setLoaded] = useState<string | null | undefined>(of.startsWith('data:') ? of : undefined);
  useEffect(() => {
    if (of.startsWith('data:')) return;
    let isOld = false;
    request('loadPicture', { pictureId: of }).then(
      ({ picture }) => !isOld && setLoaded(picture),
      () => !isOld && setLoaded(null),
    );
    return () => {
      isOld = true;
    };
  }, [of]);
  if (loaded === undefined) return null;
  return loaded === null ? <p className="dim">The picture is not there any more.</p> : <img src={loaded} alt={what} data-tip={what} />;
}
