import type { AnyPull, PullPlace } from '../../../plugins/git/contract.ts';
import { ballOf, BALLS, inWords, type Ball, type PullStatus } from '../../../plugins/git/pull-status.ts';

// What the list of all pull requests says, from what the engine knows.

export const GROUPS: Record<Ball, string> = { you: 'Waits for you', agent: 'An agent is at it', others: 'Waits for others', done: 'Done today' };

export const isOnIn = (places: PullPlace[], repositoryId: string) => places.some((one) => one.repositoryId === repositoryId && one.settings.isOn);

export type Whose = 'all' | 'mine' | 'others';

/** What waits for the user stands in the order of the Inbox. */
const FIRST: PullStatus['is'][][] = [['left', 'stopped'], ['ready'], ['to-merge'], ['before'], ['comments'], ['changes-asked'], ['check-failed'], ['reviewed'], ['asks-review']];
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

/** Pause lets an agent that is at work finish first. */
export const saysOf = (status: PullStatus, isPaused: boolean) => `${inWords(status)}${isPaused && (status.is === 'works' || status.is === 'reviews') ? ', then waits' : ''}`;

/** By repository, those that go by themselves although the repository does not: the user chose that for them apart. */
export const ownWay = (places: PullPlace[], pulls: AnyPull[]) =>
  places.flatMap(({ repositoryId, settings }) => {
    if (!settings.isOn || settings.own === 'by-itself') return [];
    const numbers = pulls.filter((one) => one.repositoryId === repositoryId && one.state === 'open' && one.own?.isChosen && one.own.does === 'by-itself').map(({ source }) => source.number);
    return numbers.length ? [{ repositoryId, numbers: numbers.sort((a, b) => a - b) }] : [];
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
