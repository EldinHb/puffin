import { useEffect, useState } from 'react';
import { toProblem, type Place, type Problem } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { Waits } from '../components/Waits.tsx';
import { theMac } from '../lib/here.ts';
import { link } from '../plugins/browser/pages.ts';
import { placeName } from '../plugins/where.ts';
import { say } from '../shell/state.ts';

/** The servers on localhost of the Mac that a device opened, so that the user can close them. Not there when there are none. */
export function OpenPages({ onNoneLeft }: { onNoneLeft: () => void }) {
  const ports = useEngine(({ remote }) => remote.localPorts);
  const [problem, setProblem] = useState<Problem | null>(null);
  if (!ports.length) return null;
  const close = async (port: number) => {
    const at = ports.indexOf(port);
    const next = ports[at + 1] ?? ports[at - 1];
    setProblem(null);
    try {
      await request('closeLocal', { port });
      say(`localhost:${port} is closed`);
      // The button went away with its row.
      requestAnimationFrame(() => (next === undefined ? onNoneLeft() : document.querySelector<HTMLElement>(`[data-close-port="${next}"]`)?.focus()));
    } catch (error) {
      setProblem(toProblem(error));
    }
  };
  const title = `Pages of ${theMac()} that are open to your devices`;
  return (
    <>
      <h3>{title}</h3>
      <p className="dim">Only devices that you added can open them.</p>
      <Waits>
        <ul className="devices" aria-label={title}>
          {ports.map((port) => (
            <OpenPage key={port} port={port} onClose={() => void close(port)} />
          ))}
        </ul>
      </Waits>
      {problem && <Notice problem={problem} />}
    </>
  );
}

function OpenPage({ port, onClose }: { port: number; onClose: () => void }) {
  const program = useProgram(port);
  return (
    <li className="device" aria-labelledby={`port-${port}`}>
      <Icon name="web" />
      <div>
        <b id={`port-${port}`}>localhost:{port}</b>
        {program && <small>{program}</small>}
      </div>
      <div className="row">
        <button type="button" className="text" data-close-port={port} aria-describedby={`port-${port}`} onClick={onClose}>
          Close
        </button>
      </div>
    </li>
  );
}

/** Which program listens there, by the folder that it works in where that says more. Null when nobody knows. */
function useProgram(port: number): string | null {
  const [found, setFound] = useState<{ program: string; place: Place | null } | null>(null);
  useEffect(() => {
    let isOld = false;
    link.call('whose', { port }).then(
      ({ listens }) => !isOld && setFound(listens),
      () => {}, // It is only said when it is known.
    );
    return () => {
      isOld = true;
    };
  }, [port]);
  const place = found?.place;
  const name = useEngine((state) => (place ? placeName(place, state) : null));
  return found ? (name ? `${found.program} in ${name}` : found.program) : null;
}
