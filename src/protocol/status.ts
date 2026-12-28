import type { NeedsYouItem } from './state.ts';
import type { ResultItem, Task, Team, TestRun, Turn } from './records.ts';

/** What a chat or a task is doing. */
export type WorkState = 'new' | 'working' | 'needs-you' | 'done' | 'stopped' | 'failed' | 'accepted' | 'thrown-away';

export type StatusIcon = 'new' | 'working' | 'question' | 'approval' | 'limit' | 'result' | 'problem' | 'done' | 'stopped' | 'failed' | 'accepted' | 'thrown-away';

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
  /** Its team, if it has one. */
  team?: Team | undefined;
}

/** How the tests of a result went, over all its repositories. Null when there are none. */
export function testsOf({ repositories }: Pick<ResultItem, 'repositories'>): TestRun['state'] | null {
  const states = repositories.flatMap(({ tests }) => tests?.state ?? []);
  return (['running', 'failed', 'stopped', 'passed'] as const).find((state) => states.includes(state)) ?? null;
}

/** What an open result says of itself, wherever it is shown: its card, the Inbox, the sidebar and tabs. */
export function resultStatus(result: ResultItem): Pick<Status, 'text' | 'icon'> {
  // It can be cut off before any repository has the work.
  if (result.state === 'partly-accepted') return { text: result.repositories.some(({ accepted }) => accepted) ? 'Accepted in part' : 'Accept was broken off', icon: 'problem' };
  const tests = testsOf(result);
  if (tests === 'running') return { text: 'Running the tests', icon: 'working' };
  if (result.problem) return { text: 'Cannot be accepted yet', icon: 'problem' };
  return tests === 'failed' ? { text: 'Tests failed', icon: 'problem' } : { text: 'Ready to accept', icon: 'result' };
}

/** It only failed because Puffin could not look at the work, and since then Puffin did. The last result has all of it. */
export const isSeenLater = (turn: Turn | undefined) => turn?.state === 'failed' && turn.isUnseen === false;

/** The only place that decides which text and icon a status has. Every list and view uses this. */
export function statusOf({ turn, need, result, team }: Work): Status {
  if (need?.kind === 'approval') return { state: 'needs-you', text: 'Asks for approval', icon: 'approval' };
  if (need?.kind === 'question') return { state: 'needs-you', text: 'Has a question', icon: 'question' };
  if (need?.kind === 'plan') return { state: 'needs-you', text: 'Has a plan', icon: 'question' };
  if (need?.kind === 'repository') return { state: 'needs-you', text: 'Asks for a repository', icon: 'approval' };
  if (need?.kind === 'team') return { state: 'needs-you', text: need.isMore ? 'Asks for more workers' : 'Proposes a team', icon: 'question' };
  if (need?.kind === 'limit') return { state: 'needs-you', text: 'Stopped at its limit', icon: 'limit' };
  if (need?.kind === 'watch') return { state: 'needs-you', text: 'Its pull request needs you', icon: 'problem' };
  if (turn?.state === 'working') return { state: 'working', text: 'Working', icon: 'working' };
  if (team?.state === 'working') return { state: 'working', text: 'The team is working', icon: 'working' };
  if (team?.state === 'stopped' && turn?.state !== 'failed') return team.problem ? { state: 'needs-you', text: 'The team got stuck', icon: 'problem' } : { state: 'stopped', text: 'Stopped', icon: 'stopped' };
  if (result && testsOf(result) === 'running') return { state: 'working', ...resultStatus(result) };
  if (need?.kind === 'result') return { state: 'needs-you', ...resultStatus(need) };
  if (need?.kind === 'pull-request') return { state: 'needs-you', text: 'Pull request to open', icon: 'result' };
  if (need?.kind === 'review') return { state: 'needs-you', text: 'Review to look at', icon: 'result' };
  const wasSeen = isSeenLater(turn);
  const isOfTurn = result && (wasSeen || result.turnId === turn?.id);
  switch (wasSeen ? 'done' : turn?.state) {
    case undefined:
      return { state: 'new', text: 'New', icon: 'new' };
    case 'stopped':
      return { state: 'stopped', text: 'Stopped', icon: 'stopped' };
    case 'failed':
      return turn!.problem?.code === 'agent-at-limit' ? { state: 'failed', text: 'The agent is at its limit', icon: 'limit' } : { state: 'failed', text: 'Failed', icon: 'failed' };
    case 'done':
      if (isOfTurn && result.state === 'accepted') return { state: 'accepted', text: 'Accepted', icon: 'accepted' };
      if (isOfTurn && result.state === 'thrown-away') return { state: 'thrown-away', text: 'Thrown away', icon: 'thrown-away' };
      return { state: 'done', text: 'Done', icon: 'done' };
  }
}

const clock = (time: number) => {
  const at = new Date(time);
  const isToday = at.toDateString() === new Date().toDateString();
  return at.toLocaleString('en-GB', { ...(!isToday && { weekday: 'long' }), hour: '2-digit', minute: '2-digit' });
};

/** In words, for a task and for a chat in which nobody else works. */
export const waitWords = ({ agentName, until, cannotReview }: NonNullable<Task['waitsForAgent']>) => cannotReview ? `Waits, ${agentName} cannot review here` : `Waits${until === null ? '' : ` until ${clock(until)}`}, ${agentName} is at its limit`;
