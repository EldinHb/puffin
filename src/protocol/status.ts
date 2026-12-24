import type { AskItem, Turn } from './records.ts';

/** What a chat is doing. Tasks will use the same states. */
export type WorkState = 'new' | 'working' | 'needs-you' | 'done' | 'stopped' | 'failed';

export type StatusIcon = 'new' | 'working' | 'question' | 'approval' | 'done' | 'stopped' | 'failed';

export interface Status {
  state: WorkState;
  text: string;
  icon: StatusIcon;
}

export interface Work {
  /** The last turn, if there is one. */
  turn: Turn | undefined;
  /** The first item that waits for the user, if there is one. */
  ask: AskItem | undefined;
}

/** The only place that decides which text and icon a status has. Every list and view uses this. */
export function statusOf({ turn, ask }: Work): Status {
  if (ask?.kind === 'approval') return { state: 'needs-you', text: 'Asks for approval', icon: 'approval' };
  if (ask?.kind === 'question') return { state: 'needs-you', text: 'Has a question', icon: 'question' };
  if (ask?.kind === 'plan') return { state: 'needs-you', text: 'Has a plan', icon: 'question' };
  switch (turn?.state) {
    case undefined:
      return { state: 'new', text: 'New', icon: 'new' };
    case 'working':
      return { state: 'working', text: 'Working', icon: 'working' };
    case 'done':
      return { state: 'done', text: 'Done', icon: 'done' };
    case 'stopped':
      return { state: 'stopped', text: 'Stopped', icon: 'stopped' };
    case 'failed':
      return { state: 'failed', text: 'Failed', icon: 'failed' };
  }
}
