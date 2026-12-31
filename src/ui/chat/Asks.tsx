import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';
import { type ChatState, type KeptInView } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { iconOf, nameOfItem } from '../inbox/words.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { isTabInView } from '../panes/workspace.ts';
import { WatchCard } from '../plugins/git/WatchCards.tsx';
import { say } from '../shell/state.ts';
import { attempt, goToAsk, keepInView, sendReply } from './actions.ts';
import { AnsweringContext, useTyped, type Answering } from './answering.ts';
import { Approval, Limit, Question } from './Ask.tsx';
import { Gist } from './Exact.tsx';
import { askRows, inAsks, isElsewhere, outOfView, unfold, unfolded, type AskRow, type Out } from './asks.ts';
import { askerOf } from '../team/members.ts';

const NOWHERE: Out = {};
const answering: Answering = { isInbox: false, hasKeys: true, give: async (chatId, work) => void (await attempt(chatId, work)) };

const textOf = ({ item, kept }: AskRow) => (kept ? kept.text : item.kind === 'approval' ? item.title : nameOfItem(item));
const labelOf = ({ isNeeded, kept }: AskRow) => (kept ? 'Kept' : isNeeded ? 'Needs you' : 'Question');

/** What the chat asks, above its reply box. It is there while the card itself is not on screen, and never goes while the focus is in it. */
export function Asks({ tabId, chat }: { tabId: string; chat: ChatState }) {
  const chatId = chat.chat.id;
  const rows = askRows(chat);
  const out = useStore(outOfView, (all) => all[chatId] ?? NOWHERE);
  const isHeld = useStore(inAsks, (id) => id === chatId);
  const first = rows.find(({ id }) => id in out) ?? (isHeld ? rows[0] : undefined);
  useNews(tabId, chat, rows, first !== undefined);
  return first ? <Strip tabId={tabId} chat={chat} rows={rows} first={first} out={out} /> : null;
}

/** A screen reader hears a new question once, when the user is with this chat. And a new one is a line: only the user makes that a card. */
function useNews(tabId: string, { chat: { id: chatId }, loaded }: ChatState, rows: AskRow[], isShown: boolean) {
  const known = useRef<Set<string> | null>(null);
  useEffect(() => {
    const isNew = ({ id, kept }: AskRow) => !kept && !known.current?.has(id);
    const news = known.current ? rows.filter(isNew) : [];
    if (loaded && unfolded.get().includes(chatId) && (!rows.length || (news.length > 0 && !isShown))) unfold(chatId, false);
    if (news.length && isTabInView(tabId)) say(news.map((row) => `${labelOf(row)}: ${textOf(row)}`).join('. '));
    known.current = new Set([...(known.current ?? []), ...rows.map(({ id }) => id)]);
  }, [tabId, chatId, loaded, rows, isShown]);
}

function Strip({ tabId, chat, rows, first, out }: { tabId: string; chat: ChatState; rows: AskRow[]; first: AskRow; out: Out }) {
  const chatId = chat.chat.id;
  const isOpen = useStore(unfolded, (all) => all.includes(chatId));
  const [chosen, setChosen] = useState({ id: first.id, place: rows.indexOf(first) });
  // A new question does not take the place of the one that is open. After an answer the next one is there.
  const at = rows.findIndex(({ id }) => id === chosen.id);
  const place = at < 0 ? Math.min(chosen.place, rows.length - 1) : at;
  const row = isOpen ? rows[place]! : first;
  if (isOpen && (row.id !== chosen.id || place !== chosen.place)) setChosen({ id: row.id, place });

  const strip = useRef<HTMLElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The card that had the focus is gone, and this one took its place.
    if (inAsks.get() === chatId && document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  }, [chatId, row.id]);
  useLayoutEffect(() => {
    const own = strip.current;
    return () => {
      if (!own?.contains(document.activeElement)) return;
      inAsks.set(null);
      queueMicrotask(() => document.activeElement === document.body && focusInside(tabId));
    };
  }, [tabId]);
  const onBlur = ({ relatedTarget, currentTarget }: FocusEvent) => {
    // Another window can have the focus for a while. It is still in here then.
    if (!currentTarget.contains(relatedTarget) && !currentTarget.contains(document.activeElement)) inAsks.set(null);
  };
  const step = (by: 1 | -1) => {
    const next = (place + by + rows.length) % rows.length;
    setChosen({ id: rows[next]!.id, place: next });
    say(`${labelOf(rows[next]!)}: ${textOf(rows[next]!)}, ${next + 1} of ${rows.length}`);
  };
  const show = () => {
    inAsks.set(null); // The button goes away before the focus does.
    unfold(chatId, false);
    goToAsk(chatId, row.id);
  };

  return (
    <section ref={strip} className={cx('asks', isOpen && 'open', row.isNeeded && 'needed')} aria-label="Open questions" onFocus={() => inAsks.set(chatId)} onBlur={onBlur}>
      {isOpen ? (
        <>
          <div className="askbar">
            {rows.length > 1 && (
              <>
                <span>
                  {place + 1} of {rows.length}
                </span>
                <button type="button" className="icon" aria-label="Previous question" data-tip="Previous" onClick={() => step(-1)}>
                  <Icon name="arrow_upward" />
                </button>
                <button type="button" className="icon" aria-label="Next question" data-tip="Next" onClick={() => step(1)}>
                  <Icon name="arrow_downward" />
                </button>
              </>
            )}
            <span className="grow" />
            <button type="button" className="text" onClick={show}>
              Show in the chat
            </button>
            <button type="button" className="icon" aria-label="Make it one line" data-tip="Make it one line (Escape)" onClick={() => foldAsks(tabId, chatId)}>
              <Icon name="keyboard_arrow_down" />
            </button>
          </div>
          <div ref={card} className="askcard" tabIndex={-1} role="group" aria-label={textOf(row)}>
            <AnsweringContext value={answering}>
              <AskCard key={row.id} chat={chat} row={row} onShow={show} />
            </AnsweringContext>
          </div>
        </>
      ) : (
        <button type="button" className="askline" aria-expanded={isElsewhere(row) ? undefined : false} onClick={() => (isElsewhere(row) ? show() : openCard(tabId, chatId))}>
          <Icon name={row.kept ? 'keep' : iconOf({ kind: row.item.kind, item: row.item })} />
          <span className="t">
            <b>{labelOf(row)}:</b> {!row.kept && row.item.kind === 'approval' ? <Gist item={row.item} /> : <bdi>{textOf(row)}</bdi>}
          </span>
          {rows.length > 1 && <small>{rows.length} open</small>}
          <Icon name={isElsewhere(row) ? (out[row.id] === 'down' ? 'arrow_downward' : 'arrow_upward') : 'keyboard_arrow_down'} className={isElsewhere(row) ? undefined : 'up'} />
        </button>
      )}
    </section>
  );
}

function AskCard({ chat, row: { item, kept }, onShow }: { chat: ChatState; row: AskRow; onShow: () => void }) {
  if (kept) return <KeptCard chatId={chat.chat.id} kept={kept} />;
  switch (item.kind) {
    case 'question':
      return <Question item={item} unanswered="" />;
    case 'approval':
      return <Approval item={item} unanswered="" from={askerOf(chat, item)} />;
    case 'limit':
      return <Limit item={item} />;
    case 'watch':
      return <WatchCard item={item} />;
    default:
      return (
        <section className="card" aria-label={nameOfItem(item)}>
          <h3>
            <Icon name="help" />
            {nameOfItem(item)}
          </h3>
          <div className="row">
            <button type="button" className="filled" data-opens onClick={onShow}>
              Look at it in the chat
            </button>
          </div>
        </section>
      );
  }
}

/** A note of the user: what an agent wrote and they want to reply to later. */
function KeptCard({ chatId, kept: { itemId, text: words } }: { chatId: string; kept: KeptInView }) {
  const [text, setText] = useTyped(itemId);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    setText('');
    if (!(await sendReply(chatId, text.trim(), itemId))) setText(text);
  };
  return (
    <section className="card calm" aria-label="Kept in view">
      <h3>
        <Icon name="keep" />
        You keep this in view
      </h3>
      <p>{words}</p>
      <form onSubmit={(event) => void submit(event)}>
        <input className="input" data-letter="R" aria-keyshortcuts="R" aria-label="Reply to this" placeholder="Reply to this" value={text} onChange={(event) => setText(event.target.value)} />
        <button className="filled" disabled={!text.trim()}>
          Send
        </button>
      </form>
      <div className="row fine">
        <button type="button" className="text" onClick={() => void keepInView(chatId, itemId, null)}>
          Take it away
        </button>
      </div>
    </section>
  );
}

/** Opens the card, with the focus on the card itself: a second Enter answers nothing. */
function openCard(tabId: string, chatId: string) {
  inAsks.set(chatId);
  unfold(chatId, true);
  drawNow();
  const card = panelElement(tabId)?.querySelector<HTMLElement>('.askcard');
  if (!card) return;
  card.focus({ preventScroll: true });
  enter(card, 'open');
}

/** From the pane keys, also when what it asks is on screen. */
export function openAsks(tabId: string, chat: ChatState) {
  const rows = askRows(chat);
  const [only] = rows;
  if (only && rows.every(isElsewhere)) goToAsk(chat.chat.id, only.id);
  else openCard(tabId, chat.chat.id);
}

export function foldAsks(tabId: string, chatId: string) {
  inAsks.set(null);
  unfold(chatId, false);
  focusInside(tabId);
}
