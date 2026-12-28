import { useEffect, useState } from 'react';
import { toProblem, type Result } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useProblem } from '../lib/problems.ts';
import { moment } from '../lib/text.ts';

/** The words with which a specialist began. They are asked for when the user wants to read them. */
export function Instructions({ chatId }: { chatId: string }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <div className="instructions">
      <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <Icon name="chevron_right" />
        <span>{isOpen ? 'Hide its instructions' : 'See its instructions'}</span>
      </button>
      {isOpen && <Words chatId={chatId} />}
    </div>
  );
}

function Words({ chatId }: { chatId: string }) {
  const isOnline = useEngine((state) => state.connection === 'online');
  const [all, setAll] = useState<Result<'loadInstructions'>['all'] | null>(null);
  const [problem, setProblem] = useProblem();
  useEffect(() => {
    if (!isOnline) return;
    let isGone = false;
    request('loadInstructions', { chatId }).then(
      (result) => !isGone && setAll(result.all),
      (error: unknown) => !isGone && setProblem(toProblem(error)),
    );
    return () => void (isGone = true);
  }, [chatId, isOnline, setProblem]);
  if (problem) return <Notice problem={problem} />;
  if (!all) return null;
  if (!all.length) return <p className="dim">It has no instructions of its own.</p>;
  return (
    <div className="fold-body">
      {all.map(({ at, text }, index) => (
        <div key={at}>
          {all.length > 1 && <small className="dim">{index === 0 ? 'It began with this' : `From ${moment(at)}`}</small>}
          <p className="words">{text || 'It has no instructions of its own.'}</p>
        </div>
      ))}
    </div>
  );
}
