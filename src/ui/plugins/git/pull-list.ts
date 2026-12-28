import { ballOf, BALLS, inWords, type AnyPull, type Ball, type PullPlace, type PullSettings, type PullStatus, type TriedPull } from '../../../plugins/git/contract.ts';
import type { IconName } from '../../icons/icons.ts';

// What the list of all pull requests says, from what the engine knows.

export const GROUPS: Record<Ball, string> = { you: 'Waits for you', agent: 'An agent is at it', others: 'Waits for others', done: 'Done today' };

export const isOnIn = (places: PullPlace[], repositoryId: string) => places.some((one) => one.repositoryId === repositoryId && one.settings.isOn);

export type Whose = 'all' | 'mine' | 'others';

/** What waits for the user stands in the order of the Inbox. */
const FIRST: PullStatus['is'][][] = [['left', 'stopped'], ['ready'], ['to-merge'], ['comments'], ['changes-asked'], ['check-failed'], ['changed-after'], ['reviewed'], ['asks-review']];
const placeOf = ({ is }: PullStatus) => {
  const at = FIRST.findIndex((all) => all.includes(is));
  return at < 0 ? FIRST.length : at;
};
const byInbox = (a: AnyPull, b: AnyPull) => placeOf(a.status) - placeOf(b.status) || a.since - b.since;

export const grouped = (pulls: AnyPull[], whose: Whose) =>
  BALLS.map((ball) => {
    const all = pulls.filter(({ status, isMine }) => ballOf(status) === ball && (whose === 'all' || (whose === 'mine') === isMine));
    return { ball, pulls: ball === 'you' ? all.sort(byInbox) : all };
  });

export const isAtWork = ({ is }: PullStatus) => is === 'works' || is === 'sends' || is === 'reviews';

/** Pause lets an agent that is at work finish first. What GitHub does not let anybody merge is not called ready. */
export const saysOf = ({ status, blocked }: Pick<AnyPull, 'status' | 'blocked'>, isPaused: boolean) =>
  status.is === 'to-merge' && blocked ? 'Cannot be merged yet' : `${inWords(status)}${isPaused && (status.is === 'works' || status.is === 'reviews') ? ', then waits' : ''}`;

/** Why one of the user cannot be merged stands in the merge part above, so what the agent does need not say the same again. */
export const isSaidByMerge = ({ isMine, status, blocked, merge }: Pick<AnyPull, 'isMine' | 'status' | 'blocked' | 'merge'>) => {
  if (!isMine) return false;
  if (status.is === 'to-merge') return blocked !== undefined;
  return !merge && blocked === undefined && status.is !== 'left-ready' && ballOf(status) !== 'agent';
};

/** What agents and Puffin do in the name of the user without asking, by the settings of one place. */
const WITHOUT_ASKING: { icon: IconName; does: string; what: string; isSo: (settings: PullSettings) => boolean }[] = [
  { icon: 'arrow_upward', does: 'Push and answer', what: 'on your own pull requests', isSo: ({ own }) => own === 'by-itself' },
  { icon: 'forum', does: 'Post comments', what: 'on pull requests of others', isSo: ({ comments, reviews }) => comments === 'post' && reviews !== 'nothing' },
  { icon: 'check_circle', does: 'Approve', what: 'pull requests of others that meet your rules', isSo: ({ approve, reviews }) => approve === 'by-itself' && reviews !== 'nothing' },
  { icon: 'merge', does: 'Merge', what: 'your own pull requests, once they are approved and all checks passed', isSo: ({ merge }) => merge === 'by-itself' },
];
/** Also while agents are off there: that is what turning them on again means. */
export const withoutAsking = (settings: PullSettings) => WITHOUT_ASKING.filter(({ isSo }) => isSo(settings));

/** The open ones that Puffin would approve at once with a yes to that: an agent read them as they are now, and all rules hold. */
export const approvedAtOnce = (repositoryId: string, pulls: AnyPull[], tried: TriedPull[]) =>
  pulls.filter((one) => one.repositoryId === repositoryId && !one.isMine && !one.asOf && one.status.is === 'reviewed' && !one.status.comments && tried.some(({ source, commit, state, is }) => source.url === one.source.url && commit === one.head && state === 'open' && is !== 'stopped')).length;

/** The same for merging. What GitHub or Puffin has against one can still come, so this is how many it can be. */
export const mergedAtOnce = (repositoryId: string, pulls: AnyPull[]) =>
  pulls.filter((one) => one.repositoryId === repositoryId && one.isMine && one.status.is === 'to-merge' && !one.blocked && !one.merge?.stops.length && one.own?.does !== 'nothing').length;

/** The open ones of a repository for which the user chose apart that agents go by themselves. */
export const chosenByItself = (repositoryId: string, pulls: AnyPull[]) =>
  pulls.filter((one) => one.repositoryId === repositoryId && one.state === 'open' && one.own?.isChosen && one.own.does === 'by-itself').sort((a, b) => a.source.number - b.source.number);

/** By repository, those that go by themselves although the repository does not: the user chose that for them apart. */
export const ownWay = (places: PullPlace[], pulls: AnyPull[]) =>
  places.flatMap(({ repositoryId, settings }) => {
    if (!settings.isOn || settings.own === 'by-itself') return [];
    const numbers = chosenByItself(repositoryId, pulls).map(({ source }) => source.number);
    return numbers.length ? [{ repositoryId, numbers }] : [];
  });

export const clock = (time: number) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** What a place cannot do now, and that nothing is lost. */
export function trouble({ wrong, lookedAt }: PullPlace): string | null {
  const asOf = lookedAt ? ` This is how it was at ${clock(lookedAt)}.` : '';
  switch (wrong?.is) {
    case undefined:
      return null;
    case 'signed-out':
      return `Nobody is signed in to GitHub. ${wrong.problem.fix ?? 'Run `gh auth login` in a terminal.'}${asOf}`;
    case 'offline':
      return `No connection.${asOf} Puffin looks again by itself.`;
    case 'limit':
      return `GitHub takes no more questions${wrong.until ? ` until ${clock(wrong.until)}` : ' for now'}.${asOf} Nothing is lost: what waits goes on then.`;
    case 'other':
      return `${[wrong.problem.message, wrong.problem.fix].filter(Boolean).join(' ')}${asOf}`;
  }
}

/** Each once, with the names of the places when it is not so everywhere. */
export function troubles(places: PullPlace[], nameOf: (repositoryId: string) => string): { text: string; is: NonNullable<PullPlace['wrong']>['is'] }[] {
  const found = new Map<string, { is: NonNullable<PullPlace['wrong']>['is']; names: string[] }>();
  for (const place of places) {
    const text = trouble(place);
    if (!text || !place.wrong) continue;
    const one = found.get(text) ?? { is: place.wrong.is, names: [] };
    one.names.push(nameOf(place.repositoryId));
    found.set(text, one);
  }
  return [...found].map(([text, { is, names }]) => ({ is, text: names.length === places.length ? text : `${names.join(', ')}: ${text}` }));
}

/** Who all goes out as. With several accounts, or before GitHub said it, "you". */
export function loginOf(places: PullPlace[]): string {
  const all = [...new Set(places.flatMap(({ login }) => login ?? []))];
  return all.length === 1 ? all[0]! : 'you';
}
