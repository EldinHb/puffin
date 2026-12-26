import type { ChatState, Repository, ResultItem } from '../../protocol/index.ts';
import { WRITE_PULLS } from '../../plugins/git/contract.ts';
import { listed } from '../lib/text.ts';

const quoted = (texts: string[]) => listed(texts.map((one) => `“${one}”`));

/** The tests say little about the work then. */
export function redBefore({ chat }: ChatState, repositories: Pick<Repository, 'id' | 'name'>[]): string | null {
  const { testsFailAlready = [], testsMayFailAnew = [] } = chat.team ?? {};
  const testsOf = (ids: string[]) => {
    const names = ids.flatMap((id) => repositories.find((one) => one.id === id)?.name ?? []);
    return names.length ? `The tests${chat.repositories.length > 1 ? ` of ${listed(names)}` : ''}` : null;
  };
  const asBefore = testsOf(testsFailAlready.filter((id) => !testsMayFailAnew.includes(id)));
  const anew = testsOf(testsMayFailAnew);
  const said = [
    ...(asBefore ? [`${asBefore} also fail without the work of the team, so they held no task back.`] : []),
    ...(anew ? [`${anew} failed before the team began, and maybe fail in a new way now. Look at what they say.`] : []),
  ];
  return said.join(' ') || null;
}

/** The agent may have written it already, but it only comes to the user once the team has stopped working. */
export function proposalWaits({ chat, items }: Pick<ChatState, 'chat' | 'items'>): string | null {
  if (chat.team?.state !== 'working') return null;
  if (chat.repositories.some(({ ofOthers }) => ofOthers) && !items.some((item) => item.kind === 'review' && item.state !== 'dropped')) return 'A review to post waits until the team is done.';
  const asked = items.findLastIndex((item) => item.kind === 'text' && item.from === 'user' && Object.values(WRITE_PULLS).includes(item.text));
  return asked >= 0 && !items.slice(asked).some((item) => item.kind === 'pull-request') ? 'A pull request to open waits until the team is done.' : null;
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
