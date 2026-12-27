import type { AnyPull, PullPlace } from '../../../plugins/git/contract.ts';
import { ballOf, BALLS, type Ball, type PullStatus } from '../../../plugins/git/pull-status.ts';

// What the list of all pull requests says, from what the engine knows.

export const GROUPS: Record<Ball, string> = { you: 'Waits for you', agent: 'An agent is at it', others: 'Waits for others', done: 'Done today' };

export const isOnIn = (places: PullPlace[], repositoryId: string) => places.some((one) => one.repositoryId === repositoryId && one.settings.isOn);

export type Whose = 'all' | 'mine' | 'others';

export const grouped = (pulls: AnyPull[], whose: Whose) =>
  BALLS.map((ball) => ({ ball, pulls: pulls.filter(({ status, isMine }) => ballOf(status) === ball && (whose === 'all' || (whose === 'mine') === isMine)) }));

export const isAtWork = ({ is }: PullStatus) => is === 'works' || is === 'sends' || is === 'reviews';

const clock = (time: number) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/** What a place cannot do now, and that nothing is lost. */
export function trouble({ wrong, lookedAt }: PullPlace): string | null {
  switch (wrong?.is) {
    case undefined:
      return null;
    case 'signed-out':
      return `Nobody is signed in to GitHub. ${wrong.problem.fix ?? 'Run `gh auth login` in a terminal.'}`;
    case 'offline':
      return `No connection.${lookedAt ? ` This is how it was at ${clock(lookedAt)}.` : ''} Puffin looks again by itself.`;
    case 'limit':
      return `GitHub takes no more questions${wrong.until ? ` until ${clock(wrong.until)}` : ' for now'}. Nothing is lost: what waits goes on then.`;
    case 'other':
      return [wrong.problem.message, wrong.problem.fix].filter(Boolean).join(' ');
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
