import type { ChatState } from '../../protocol/index.ts';
import { listed } from '../lib/text.ts';

const quoted = (texts: string[]) => listed(texts.map((one) => `“${one}”`));

/** What the user has to know about the last result of a chat because a team made it. */
export function teamNotes({ chat, team }: ChatState): string[] {
  if (!chat.team || !team) return [];
  const work = team.tasks.filter(({ isReview }) => !isReview);
  const missing = chat.team.state === 'stopped' ? work.filter(({ takenInAt }) => takenInAt === null) : [];
  const isIn = work.filter(({ takenInAt }) => takenInAt !== null);
  const found = isIn.flatMap(({ findings }) => findings.filter(({ isSolved }) => !isSolved).map(({ text }) => text));
  const isUnseen = team.tasks.some(({ isReview }) => isReview) && isIn.some(({ reviewedAt }) => reviewedAt === null);
  return [
    ...(missing.length ? [`Not in here yet: ${quoted(missing.map(({ title }) => title))}. Accept ends the team, so ${missing.length === 1 ? 'that' : 'those'} will not be done.`] : []),
    ...(isUnseen ? ['No other agent has reviewed all of this.'] : []),
    ...(found.length ? [`The reviewer found something that is still open: ${quoted(found)}.`] : []),
  ];
}
