import { useEffect, useState } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { onBack } from '../client.ts';

/** That there was no connection is not true any more once it is back. What happened meanwhile shows by itself. */
export const isOver = (problem: Problem | null | undefined) => problem?.code === 'offline';

/** What went wrong last in this part of the window. */
export function useProblem() {
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => onBack(() => setProblem((now) => (isOver(now) ? null : now))), []);
  return [problem, setProblem] as const;
}
