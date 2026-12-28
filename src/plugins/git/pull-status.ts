import { z } from 'zod';
import type { AnyPull, Before, WentBack } from './contract.ts';
import { type PluginWait, type Problem, type ReviewItem, WatchItem } from '../../protocol/index.ts';

// Who has the ball in a pull request, and the words for it. The list, its tab and the chats all read this.

const count = z.number().int();
const who = z.array(z.string());

/** Names in here are logins of GitHub. Nothing else that others wrote is in it. */
export const PullStatus = z.discriminatedUnion('is', [
  // Waits for you
  /** After the last round one point is left. `who` does not agree with the agent. */
  z.object({ is: z.literal('left'), who }),
  /** The change and the answers are there, and go after a yes. */
  z.object({ is: z.literal('ready') }),
  z.object({ is: z.literal('to-merge') }),
  /** Puffin approved an earlier commit by itself, and what came since is not safe by the rules. */
  z.object({ is: z.literal('changed-after') }),
  /** A review of the agent waits. */
  /** `hasRemark`: without a comment on a line, and the agent does not say that all of it is fine. */
  z.object({ is: z.literal('reviewed'), comments: count, hasRemark: z.boolean().optional() }),
  /** New commits came three times since the first review, so the agent does not look again by itself. */
  z.object({ is: z.literal('changed-often') }),
  /** The agent needs the user, for this reason. */
  z.object({ is: z.literal('stopped'), why: WatchItem.shape.why }),
  /** Nobody works on these by itself. */
  z.object({ is: z.literal('comments'), comments: count }),
  z.object({ is: z.literal('changes-asked'), who }),
  z.object({ is: z.literal('check-failed') }),
  z.object({ is: z.literal('asks-review') }),
  // An agent is at it
  z.object({ is: z.literal('works'), comments: count, who, checks: count, round: count, of: count }),
  z.object({ is: z.literal('sends') }),
  z.object({ is: z.literal('reviews') }),
  z.object({ is: z.literal('turn') }),
  z.object({ is: z.literal('paused') }),
  /** The agent takes no more until then, and Puffin goes on by itself after it. Null when the agent does not say when. */
  z.object({ is: z.literal('agent-limit'), agent: z.string(), until: z.number().nullable() }),
  /** It tries again by itself. `problem` of the pull request says what is wrong. */
  z.object({ is: z.literal('trouble') }),
  // Waits for others
  z.object({ is: z.literal('waits-review'), who }),
  z.object({ is: z.literal('checks') }),
  z.object({ is: z.literal('draft') }),
  z.object({ is: z.literal('others') }),
  /** Ready to merge, and the user chose "Not this one". */
  z.object({ is: z.literal('left-ready') }),
  // Done today
  z.object({ is: z.literal('posted') }),
  /** By Puffin itself, at this time. */
  z.object({ is: z.literal('approved'), at: z.number() }),
  /** `at` is there when Puffin did it by itself. */
  z.object({ is: z.literal('merged'), at: z.number().optional() }),
  z.object({ is: z.literal('closed') }),
]);
export type PullStatus = z.infer<typeof PullStatus>;

export const BALLS = ['you', 'agent', 'others', 'done'] as const;
export type Ball = (typeof BALLS)[number];

const BALL: Record<PullStatus['is'], Ball> = {
  left: 'you', ready: 'you', 'to-merge': 'you', reviewed: 'you', 'changed-often': 'you', 'changed-after': 'you', stopped: 'you', comments: 'you', 'changes-asked': 'you', 'check-failed': 'you', 'asks-review': 'you',
  works: 'agent', sends: 'agent', reviews: 'agent', turn: 'agent', paused: 'agent', 'agent-limit': 'agent', trouble: 'agent',
  'waits-review': 'others', checks: 'others', draft: 'others', others: 'others', 'left-ready': 'others',
  posted: 'done', approved: 'done', merged: 'done', closed: 'done',
};
export const ballOf = ({ is }: PullStatus): Ball => BALL[is];

export const asReviewed = ({ comments, isClean }: ReviewItem): PullStatus => ({ is: 'reviewed', comments: comments.length, ...(!comments.length && isClean === false && { hasRemark: true }) });

/** Of work that waits to try again. `agent` is the name of who does it. */
export const heldBy = ({ code, until }: Problem, agent = 'the agent'): PullStatus => (code === 'agent-at-limit' ? { is: 'agent-limit', agent, until: until ?? null } : { is: 'trouble' });

const plural = (number: number, one: string) => `${number} ${one}${number === 1 ? '' : 's'}`;
/** For the question before a project goes. */
export const watchedThere = (numbers: string[]): string[] =>
  !numbers.length ? [] : numbers.length === 1 ? [`Pull request ${numbers[0]!} is watched. That stops. On GitHub it stays as it is.`] : [`Pull requests ${new Intl.ListFormat('en-GB').format(numbers)} are watched. That stops. On GitHub they stay as they are.`];
export const WORKED_ON = 'Agents work on its pull requests. That stops. On GitHub they stay as they are.';

const listed = (names: string[]) => new Intl.ListFormat('en-GB').format(names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names);

/** "18:00" for today, "Mon 09:00" within a week, and else with the date. */
function clock(time: number): string {
  const at = new Date(time);
  const isSoon = time - Date.now() < 6 * 24 * 60 * 60_000;
  const day = at.toDateString() === new Date().toDateString() ? '' : `${at.toLocaleDateString('en-GB', isSoon ? { weekday: 'short' } : { day: 'numeric', month: 'long' })} `;
  return `${day}${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Read by somebody who sees it for the first time: what happened, or what they can do. */
const STOPPED: Record<WatchItem['why'], string> = {
  ready: 'The agent is done, and waits for your yes',
  left: 'One point still needs you',
  check: 'A check fails without your change too',
  disagrees: 'The agent does not agree with a comment',
  unclear: 'The agent stopped, and needs you to go on',
  'too-much': 'A comment asks for more than this pull request is about',
  stranger: 'A comment from outside the team waits for your yes',
  'tests-fail': 'The tests fail, and the agent could not solve it',
  clash: 'The agent stopped, because something changed on GitHub',
  sensitive: 'Look at this before it is sent',
  rounds: 'New comments came after the last round you allowed',
  limit: 'The agent stopped at your spending limit',
  'signed-out': 'Nobody is signed in to the agent',
  'unknown-send': 'Puffin is not sure that an answer reached GitHub',
};

export function inWords(status: PullStatus): string {
  switch (status.is) {
    case 'left': return status.who.length ? `${listed(status.who)} and the agent do not agree` : STOPPED.left;
    case 'ready': return STOPPED.ready;
    case 'to-merge': return 'Ready to merge';
    case 'reviewed': return `The agent read it and has ${status.comments ? plural(status.comments, 'comment') : status.hasRemark ? 'a remark' : 'no comments'}`;
    case 'changed-often': return 'Changed 3 times, so the agent waits for you';
    case 'changed-after': return 'Changed after Puffin approved it';
    case 'stopped': return STOPPED[status.why];
    case 'comments': return plural(status.comments, 'open comment');
    case 'changes-asked': return status.who.length ? `${listed(status.who)} ${status.who.length === 1 ? 'asks' : 'ask'} for changes` : 'Somebody asks for changes';
    case 'check-failed': return 'A check failed';
    case 'asks-review': return 'Asks for your review';
    case 'works': {
      const { comments, who, checks, round, of } = status;
      const fixes = checks === 1 ? 'a failed check' : `${checks} failed checks`;
      const what = comments ? `Works on ${plural(comments, 'comment')}${who.length ? ` of ${listed(who)}` : ''}${checks ? ` and ${fixes}` : ''}` : `Fixes ${fixes}`;
      return `${what}, round ${round} of ${of}`;
    }
    case 'sends': return 'The agent pushes and answers now';
    case 'reviews': return 'The agent reviews it now';
    case 'turn': return 'Waits until an agent is free';
    case 'paused': return 'Paused until you go on';
    case 'agent-limit': return status.until === null ? `Waits for ${status.agent}, and tries again later` : `Waits for ${status.agent} until ${clock(status.until)}`;
    case 'trouble': return 'Something went wrong, and Puffin tries again by itself';
    case 'waits-review': return status.who.length ? `Waits for a review of ${listed(status.who)}` : 'Waits for a review';
    case 'checks': return 'Checks run now';
    case 'draft': return 'Still a draft';
    case 'others': return 'Waits for others';
    case 'posted': return 'You reviewed it';
    case 'left-ready': return 'Ready to merge, but you left it';
    case 'approved': return `Approved by Puffin, ${clock(status.at)}`;
    case 'merged': return status.at === undefined ? 'Merged' : `Merged by Puffin, ${clock(status.at)}`;
    case 'closed': return 'Closed';
  }
}

/** The question about what was there before agents were on. It stands beside the status, and never takes its place. */
export const beforeInWords = ({ comments, checks }: Pick<Before, 'comments' | 'checks'>) =>
  comments ? `Should the agent work on ${comments === 1 ? 'an older comment' : `${comments} older comments`}?` : `Should the agent fix ${checks === 1 ? 'a check that failed' : `${checks} checks that failed`} before?`;

export function backInWords({ is, who }: WentBack): string {
  if (is === 'rules') return 'You changed the rules, so Puffin approves nothing by itself here until you turn it on again.';
  const what = { 'changes-asked': `${who ?? 'somebody'} asked for changes`, dismissed: `${who ?? 'somebody'} took that approval back`, reverted: 'it was taken back', 'not-read': 'so much came into the default branch after it that it is not sure whether it was taken back' }[is];
  return `Puffin approved this, and ${what}. It approves nothing here until you look.`;
}

/** For the Inbox, when that was because of a pull request. */
export function backOf(repositoryId: string, { source, at, ...back }: WentBack, projectId: string | null): PluginWait | null {
  if (!source) return null;
  return { id: `back:${repositoryId}`, version: `${source.url} ${at}`, since: at, projectId, title: 'Puffin stopped approving', about: `Pull request ${source.number}`, problem: null, note: backInWords({ source, at, ...back }), opens: { tabId: 'pull-request', about: source.url }, group: 'went-back', source };
}

/** With these a yes without words sends the round of `roundId`, so it names what goes: its `commit`, and each of its answers. */
export const sendsRound = (why: WatchItem['why']) => why === 'ready' || why === 'sensitive' || why === 'unknown-send';

const isGroup = (is: PullStatus['is']): is is Exclude<NonNullable<PluginWait['group']>, 'went-back' | 'before'> => is !== 'left' && is !== 'ready' && is !== 'reviewed' && BALL[is] === 'you';

/** For the Inbox: what is under "Waits for you" where agents are on. What has a card in a chat is there with that. */
export function waitOf({ source, status, chat, since, head, problem, blocked, before, review }: Pick<AnyPull, 'source' | 'status' | 'chat' | 'since' | 'head' | 'problem' | 'blocked' | 'before' | 'review'>, projectId: string | null): PluginWait | null {
  if (chat?.itemId) return null;
  const about = { id: `pull:${source.url}`, since, projectId, about: `Pull request ${source.number}`, problem, note: null, opens: { tabId: 'pull-request', about: source.url }, source };
  if (isGroup(status.is)) return { ...about, version: JSON.stringify([head, status, blocked]), title: blocked ? 'Cannot be merged yet' : inWords(status), group: status.is, ...(blocked && { blocked }) };
  // Once it is approved, what is older holds nothing up. While an agent is at it, it waits for the end of that.
  if (!before || review === 'approved' || ballOf(status) !== 'others') return null;
  return { ...about, version: JSON.stringify(['before', before.from.map(({ url }) => url), before.checks]), title: beforeInWords(before), group: 'before' };
}
