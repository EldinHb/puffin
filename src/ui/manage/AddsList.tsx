import { useState } from 'react';
import type { AddedLine } from '../../protocol/index.ts';
import { Exact } from '../chat/Exact.tsx';
import { Icon } from '../components/Icon.tsx';

/** What a plugin adds. The words for agents are behind one click, as plain text. */
export function AddsList({ adds }: { adds: AddedLine[] }) {
  return (
    <ul className="can">
      {adds.map((one, index) => (
        <Row key={index} added={one} />
      ))}
    </ul>
  );
}

function Row({ added: { text, words } }: { added: AddedLine }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <li>
      <Icon name="check" />
      <div>
        <span>{text}</span>
        {words && (
          <button type="button" className="fold" aria-expanded={isOpen} aria-label={`What agents read: ${text}`} onClick={() => setOpen(!isOpen)}>
            <Icon name="chevron_right" />
            What agents read
          </button>
        )}
        {words && isOpen && (
          <pre>
            <Exact text={words} />
          </pre>
        )}
      </div>
    </li>
  );
}
