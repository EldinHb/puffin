import type { Inbox, Waiting, WaitingRow } from '../../protocol/index.ts';

// Where things stand in the Inbox. The rows come from inboxOf; this only keeps them in their place and finds the way.

/** What the working area shows. `one` is null for a line that shows its list. */
export interface Choice {
  rowId: string;
  one: Waiting | null;
  /** The row as it was. When it goes, this says where the user was and what was in it. */
  row: WaitingRow;
  /** Its place in the list, from 0. */
  place: number;
}

export interface Found {
  row: WaitingRow;
  one: Waiting | null;
  /** Its list: what waits now, or what was put away. */
  rows: WaitingRow[];
  place: number;
  isLater: boolean;
  /** It is one that no agent waits for. */
  isTime: boolean;
  /** It does not wait any more, so this is how it was. */
  isGone: boolean;
}

const has = (row: WaitingRow, id: string) => row.all.some((one) => one.id === id);

/**
 * The rows as they stood, each with what it has now, and then what is new. For while the user is in the list.
 * What went stays in its place, unless the user dealt with it here.
 */
export function inPlace(before: WaitingRow[], now: WaitingRow[], isDone: (one: Waiting) => boolean): WaitingRow[] {
  const placed: WaitingRow[] = [];
  const put = (row: WaitingRow | undefined) => row && !placed.includes(row) && placed.push(row);
  for (const old of before) {
    const same = now.find(({ id }) => id === old.id);
    const others = same ? [same] : now.filter((row) => row.all.some(({ id }) => has(old, id)));
    if (others.length) others.forEach(put);
    else if (!old.all.every(isDone)) placed.push(old);
  }
  now.forEach(put);
  return placed;
}

export function find({ now, whenTime, later }: Inbox, there: ReadonlySet<string>, { rowId, one, row: was, place }: Choice): Found {
  for (const rows of [now, whenTime, later]) {
    const at = rows.findIndex((row) => (one ? has(row, one.id) : row.id === rowId));
    if (at < 0) continue;
    const row = rows[at]!;
    const found = one && row.all.find(({ id }) => id === one.id)!;
    return { row, one: found, rows, place: at, isLater: rows === later, isTime: rows === whenTime, isGone: found ? !there.has(found.id) : row.all.every(({ id }) => !there.has(id)) };
  }
  // A line of which few are left is no line any more.
  const left = one ? [] : [...now, ...whenTime, ...later].flatMap(({ all }) => all).filter(({ id }) => has(was, id));
  return { row: left.length ? { ...was, all: left } : was, one, rows: now, place, isLater: false, isTime: false, isGone: !left.length };
}

const chosen = (rows: WaitingRow[], place: number, one: Waiting | null): Choice | null => {
  const row = rows[place];
  return row ? { rowId: row.id, one, row, place } : null;
};

/** A row opens on the thing itself, and a line on its list. */
export const choiceOf = (rows: WaitingRow[], place: number): Choice | null => chosen(rows, place, rows[place]?.all.length === 1 ? rows[place].all[0]! : null);

/** What is shown when nothing was chosen. */
export const firstOf = ({ now, whenTime }: Pick<Inbox, 'now' | 'whenTime'>) => choiceOf(now, 0) ?? choiceOf(whenTime, 0);

/** The next or the previous one: first within a line, then in the list, and then in the list beside it. Null at the end. */
export function step({ row, one, rows, place, isGone, isLater, isTime }: Found, by: 1 | -1, { now, whenTime }: Pick<Inbox, 'now' | 'whenTime'>): Choice | null {
  const inLine = one && row.all.length > 1 ? row.all[row.all.findIndex(({ id }) => id === one.id) + by] : undefined;
  if (inLine) return chosen(rows, place, inLine);
  const next = choiceOf(rows, isGone && !rows.includes(row) && by === 1 ? place : place + by);
  if (next || isLater) return next;
  if (by === 1) return isTime ? null : choiceOf(whenTime, 0);
  return isTime ? choiceOf(now, now.length - 1) : null;
}

/** After `was` was dealt with: the next in its line, or else what stands where it stood. Null when nothing waits. */
export function after(was: Found, { now, whenTime }: Pick<Inbox, 'now' | 'whenTime'>): Choice | null {
  const { row, one, place, isLater, isTime } = was;
  const rows = isTime ? whenTime : now;
  if (one && row.all.length > 1) {
    const at = row.all.findIndex(({ id }) => id === one.id);
    for (const next of [...row.all.slice(at + 1), ...row.all.slice(0, at)]) {
      const where = rows.findIndex((each) => has(each, next.id));
      if (where >= 0) return chosen(rows, where, rows[where]!.all.find(({ id }) => id === next.id)!);
    }
  }
  return choiceOf(rows, isLater ? 0 : Math.min(place, rows.length - 1)) ?? firstOf({ now, whenTime });
}

/** After something was dealt with outside the Inbox: the next one of its kind, or else what is first. `before` is how the list was. */
export function nextOfKind(before: WaitingRow[], now: WaitingRow[], id: string): Choice | null {
  const kind = before.find((row) => has(row, id))?.kind;
  const all = before.filter((row) => row.kind === kind).flatMap((row) => row.all.map((one) => one.id));
  const at = all.indexOf(id);
  for (const next of [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))]) {
    const where = now.findIndex((row) => has(row, next));
    if (where >= 0) return chosen(now, where, now[where]!.all.find((one) => one.id === next)!);
  }
  return choiceOf(now, 0);
}
