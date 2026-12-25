import type { ChatState, Repository, ResultItem } from '../../protocol/index.ts';
import { listed } from '../lib/text.ts';

const quoted = (texts: string[]) => listed(texts.map((one) => `“${one}”`));

/** The tests say nothing about the work then. */
export function redBefore({ chat }: ChatState, repositories: Pick<Repository, 'id' | 'name'>[]): string | null {
  const names = (chat.team?.testsFailAlready ?? []).flatMap((id) => repositories.find((one) => one.id === id)?.name ?? []);
  if (!names.length) return null;
  return `The tests${chat.repositories.length > 1 ? ` of ${listed(names)}` : ''} also fail without the work of the team, so they held no task back.`;
}

/** Of a team that ended before it was done. */
export const notDone = ({ missing = [] }: Pick<ResultItem, 'missing'>) => (missing.length ? `Not in it: ${quoted(missing)}. The team ended before that was done.` : null);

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
