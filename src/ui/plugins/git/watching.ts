import type { CallParams } from '../../../plugin-api/index.ts';
import type { git, Watch } from '../../../plugins/git/contract.ts';
import { engineState, request } from '../../client.ts';
import { openChat } from '../../chat/actions.ts';
import { focusInside } from '../../lib/focus.ts';
import { say } from '../../shell/state.ts';
import type { WatchItem } from '../../../protocol/index.ts';
import { act, naming } from './proposals.ts';
import { link } from './repository.ts';

// Puffin works on the comments of a pull request by itself, after the user agreed with what that means.

export function startWatch(url: string, params: CallParams<typeof git, 'watch'>) {
  return act(url, async () => {
    const { chatId } = await link.call('watch', params);
    focusInside(openChat(chatId).id);
    say('Puffin watches this pull request');
  });
}

export async function endWatch(url: string) {
  if (await act(url, () => link.call('endWatch', { url }))) say('Stopped watching');
}

interface Answer {
  goOn: boolean;
  text?: string;
  also?: string[];
  open?: string[];
  /** Where the chat stops from now on, in dollars. */
  limit?: number;
}

/** What a yes sends: all of the round, as the card shows it. */
function seenIn({ chatId, roundId }: WatchItem) {
  const round = engineState().chats.get(chatId)?.items.find((one) => one.kind === 'round' && one.id === roundId);
  return round?.kind === 'round' && { commit: round.commit ?? null, answers: round.answers.map(({ commentId, text }) => ({ commentId, text })) };
}

export const answerWatch = (item: WatchItem, { goOn, text = '', also = [], open = [], limit }: Answer) =>
  act(item.id, async () => {
    if (limit !== undefined) await request('updateChat', { chatId: item.chatId, limit });
    await link.call('answerWatch', { ...naming(item), goOn, text: text.trim() || null, also, open, ...(goOn && !text.trim() && seenIn(item)) });
  });

export const STATES: Record<Watch['state'], string> = {
  watching: 'Puffin watches this pull request.',
  working: 'An agent works on new comments.',
  sending: 'Puffin pushes and answers now.',
  'needs-you': 'Puffin waits for your answer in the chat.',
  paused: 'Puffin cannot look at this pull request now.',
  ended: 'Puffin does not watch this pull request any more.',
};
