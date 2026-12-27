import { sendsRound } from '../../../plugins/git/pull-status.ts';
import type { ChatState, ResultItem, RoundItem, WatchItem } from '../../../protocol/index.ts';

// No button sends without what it sends in view. This says for each card of a watch what that is.

export type GoesOut =
  /** A yes starts an agent, or sends nothing. */
  | { is: 'nothing' }
  /** The change and the answers that go after a yes. */
  | { is: 'round'; round: RoundItem; result: ResultItem | undefined }
  /** The chat is not here as a whole yet. */
  | { is: 'loading' }
  /** It cannot be shown, so it is not sent either. */
  | { is: 'gone' };

/** `chatOf` gives what the window has of a chat. */
export function goesOut(item: WatchItem, chatOf: (chatId: string) => ChatState | undefined): GoesOut {
  if (!sendsRound(item.why)) return { is: 'nothing' };
  const chat = chatOf(item.chatId);
  // The card of an earlier version does not name it. Then it is the last one before the card.
  const round = chat?.items.findLast((one): one is RoundItem => one.kind === 'round' && (item.roundId ? one.id === item.roundId : chat.loaded && one.number < item.number));
  if (!round) return { is: chat?.loaded === false ? 'loading' : 'gone' };
  // Closed off from this chat, its work has turns of its own, and this is the newest.
  const result = chatOf(round.workId ?? item.chatId)?.items.findLast((one): one is ResultItem => one.kind === 'result' && (round.workId !== undefined || one.turnId === round.turnId));
  return { is: 'round', round, result };
}
