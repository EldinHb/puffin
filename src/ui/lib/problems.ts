import { useEffect, useState } from 'react';
import type { Problem } from '../../protocol/index.ts';
import { onBack } from '../client.ts';
import { moment } from './text.ts';

/** That there was no connection is not true any more once it is back. What happened meanwhile shows by itself. */
export const isOver = (problem: Problem | null | undefined) => problem?.code === 'offline';

/** All that a problem says, in one line. */
export const inWords = ({ message, fix, until }: Problem) => [message, until !== undefined && `It is over ${moment(until)}.`, fix].filter(Boolean).join(' ');

/** For a place with buttons that say what to do. */
export const withoutFix = (problem: Problem): Problem => ({ ...problem, fix: null });

/** What went wrong last in this part of the window. */
export function useProblem() {
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => onBack(() => setProblem((now) => (isOver(now) ? null : now))), []);
  return [problem, setProblem] as const;
}
