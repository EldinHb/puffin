import type { CallParams } from '../../../plugin-api/index.ts';
import type { git, Watch } from '../../../plugins/git/contract.ts';
import { request } from '../../client.ts';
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

export type How = NonNullable<CallParams<typeof git, 'answerWatch'>['how']>;

export interface Sends {
  commit: string | null;
  /** Null for one that the user leaves out. */
  answers: { commentId: string; text: string | null }[];
}

interface Answer {
  goOn: boolean;
  text?: string;
  also?: string[];
  open?: string[];
  /** All that goes out, taken from what the card shows: nobody says yes to something they did not see. */
  sends?: Sends;
  /** The user saw that something in them looks like a key. */
  isMeant?: boolean;
  /** For the point that is left. */
  how?: How;
  /** Where the chat stops from now on, in dollars. */
  limit?: number;
}

export const answerWatch = (item: WatchItem, { goOn, text = '', also = [], open = [], sends, isMeant, how, limit }: Answer) =>
  act(item.id, async () => {
    if (limit !== undefined) await request('updateChat', { chatId: item.chatId, limit });
    await link.call('answerWatch', { ...naming(item), goOn, text: text.trim() || null, also, open, ...sends, ...(isMeant && { isMeant }), ...(how && { how }) });
  });

export const STATES: Record<Watch['state'], string> = {
  watching: 'Puffin watches this pull request.',
  working: 'An agent works on new comments.',
  sending: 'Puffin pushes and answers now.',
  'needs-you': 'Puffin waits for your answer in the chat.',
  paused: 'Puffin cannot look at this pull request now.',
  ended: 'Puffin does not watch this pull request any more.',
};
