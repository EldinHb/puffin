import { useEffect, useState } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { openNewChat } from '../chat/actions.ts';
import { choose } from '../chat/drafts.ts';
import { Notice } from '../chat/Notice.tsx';
import { focusInside } from '../lib/focus.ts';
import { whereNow } from './where.ts';

const TELL_AFTER = 700;

/** Only when it takes a while. */
export function Slow({ text }: { text: string }) {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), TELL_AFTER);
    return () => clearTimeout(timer);
  }, []);
  return isLate && <p className="dim pad" role="status">{text}</p>;
}

/** Why a list cannot be shown, and the way on for a folder that is not trusted. */
export function Refused({ problem }: { problem: Problem }) {
  const trust = () => {
    const tab = openNewChat();
    choose(tab.id, { projectId: whereNow().project?.id ?? null });
    focusInside(tab.id);
  };
  return (
    <div className="refused">
      <Notice problem={problem} />
      {problem.code === 'not-trusted' && (
        <button type="button" className="tonal" onClick={trust}>
          Look at the folder
        </button>
      )}
    </div>
  );
}
