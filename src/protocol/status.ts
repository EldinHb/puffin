import type { NeedsYouItem } from './state.ts';
import type { ResultItem, Turn } from './records.ts';

/** What a chat is doing. Tasks will use the same states. */
export type WorkState = 'new' | 'working' | 'needs-you' | 'done' | 'stopped' | 'failed' | 'accepted' | 'thrown-away';

export type StatusIcon = 'new' | 'working' | 'question' | 'approval' | 'limit' | 'result' | 'done' | 'stopped' | 'failed' | 'accepted' | 'thrown-away';

export interface Status {
  state: WorkState;
  text: string;
  icon: StatusIcon;
}

export interface Work {
  /** The last turn, if there is one. */
  turn: Turn | undefined;
  /** The first item that waits for the user, if there is one. */
  need: NeedsYouItem | undefined;
  /** The last result, if there is one. */
  result: ResultItem | undefined;
}

/** The only place that decides which text and icon a status has. Every list and view uses this. */
export function statusOf({ turn, need, result }: Work): Status {
  if (need?.kind === 'approval') return { state: 'needs-you', text: 'Asks for approval', icon: 'approval' };
  if (need?.kind === 'question') return { state: 'needs-you', text: 'Has a question', icon: 'question' };
  if (need?.kind === 'plan') return { state: 'needs-you', text: 'Has a plan', icon: 'question' };
  if (need?.kind === 'limit') return { state: 'needs-you', text: 'Stopped at its limit', icon: 'limit' };
  if (turn?.state === 'working') return { state: 'working', text: 'Working', icon: 'working' };
  if (result?.tests?.state === 'running') return { state: 'working', text: 'Running the tests', icon: 'working' };
  if (need?.kind === 'result') return { state: 'needs-you', text: need.tests?.state === 'failed' ? 'Tests failed' : 'Ready to accept', icon: 'result' };
  switch (turn?.state) {
    case undefined:
      return { state: 'new', text: 'New', icon: 'new' };
    case 'stopped':
      return { state: 'stopped', text: 'Stopped', icon: 'stopped' };
    case 'failed':
      return { state: 'failed', text: 'Failed', icon: 'failed' };
    case 'done':
      if (result?.turnId === turn.id && result.state === 'accepted') return { state: 'accepted', text: 'Accepted', icon: 'accepted' };
      if (result?.turnId === turn.id && result.state === 'thrown-away') return { state: 'thrown-away', text: 'Thrown away', icon: 'thrown-away' };
      return { state: 'done', text: 'Done', icon: 'done' };
  }
}
