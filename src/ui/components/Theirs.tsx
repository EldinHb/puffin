import { useState } from 'react';
import { MOST_QUOTED, withoutUnseen } from '../lib/theirs.ts';

/** Words of someone else, between quotation marks. */
export const Theirs = ({ text }: { text: string }) => <bdi className="theirs">“{withoutUnseen(text).trim()}”</bdi>;

/** The same for a text that can be long. */
export function LongTheirs({ text }: { text: string }) {
  const [isAll, setAll] = useState(false);
  const words = withoutUnseen(text).trim();
  if (isAll || words.length <= MOST_QUOTED) return <p className="asis"><Theirs text={words} /></p>;
  return (
    <>
      <p className="asis">
        <Theirs text={`${words.slice(0, MOST_QUOTED)}…`} />
      </p>
      <button type="button" className="link" onClick={() => setAll(true)}>
        Show all
      </button>
    </>
  );
}
