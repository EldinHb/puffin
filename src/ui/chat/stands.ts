import type { IconName } from '../icons/icons.ts';
import { lineOfPulls, type CardNow, type Done, type IconLook } from '../plugins/git/card-words.ts';
import { progressOf, resultStatus, unfinishedTurn, visible, type ChatState, type Item, type ResultItem, type StatusIcon } from '../../protocol/index.ts';
import { isTextList } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { listed, plural } from '../lib/text.ts';
import { rowOf, type TaskRow } from '../team/members.ts';
import { createStore } from '../lib/store.ts';
import { isAtWork, isWorking } from './turns.ts';

// What stands above the reply box about the work of a chat: a team at work, an open result and work that was stopped, for
// as long as they are not on screen themselves. No React here, so that a quick test can prove what it says.

/**
 * The chat above whose reply box the focus is, in the line about its work, and what of that work was on screen when the focus
 * came: see `heldLine`.
 */
export const inStands = createStore<{ chatId: string; seen: string[] } | null>(null);

/** The chats of which the user unfolded the line of the team. */
export const teamOpen = savedStore<string[]>('team-open', [], (saved) => (isTextList(saved) ? saved : null));
export const unfoldTeam = (chatId: string, isOpen: boolean) => teamOpen.set((all) => [...all.filter((id) => id !== chatId), ...(isOpen ? [chatId] : [])]);

/** What the unfolded line of a team has: who is at something now, in the order of the plan, and how many are not listed. */
export interface Unfolded {
  rows: TaskRow[];
  done: number;
  toCome: number;
}

export interface Work {
  /** A team at work. `place` is its card. */
  team: (Unfolded & { place: string; all: number; words: string; /** Nobody is at anything that moves. */ isIdle: boolean }) | null;
  /** The result that can still be accepted. `place` is its item. */
  result: { place: string; text: string; icon: StatusIcon; files: number; /** The agent or its team works. */ isBusy: boolean } | null;
  /** What Continue goes on with. */
  stop: {
    /** Where its button stands in the chat. */
    place: string;
    /** The turn at which that is, or null when it stands at the end as the one of the team. */
    turnId: string | null;
    isBad: boolean;
    /** What the user asked in it, or empty. */
    words: string;
    /** A team goes on with Continue only, so it cannot be left stopped. */
    team: { done: number; all: number; isStuck: boolean } | null;
  } | null;
}

export const NO_WORK: Work = { team: null, result: null, stop: null };

export const openResultOf = (chat: ChatState | undefined): ResultItem | undefined =>
  chat?.items.findLast((item): item is ResultItem => item.kind === 'result' && (item.state === 'open' || item.state === 'partly-accepted'));

/** The first line of what the user wrote to begin a turn, or empty. */
export function askedIn(items: Item[], turnId: string): string {
  const asked = items.find((item) => item.turnId === turnId && item.kind === 'text' && item.from === 'user' && !item.byTeam);
  return asked?.kind === 'text' ? visible(asked.text.trim().split('\n', 1)[0]!.slice(0, 300)) : '';
}

/** `isPlugin`: it is made in Plugin Studio, where the preview has the way on while nothing is wrong. `isRefused`: the last Accept did not work. */
export function workOf(chat: ChatState, isPlugin: boolean, isRefused: boolean): Work {
  if (chat.chat.byItself) return NO_WORK;
  return { team: teamIn(chat), result: resultIn(chat, isPlugin, isRefused), stop: stopIn(chat) };
}

function teamIn(state: ChatState): Work['team'] {
  const { team } = state.chat;
  if (team?.state !== 'working') return null;
  const tasks = (state.team?.tasks ?? []).map((task) => ({ task, row: rowOf(state, task) }));
  // At something: it moves, waits for somebody, went wrong, or is being checked.
  const isAt = ({ task, row: { status } }: (typeof tasks)[number]) =>
    ['working', 'needs-you', 'failed', 'stopped'].includes(status.state) || status.icon === 'limit' || (task.takenInAt === null && task.handedInAt !== null);
  // A task that is in and is being reviewed is not work of who made it.
  const atWork = tasks.filter(({ task, row }) => row.status.state === 'working' && task.takenInAt === null);
  const names = [...new Set(atWork.map(({ row }) => row.worker))];
  const waits = tasks.find(({ row }) => row.status.icon === 'limit');
  const words =
    names.length > 3
      ? `${names.length} agents are at work`
      : names.length > 1
        ? `${listed(names)} are at work`
        : names.length === 1
          ? `${names[0]}: ${visible(atWork[0]!.row.title)}`
          : isWorking(state)
            ? 'Your agent is at work'
            : (waits?.row.status.text ?? '');
  return {
    place: `${team.itemId}-team`,
    ...progressOf(state),
    words,
    isIdle: !names.length && !isWorking(state) && !tasks.some(({ row }) => row.status.state === 'working'),
    rows: tasks.filter(isAt).map(({ row }) => row),
    toCome: tasks.filter((one) => !one.row.isDone && !isAt(one)).length,
  };
}

function resultIn(chat: ChatState, isPlugin: boolean, isRefused: boolean): Work['result'] {
  const item = openResultOf(chat);
  if (!item) return null;
  const { text, icon } = resultStatus(item);
  if (isPlugin && item.state === 'open' && !isRefused && icon !== 'problem') return null;
  const files = item.repositories.filter(({ accepted }) => !accepted).reduce((sum, one) => sum + one.files.length, 0);
  return { place: item.id, text, icon, files, isBusy: isAtWork(chat) };
}

function stopIn(state: ChatState): Work['stop'] {
  const { chat, turns, items } = state;
  const { team } = chat;
  const last = turns.at(-1);
  const stopped = team?.state === 'stopped' ? team : null;
  const turn = unfinishedTurn(state);
  // A stopped team has one Continue: at the end of the chat, unless the last turn of the lead has it or has a way on of its own.
  const isAtEnd = stopped !== null && (last?.state === 'done' || last?.continueDismissed === true) && !items.some((item) => item.kind === 'limit' && item.state === 'open');
  if (!isAtEnd && !turn) return null;
  const ofTeam = stopped && { ...progressOf(state), isStuck: stopped.problem !== null };
  return {
    place: isAtEnd ? `${stopped.itemId}-stopped-${stopped.messages}` : `${turn!.id}-end`,
    turnId: isAtEnd ? null : turn!.id,
    isBad: ofTeam ? ofTeam.isStuck : turn!.state === 'failed',
    words: ofTeam ? '' : askedIn(items, turn!.continues ?? turn!.id),
    team: ofTeam && { done: ofTeam.done, all: ofTeam.all, isStuck: ofTeam.isStuck },
  };
}

export interface Line {
  icon: 'working' | 'ready' | 'bad' | 'stopped' | 'waits' | 'groups' | IconName;
  look?: IconLook;
  /** At the right, small, such as how many pull requests there are. */
  aside?: string;
  /** In bold, and then the rest. */
  title: string;
  words: string;
  /** Where a click on the words goes. */
  place: string;
  goOn: { label: string; /** The turn that “Leave it stopped” is for. */ turnId: string | null } | null;
  /** A team at work: a click on the words unfolds this. */
  team?: Unfolded;
}

/** `isOff`: what stands there is not on screen. `doing`: what goes on with the result, once that takes a moment. */
export function lineOf({ team: atWork, result, stop }: Work, isOff: (place: string) => boolean, doing: string | null): Line | null {
  if (atWork && isOff(atWork.place)) {
    const { place, done, all, words, isIdle, rows, toCome } = atWork;
    return { icon: isIdle ? 'groups' : 'working', title: `${done} of ${plural(all, 'task')} done.`, words, place, goOn: null, team: { rows, done, toCome } };
  }
  const off = { result: result && isOff(result.place) ? result : null, stop: stop && isOff(stop.place) ? stop : null };
  const about = off.result && {
    title: off.result.isBusy ? 'Not accepted yet' : (doing ?? off.result.text),
    icon: off.result.isBusy ? ('waits' as const) : doing || off.result.icon === 'working' ? ('working' as const) : off.result.icon === 'problem' ? ('bad' as const) : ('ready' as const),
    words: plural(off.result.files, 'changed file'),
  };
  if (!off.stop) return about && { ...about, title: `${about.title}:`, place: off.result!.place, goOn: null };
  const { team, words, isBad, turnId, place } = off.stop;
  const head = team ? (team.isStuck ? 'The team got stuck' : 'The team stopped') : isBad ? 'Failed' : 'Stopped';
  const goOn = { label: team ? 'Continue with the team' : words ? `Continue with “${words}”` : 'Continue with what was stopped', turnId: team ? null : turnId };
  const icon = isBad ? ('bad' as const) : ('stopped' as const);
  if (about) return { icon, title: `${head}. ${about.title}:`, words: about.words, place: off.result!.place, goOn };
  const rest = team ? `${team.done} of ${plural(team.all, 'task')} done` : words;
  return { icon, title: rest ? `${head}:` : head, words: rest, place, goOn };
}

/**
 * About the pull requests, for when nothing else of the work needs the line: that work is not in them yet, so it goes
 * first. `placeOf` is the card of one, and `doneAt` the message that the work is done.
 */
export function pullLineOf(cards: CardNow[], done: Done | null, isOff: (place: string) => boolean, placeOf: (url: string) => string, doneAt: string): Line | null {
  const first = lineOfPulls(cards.filter(({ url }) => isOff(placeOf(url))));
  const aside = cards.length > 1 ? `${cards.length} pull requests` : undefined;
  if (first) return { icon: first.icon, look: first.look, title: first.title, words: first.words, place: placeOf(first.url), goOn: null, ...(aside && { aside }) };
  return done?.isDone && isOff(doneAt) ? { icon: 'check_circle', look: 'good', title: 'The work of this chat is done.', words: done.next, place: doneAt, goOn: null } : null;
}

/** What of the work is on screen, to hold on to when the focus comes into the line. */
export const seenOf = ({ team, result, stop }: Work, isOff: (place: string) => boolean): string[] =>
  [team, result, stop].flatMap((one) => (one && !isOff(one.place) ? [one.place] : []));

/**
 * The line while the focus is in it. It goes on leading where it led, also when that comes on screen: what was on screen
 * then stays out of it, and what is new counts as not on screen. It only goes when it is about nothing any more.
 */
export const heldLine = (work: Work, seen: string[], doing: string | null): Line | null =>
  lineOf(work, (place) => !seen.includes(place), doing) ?? lineOf(work, () => true, doing);
