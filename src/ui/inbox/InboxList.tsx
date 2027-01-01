import { isPhone } from '../theme/screen.ts';
import { useEffect, type FocusEvent } from 'react';
import type { WaitingRow } from '../../protocol/index.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { createStore, useStore } from '../lib/store.ts';
import { useNow } from '../lib/useNow.ts';
import { cx } from '../lib/text.ts';
import { SideScroll, useIsShown } from '../shell/Sidebar.tsx';
import { allDone, filled, isSameStretch, shownStretch, wantDone } from './done.ts';
import { chosen, enterCard, holdInbox, inbox, isOverCard, openRow, openStretch } from './inbox.ts';
import { timeBack } from './later.ts';
import { doneIn, nameOfStretch, wereDone, type Stretch } from './stretches.ts';
import { iconOf, placeOf, shortWait, titleOf } from './words.ts';
import { useMergeTitle } from '../plugins/git/MergeCard.tsx';

const isLaterOpen = createStore(false);

/** The list of the Inbox. A row shows the thing in the working area. */
export function InboxList() {
  const { now, whenTime, later } = useStore(inbox);
  const isOpen = useStore(isLaterOpen);
  useEffect(() => () => holdInbox(false), []);
  const hold = ({ type, relatedTarget, currentTarget }: FocusEvent<HTMLElement>) => {
    if (type === 'focus') holdInbox(true);
    else if (!currentTarget.contains(relatedTarget)) holdInbox(false);
  };
  return (
    <>
      <div className="sidehead">
        <h2>Inbox</h2>
      </div>
      <SideScroll category="inbox">
        <div className="inboxlist" tabIndex={-1} onFocus={hold} onBlur={hold}>
          <section aria-label="Needs you">
            <h3>Needs you</h3>
            {now.map((row) => (
              <Row key={row.id} row={row} rows={now} />
            ))}
            {!now.length && <p className="dim pad">Nothing waits for you.</p>}
          </section>
          {whenTime.length > 0 && (
            <section aria-label="When you have time">
              <h3>When you have time</h3>
              {whenTime.map((row) => (
                <Row key={row.id} row={row} rows={whenTime} />
              ))}
            </section>
          )}
          {later.length > 0 && (
            <section aria-label="Later">
              <h3>
                <button type="button" aria-expanded={isOpen} onClick={() => isLaterOpen.set(!isOpen)}>
                  <Icon name="chevron_right" />
                  <span>Later</span>
                  <small>{later.length}</small>
                </button>
              </h3>
              {isOpen && later.map((row) => <Row key={row.id} row={row} rows={later} isLater />)}
            </section>
          )}
          <Information />
        </div>
      </SideScroll>
    </>
  );
}

/** What was done, one row for each stretch between two summaries. It has no number, because nothing in it waits. */
function Information() {
  const now = useNow();
  const { done, problem } = useStore(allDone);
  useEngine((state) => state.summary); // It says where the stretches begin.
  useEffect(wantDone, []);
  const all = filled(done ?? [], now);
  if (!all.length && !problem) return null;
  return (
    <section aria-label="For your information">
      <h3>For your information</h3>
      {all.map((stretch) => (
        <StretchRow key={`${stretch.since} ${stretch.until}`} stretch={stretch} count={doneIn(done!, stretch).length} now={now} />
      ))}
      {problem && (
        <p className="dim pad">
          What was done cannot be read now.{' '}
          <button type="button" className="link" onClick={wantDone}>
            Try again
          </button>
        </p>
      )}
    </section>
  );
}

function StretchRow({ stretch, count, now }: { stretch: Stretch; count: number; now: number }) {
  const isInTab = useIsShown('inbox', null);
  const isChosen = useStore(shownStretch, (shown) => isSameStretch(stretch, shown));
  const isShown = isInTab && isChosen;
  return (
    <button
      type="button"
      className={cx('item inrow', isShown && 'cur')}
      aria-current={isShown || undefined}
      onClick={({ detail }) => {
        openStretch(stretch);
        if (!detail || isPhone() || isOverCard()) enterCard();
      }}
    >
      <Icon name="history" />
      <span className="t">
        <b>{nameOfStretch(stretch, now)}</b>
        <small className="sub">{wereDone(count)}</small>
      </span>
    </button>
  );
}

function Row({ row, rows, isLater = false }: { row: WaitingRow; rows: WaitingRow[]; isLater?: boolean }) {
  const now = useNow();
  const isInTab = useIsShown('inbox', null);
  const isChosen = useStore(chosen, (choice) => choice !== null && (choice.one ? row.all.some(({ id }) => id === choice.one!.id) : choice.rowId === row.id));
  // A title can change, also of a chat.
  const title = useEngine(() => titleOf(row));
  const place = useEngine(() => placeOf(row));
  const { item } = row.all[0]!;
  const shownTitle = useMergeTitle(item?.kind === 'watch' && item.why === 'ready' ? item.source.url : null, title);
  const until = useEngine((state) => (isLater ? Math.min(...state.later.filter(({ id }) => row.all.some((one) => one.id === id)).map((one) => one.until)) : 0));
  const isShown = isInTab && isChosen;
  return (
    <button
      type="button"
      className={cx('item inrow', isShown && 'cur')}
      aria-current={isShown || undefined}
      onClick={({ detail }) => {
        openRow(rows, row);
        if (!detail || isPhone() || isOverCard()) enterCard(); // Enter, or a click where the list would lie over the card.
      }}
    >
      <Icon name={iconOf(row.all[0]!)} />
      <span className="t">
        <b>
          <bdi>{shownTitle}</bdi>
        </b>
        <small className="sub">
          <bdi>{place}</bdi>
          <time>{isLater && Number.isFinite(until) ? timeBack(until) : shortWait(row.since, now)}</time>
        </small>
      </span>
    </button>
  );
}
