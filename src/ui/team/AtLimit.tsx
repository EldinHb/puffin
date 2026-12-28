import { useRef, useState } from 'react';
import { toProblem } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { useProblem } from '../lib/problems.ts';
import type { TaskRow } from './members.ts';

/** Below a task whose agent is at its limit. Puffin never changes the agent by itself: that uses another subscription of the user. */
export function AtLimit({ chatId, taskId, limit: { instead, isAlone } }: { chatId: string; taskId: string; limit: NonNullable<TaskRow['limit']> }) {
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();
  const row = useRef<HTMLDivElement>(null);
  const give = async ({ agentId, modelId, effortId }: NonNullable<typeof instead>) => {
    if (isBusy) return;
    setBusy(true);
    setProblem(null);
    // This line goes when it works, and then the keyboard stays at the task.
    const task = row.current?.parentElement?.querySelector<HTMLElement>('button');
    try {
      await request('letOtherDo', { chatId, taskId, agentId, modelId, effortId });
      task?.focus();
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(false);
  };
  if (isAlone && !instead) return null;
  return (
    <>
      <div className="row atlimit" ref={row}>
        {!isAlone && <small>The others go on.</small>}
        <span className="grow" />
        {instead && (
          <button type="button" className="tonal" aria-disabled={isBusy} onClick={() => void give(instead)}>
            Let {instead.agentName} do it
          </button>
        )}
      </div>
      {problem && <Notice problem={problem} />}
    </>
  );
}
