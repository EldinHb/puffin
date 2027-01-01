import { useLayoutEffect, useRef, type FocusEvent } from 'react';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { WorkingMark } from '../components/Mark.tsx';
import { arrived } from '../lib/arrivals.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { cardId, useChatPulls } from '../plugins/git/LivePull.tsx';
import { studioOf } from '../studio/studio.ts';
import { Tasks } from '../team/AtWork.tsx';
import { useMade } from '../team/follow.ts';
import { goingOn, goOn, goToAsk, leaveStopped } from './actions.ts';
import { askRows, outOfView, type Out } from './asks.ts';
import { dealings } from './results.ts';
import { heldLine, inStands, lineOf, NO_WORK, openResultOf, pullLineOf, seenOf, teamOpen, unfoldTeam, workOf, type Line, type Unfolded } from './stands.ts';

const NOWHERE: Out = {};

/** How the work of a chat stands, above its reply box, while what says so in the chat is not on screen. Never goes while the focus is in it, as long as it is about something. */
export function Stands({ tabId, chatId, toEnd }: { tabId: string; chatId: string; toEnd: () => void }) {
  const resultId = useEngine((state) => openResultOf(state.chats.get(chatId))?.id);
  const dealing = useStore(dealings, (all) => (resultId ? all[resultId] : undefined));
  const work = useMade((state) => {
    const chat = state.chats.get(chatId);
    return chat ? workOf(chat, studioOf(chatId, state) !== undefined, Boolean(dealing?.problem)) : NO_WORK;
  });
  const out = useStore(outOfView, (all) => all[chatId] ?? NOWHERE);
  const held = useStore(inStands, (now) => (now?.chatId === chatId ? now : undefined));
  const isOff = (place: string) => place in out;
  const doing = dealing?.name ?? null;
  const chat = useEngine((state) => state.chats.get(chatId));
  const { cards, done } = useChatPulls(chat);
  const ofPulls = (off: (place: string) => boolean) => pullLineOf(cards, done, off, cardId, `${chatId}-work-done`);
  // The line about the other work goes first, so there is never more than one.
  const line = held ? (heldLine(work, held.seen, doing) ?? ofPulls((place) => !held.seen.includes(place)) ?? ofPulls(() => true)) : (lineOf(work, isOff, doing) ?? ofPulls(isOff));
  const hold = () => {
    if (inStands.get()?.chatId !== chatId) inStands.set({ chatId, seen: seenOf(work, isOff) });
  };
  return line ? <Strip tabId={tabId} chatId={chatId} line={line} isBelow={out[line.place] === 'down'} onHold={hold} toEnd={toEnd} /> : null;
}

function Strip({ tabId, chatId, line, isBelow, onHold, toEnd }: { tabId: string; chatId: string; line: Line; isBelow: boolean; onHold: () => void; toEnd: () => void }) {
  const { icon, look, aside, title, words, place, goOn: way, team } = line;
  const isOpen = useStore(teamOpen, (all) => all.includes(chatId)) && team !== undefined;
  const isOnItsWay = useStore(goingOn, (all) => all.includes(chatId)) || undefined;
  const strip = useRef<HTMLElement>(null);
  const row = useRef<HTMLDivElement>(null);

  // A click that was meant for what stood there before does nothing to a Continue that comes into a line that was there already.
  const before = useRef<{ label: string | undefined }>(null);
  useLayoutEffect(() => {
    const was = before.current;
    before.current = { label: way?.label };
    if (!was || !way || was.label === way.label) return;
    row.current!.dataset.answers = '';
    arrived(row.current!);
  }, [way]);

  // In a low pane the open list leaves the chat no room, so what newly waits for the user would not be seen: the list folds.
  const waiting = useMade((state) => {
    const chat = state.chats.get(chatId);
    return chat ? askRows(chat).flatMap((ask) => (ask.isNeeded ? [ask.id] : [])) : [];
  });
  const known = useRef<string[]>([]);
  useLayoutEffect(() => {
    const had = known.current;
    known.current = waiting;
    if (isOpen && waiting.some((id) => !had.includes(id)) && leavesNoRoom(strip.current!)) unfoldTeam(chatId, false);
  }, [chatId, isOpen, waiting]);

  // What had the focus can go while the line stays, and the line can go as a whole.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const had = focused.current;
    if (!had) return;
    // In a low pane a question takes the place of the line.
    if (!strip.current!.checkVisibility() && (strip.current!.contains(document.activeElement) || document.activeElement === document.body)) {
      focused.current = null;
      inStands.set(null);
      focusInside(tabId);
      return;
    }
    if (had.isConnected) return;
    focused.current = null;
    if (document.activeElement !== document.body) return;
    // A row of the team went with its task, or the whole list with the team: the line is still there.
    if (had.matches('.task, .standbody button')) strip.current!.querySelector<HTMLElement>('.askline')!.focus();
    else focusInside(tabId);
  });
  useLayoutEffect(() => {
    const own = strip.current;
    return () => {
      if (!own?.contains(document.activeElement)) return;
      inStands.set(null);
      queueMicrotask(() => document.activeElement === document.body && focusInside(tabId));
    };
  }, [tabId]);
  const onBlur = ({ relatedTarget, currentTarget }: FocusEvent) => {
    // Another window can have the focus for a while. It is still in here then.
    if (!currentTarget.contains(relatedTarget) && !currentTarget.contains(document.activeElement)) inStands.set(null);
  };
  const show = () => {
    inStands.set(null); // The line goes before the focus does.
    goToAsk(chatId, place);
  };
  const toggle = () => {
    unfoldTeam(chatId, !isOpen);
    drawNow();
    const body = strip.current!.querySelector('.standbody');
    if (body) enter(body, 'open');
  };
  const showTeam = () => {
    // Without room for the chat there is nothing to go to.
    if (leavesNoRoom(strip.current!)) {
      unfoldTeam(chatId, false);
      drawNow();
    }
    show();
  };

  return (
    <section
      ref={strip}
      className={cx('stands', isOpen && 'open')}
      aria-label="Work of this chat"
      onFocus={({ target }) => {
        focused.current = target;
        onHold();
      }}
      onBlur={onBlur}
    >
      <div ref={row} className="standline">
        <button type="button" className="askline" aria-expanded={team ? isOpen : undefined} onClick={team ? toggle : show}>
          <LineIcon icon={icon} look={look} />
          <span className="t">
            <b>{title}</b> <bdi>{words}</bdi>
          </span>
          {aside && <small className="dim">{aside}</small>}
          {team ? (
            <Icon name="keyboard_arrow_down" className={isOpen ? undefined : 'up'} />
          ) : (
            <>
              <Icon name={isBelow ? 'arrow_downward' : 'arrow_upward'} />
              <span className="sr">Show in the chat</span>
            </>
          )}
        </button>
        {way && (
          <button type="button" className="tonal" aria-label={way.label} aria-disabled={isOnItsWay} onClick={() => void goOn(chatId, toEnd)}>
            Continue
          </button>
        )}
        {way?.turnId && (
          <button type="button" className="icon" aria-label="Leave it stopped" data-tip="Leave it stopped" aria-disabled={isOnItsWay} onClick={() => void leaveStopped(chatId, way.turnId!)}>
            <Icon name="close" />
          </button>
        )}
      </div>
      {isOpen && <TeamList chatId={chatId} team={team} onShow={showTeam} />}
    </section>
  );
}

const leavesNoRoom = (strip: Element) => strip.closest('.chat')!.querySelector('.scroll')!.clientHeight < 120;

/** Who is at something now. The rest is on the card. */
function TeamList({ chatId, team: { rows, done, toCome }, onShow }: { chatId: string; team: Unfolded; onShow: () => void }) {
  return (
    <div className="standbody">
      {rows.length > 0 && <Tasks chatId={chatId} rows={rows} hasTips />}
      <div className="row">
        <span className="dim">{[done > 0 && `${done} done`, toCome > 0 && `${toCome} still to come`].filter(Boolean).join(', ')}</span>
        <button type="button" className="text" onClick={onShow}>
          Show the whole team
        </button>
      </div>
    </div>
  );
}

function LineIcon({ icon, look }: { icon: Line['icon']; look: Line['look'] }) {
  if (look !== undefined && icon !== 'working') return <Icon name={icon as IconName} filled={look === 'good'} className={look} />;
  if (icon === 'working') return <WorkingMark />;
  if (icon === 'ready') return <Icon name="check_circle" filled className="good" />;
  if (icon === 'bad') return <Icon name="error" className="bad" />;
  if (icon === 'groups') return <Icon name="groups" />;
  return <Icon name={icon === 'stopped' ? 'pause_circle' : icon === 'waits' ? 'difference' : icon} />;
}

/** From the pane keys: the line, or what it stands for when that is on screen. Neither accepts nor continues anything. */
export function openWork(tabId: string, chatId: string, place: string) {
  const line = panelElement(tabId)?.querySelector<HTMLElement>('.stands .askline');
  // Where there is room for one line only, a question takes the place of this one, and a hidden button takes no focus.
  if (line?.checkVisibility()) line.focus();
  else goToAsk(chatId, place);
}
