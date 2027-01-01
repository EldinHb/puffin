import { isPhone } from '../theme/screen.ts';
import { inboxOf, toProblem, type Inbox, type Problem, type Waiting, type WaitingRow } from '../../protocol/index.ts';
import { engineState, loadChat, request, subscribe } from '../client.ts';
import { forgetAnswered } from '../chat/answering.ts';
import { askRows } from '../chat/asks.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { isFront, wakes } from '../lib/front.ts';
import { createStore } from '../lib/store.ts';
import { moment } from '../lib/text.ts';
import { activeTab, findTab, isInView, isTabInView, openTab, workspace } from '../panes/workspace.ts';
import { openMenu, say, showSide, showSnack, side } from '../shell/state.ts';
import { allDone, filled, isSameStretch, shownStretch } from './done.ts';
import { laterTimes, timeBack } from './later.ts';
import { after, choiceOf, find, firstOf, inPlace, nextOfKind, step, type Choice, type Found } from './places.ts';
import { nameOfStretch, type Stretch } from './stretches.ts';
import { isLine, nameOf, titleOf } from './words.ts';

// What waits for the user, as the window shows it, and what the user does with it here.

interface Shown extends Inbox {
  /** How many rows wait, for the number in the rail. */
  count: number;
  /** What waits or was put away, by id. A row can stand there for a moment longer than that. */
  there: ReadonlySet<string>;
}

export const inbox = createStore<Shown>({ now: [], whenTime: [], later: [], count: 0, there: new Set() });
export const chosen = createStore<Choice | null>(null);

const keyOf = ({ id, version }: Pick<Waiting, 'id' | 'version'>) => `${id} ${version}`;

/** When another thing came in view, or the same one changed, by the clock of `event.timeStamp`. */
let shownAt = 0;
let shownKey = '';
export const shownSince = () => shownAt;
function lookAtShown() {
  const found = foundNow();
  const key = found ? (found.one ? [found.one] : found.row.all).map(keyOf).join() : '';
  if (key !== shownKey) shownAt = performance.now();
  shownKey = key;
}

// ---- What waits ----

/** The user is in the list, so nothing in it moves. */
let isHeld = false;
export function holdInbox(held: boolean) {
  isHeld = held;
  refresh();
}

/** What the user dealt with here. It goes from the list, also when that is held. */
const done = new Set<string>();

/** They have the chat in front of them, so it is no news that it answered. */
const isSeen = ({ kind, chatId }: Waiting) => ['answer', 'failed', 'cut'].includes(kind) && isFront.get() && isInView('chat', chatId);

const isSameOne = (one: Waiting, other: Waiting | undefined) =>
  one === other || (one.id === other?.id && one.version === other.version && one.since === other.since && one.item === other.item && JSON.stringify(one.wait) === JSON.stringify(other.wait));
const isSameRow = (row: WaitingRow, other: WaitingRow) => row.id === other.id && row.all.length === other.all.length && row.all.every((one, index) => isSameOne(one, other.all[index]));
/** While an agent streams nothing changes here, and nothing is drawn again. */
const isSame = (rows: WaitingRow[], others: WaitingRow[]) => rows.length === others.length && rows.every((row, index) => isSameRow(row, others[index]!));

let timer: ReturnType<typeof setTimeout> | undefined;
/** The lines in the list. One that was there stays one, or the number would go up while the user works through it. */
let lines: ReadonlySet<string> = new Set();
const LONGEST = 60_000; // Not longer, because a timer stands still while the computer sleeps.

function refresh() {
  const state = engineState();
  const time = Date.now();
  const next = inboxOf(state, time, isSeen, lines);
  lines = new Set([...next.now, ...next.whenTime, ...next.later].filter(isLine).map(({ id }) => id));
  const before = inbox.get();
  const held = (rows: WaitingRow[], next: WaitingRow[]) => (isHeld ? inPlace(rows, next, (one) => done.has(keyOf(one))) : next);
  const now = held(before.now, next.now);
  const whenTime = held(before.whenTime, next.whenTime);
  const there = new Set([...next.now, ...next.whenTime, ...next.later].flatMap(({ all }) => all.map(({ id }) => id)));
  if (!isSame(before.now, now) || !isSame(before.whenTime, whenTime) || !isSame(before.later, next.later) || before.count !== next.now.length || there.size !== before.there.size || [...there].some((id) => !before.there.has(id)))
    inbox.set({ now, whenTime, later: next.later, count: next.now.length, there });
  lookAtShown();
  clearTimeout(timer);
  const [soonest] = [...state.later.map(({ until }) => until), ...[...next.now, ...next.later].flatMap(({ all }) => all.flatMap(({ limit }) => limit?.until ?? []))].filter((until) => until > time).sort((a, b) => a - b);
  if (soonest) timer = setTimeout(refresh, Math.min(soonest - time + 50, LONGEST));
}

/** The answers that the engine was told about. */
const told = new Set<string>();

export function seeChat(chatId: string, turnId: string) {
  if (told.has(turnId) || engineState().connection !== 'online') return;
  told.add(turnId);
  request('seeChat', { chatId, turnId }).catch(() => told.delete(turnId));
}

/** The user read an answer here and went on, so it goes from the list too. */
export function haveRead(chatId: string, one: Pick<Waiting, 'id' | 'version'>) {
  done.add(keyOf(one));
  seeChat(chatId, one.version);
}

/** Who has a chat in front of them has seen how it ended. */
function seeWhatIsShown() {
  if (!isFront.get()) return;
  for (const { chat, turns } of engineState().chats.values()) if (chat.unread && chat.unread === turns.at(-1)?.id && isInView('chat', chat.id)) seeChat(chat.id, chat.unread);
}

export function followInbox() {
  const follow = () => {
    refresh();
    seeWhatIsShown();
  };
  subscribe(follow);
  workspace.subscribe(follow);
  isFront.subscribe(follow);
  wakes.subscribe(follow);
  forgetAnswered(new Set([...engineState().chats.values()].flatMap((chat) => askRows(chat).map(({ id }) => id))));
  follow();
}

// ---- What is shown ----

export function choose(next: Choice | null) {
  shownStretch.set(null);
  chosen.set(next);
  lookAtShown();
  shownAt = performance.now();
}

/** What is chosen, as it is now. */
export function foundNow(): Found | null {
  const choice = chosen.get();
  return choice && find(inbox.get(), inbox.get().there, choice);
}

export const openRow = (rows: WaitingRow[], row: WaitingRow) => {
  choose(choiceOf(rows, rows.indexOf(row)));
  openTab('inbox', null);
};

/** What was done in this time, in the place of what waits. */
export function openStretch(stretch: Stretch) {
  choose(null);
  shownStretch.set(stretch);
  openTab('inbox', null);
}

type Place = 'list' | 'card' | null;
const list = () => document.querySelector<HTMLElement>('#side .inboxlist');
export const card = () => {
  const tab = findTab('inbox', null);
  return tab && isTabInView(tab.id) ? panelElement(tab.id) : null;
};

/** Where in the Inbox the focus is. Null when the user is somewhere else. */
export function placeNow(): Place {
  const now = document.activeElement;
  if (list()?.contains(now)) return 'list';
  return card()?.contains(now) || (now === document.body && activeTab().kind === 'inbox') ? 'card' : null;
}

/** The focus stays where it was: in the list or on the card. */
function focusPlace(place: Place) {
  if (!place) return;
  drawNow();
  const row = place === 'list' && (list()?.querySelector<HTMLElement>('[aria-current]') ?? list());
  if (row) row.focus();
  else card()?.querySelector<HTMLElement>('[data-first]')?.focus({ preventScroll: true });
}

export const focusList = () => {
  if (side.get().category !== 'inbox' || !side.get().isOpen) showSide('inbox');
  focusPlace('list');
};

export const focusCard = () => focusPlace('card');

/** In a narrow window the list lies over the card. */
export const isOverCard = () => matchMedia('(max-width: 580px)').matches;

/** From the list into the card. To its main button when that only opens something, and never to one that answers or sends. */
export function enterCard() {
  // A phone shows the card in its tab, which may not be open yet.
  if (isPhone()) openTab('inbox', null);
  else if (isOverCard()) side.set((now) => ({ ...now, isOpen: false }));
  focusPlace('card');
  const entered = document.activeElement;
  const toMain = () => {
    if (document.activeElement === entered) card()?.querySelector<HTMLElement>('[data-opens]')?.focus();
  };
  toMain();
  const chatId = foundNow()?.one?.chatId;
  if (chatId && !engineState().chats.get(chatId)?.loaded) loadChat(chatId).then(() => (drawNow(), toMain()), () => {}); // Without it the focus stays on the card.
}

/** From anywhere, at the first row. */
export function openInbox() {
  showSide('inbox');
  choose(firstOf(inbox.get()));
  const { id } = openTab('inbox', null);
  drawNow();
  const first = list()?.querySelector<HTMLElement>('.item');
  if (first) first.focus();
  else focusInside(id);
}

const saysWhere = ({ one, place, row }: Choice, count?: number) => {
  const { now, whenTime, later } = inbox.get();
  const rows = [now, whenTime, later].find((all) => all.includes(row)) ?? now;
  const line = one && isLine(row) ? `${row.all.indexOf(one) + 1} of ${row.all.length} in this line` : rows === whenTime ? 'when you have time' : `${place + 1} of ${count ?? rows.length}`;
  return `${one ? nameOf(one) : titleOf(row)}, ${line}`;
};

/** From a line to one thing in it, or with null back to the line. The button that did this is gone then. */
export function openInLine(one: Waiting | null) {
  const found = foundNow();
  if (!found) return;
  const next = { rowId: found.row.id, one, row: found.row, place: found.place };
  choose(next);
  focusPlace('card');
  say(saysWhere(next));
}

const lastRow = () => {
  const { now, whenTime } = inbox.get();
  return choiceOf(whenTime, whenTime.length - 1) ?? choiceOf(now, now.length - 1);
};

/** What was done stands below what waits, so the last of that leads to the first of this and back. */
function nextStretch(by: 1 | -1, found: Found | null): Stretch | undefined {
  const all = filled(allDone.get().done ?? [], Date.now());
  const shown = shownStretch.get();
  if (shown) return all[all.findIndex((one) => isSameStretch(one, shown)) + by];
  return by === 1 && found && !found.isGone && !found.isLater ? all[0] : undefined;
}

export function go(by: 1 | -1) {
  const found = foundNow();
  const place = placeNow();
  const next = found ? step(found, by, inbox.get()) : !shownStretch.get() ? firstOf(inbox.get()) : null;
  const stretch = next ? undefined : nextStretch(by, found);
  if (stretch) {
    openStretch(stretch);
    focusPlace(place);
    return say(nameOfStretch(stretch, Date.now()));
  }
  const row = next ?? (shownStretch.get() && by === -1 ? lastRow() : null);
  if (!row) return;
  choose(row);
  focusPlace(place);
  say(saysWhere(row));
}

// ---- What the user does with it ----

interface Dealing {
  isBusy: boolean;
  problem: Problem | null;
}
/** By what it is about. Who answers one thing can go on with the next before the first is through. */
export const dealing = createStore<Record<string, Dealing | undefined>>({});
const setDealing = (id: string, one: Dealing | undefined) => dealing.set((all) => ({ ...all, [id]: one }));

/**
 * Does something with what is shown, and then the next one is there. `said` is for a screen reader. When it goes
 * wrong, that stands below the card, or in it when `work` gives false. Who went to something else meanwhile stays there.
 */
export async function deal(work: () => Promise<unknown>, said: string, place: Place = placeNow()): Promise<boolean> {
  const was = foundNow();
  if (!was) return false;
  const id = was.one?.id ?? was.row.id;
  if (dealing.get()[id]?.isBusy) return false; // The card says that it is busy.
  const choice = chosen.get();
  setDealing(id, { isBusy: true, problem: null });
  try {
    const isDone = (await work()) !== false;
    setDealing(id, undefined);
    if (!isDone) return false;
  } catch (error) {
    const problem = toProblem(error);
    setDealing(id, { isBusy: false, problem });
    // Its card goes, and what would stand below it with it.
    if (problem.code === 'already-answered') showSnack([problem.message, problem.fix].filter(Boolean).join(' '));
    return false;
  }
  for (const one of was.one ? [was.one] : was.row.all) done.add(keyOf(one));
  refresh();
  if (chosen.get() !== choice) return true;
  const next = after(was, inbox.get());
  choose(next);
  focusPlace(place);
  say(`${said}. ${next ? `Next: ${saysWhere(next)}` : 'Nothing waits for you any more'}`);
  return true;
}

/** Shows the next one after something was dealt with in a tab of its own. The focus goes to its card, never to a button. */
export function openNext(before: WaitingRow[], id: string, said: string) {
  const one = before.flatMap(({ all }) => all).find((one) => one.id === id);
  if (one) done.add(keyOf(one));
  refresh();
  const now = inbox.get().now.filter(({ all }) => all.some((one) => one.id !== id));
  const next = nextOfKind(before, now, id);
  choose(next);
  openTab('inbox', null);
  focusPlace('card');
  say(`${said}. ${next ? `Next: ${saysWhere(next, now.length)}` : 'Nothing waits for you any more'}`);
}

const putLater = (all: Waiting[], until: number | null) => request('putLater', { all: all.map(({ id, version }) => ({ id, version })), until });

/** The choices of Later, at the button. */
export function openLater(anchor: HTMLElement) {
  const found = foundNow();
  if (!found || found.isGone || found.isLater) return;
  const place = placeNow();
  const all = found.one ? [found.one] : found.row.all;
  const name = found.one ? nameOf(found.one) : titleOf(found.row);
  const choice = (text: string, until: number) => ({
    text,
    sub: timeBack(until),
    run: () =>
      void deal(() => putLater(all, until), `Comes back ${moment(until, 'long')}`, place).then((isDone) => {
        if (!isDone) return;
        showSnack(`Comes back ${moment(until, 'long')}`, {
          name: `Bring back “${name}” in the Inbox`,
          run: () => void putLater(all, null).catch((error: unknown) => showSnack(toProblem(error).message)),
        });
      }),
  });
  openMenu(anchor, 'Later', [
    ...(all.some(({ agentWaits }) => agentWaits) ? [{ head: 'The agent waits until you answer' }] : []),
    ...laterTimes(Date.now(), engineState().summary).map(({ text, until }) => choice(text, until)),
  ]);
}

/** It counts again, and stays in view. */
export async function backInList() {
  const found = foundNow();
  if (!found) return;
  try {
    await putLater(found.one ? [found.one] : found.row.all, null);
    say('Back in the list');
    focusPlace('card');
  } catch (error) {
    setDealing(found.one?.id ?? found.row.id, { isBusy: false, problem: toProblem(error) });
  }
}
