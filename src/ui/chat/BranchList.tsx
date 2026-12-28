import { useEffect, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react';
import { visible, type Chat, type ChatState } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { Words } from '../components/Words.tsx';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { inWords } from '../lib/problems.ts';
import { createStore, useStore } from '../lib/store.ts';
import { cx, dayAndTime, listed } from '../lib/text.ts';
import { openPull } from '../plugins/git/github.ts';
import { BranchName } from './BranchName.tsx';
import { isOver, isTrouble, mainOf, mostAbout, pullsShort, usable, type BranchRow, type Pull } from './branch-words.ts';
import { goOnWith, moving, whyNot, type Refusal } from './branches.ts';
import { showSnack } from '../shell/state.ts';
import { goToName, openBranches } from './open-branches.ts';
import { nameOf } from './repositories.ts';
import { useBranchesOf, whyFixed, type BranchesOfChat } from './useBranchesOf.ts';

// Where the next message goes: a chip at the message box, and its list. Only here a click on a branch goes on with it.

/** The tab whose list is open, and why the last choice in it could not be. */
const list = createStore<{ tabId: string; refusal: Refusal | null } | null>(null);
const useIsOpen = (tabId: string) => useStore(list, (one) => one?.tabId === tabId);

/** Letters of a name that always have room, and with them its end. */
const LEAST = 11;
/** Letters of a name that fit beside all the rest in a wide window. */
const FITS = 24;
const NEW = (from: string) => `New branch, from ${from}`;

export function openBranchList(tabId: string) {
  list.set({ tabId, refusal: null });
  drawNow();
  const row = panelElement(tabId)?.querySelector<HTMLElement>('.branchpop .pick[aria-current]');
  row?.focus({ preventScroll: true });
}

function closeList(tabId: string, focusesChip: boolean) {
  if (list.get()?.tabId !== tabId) return;
  list.set(null);
  if (focusesChip) focusChip(tabId);
}

function focusChip(tabId: string) {
  drawNow();
  const chip = panelElement(tabId)?.querySelector<HTMLElement>('.branchchip');
  if (chip) chip.focus({ preventScroll: true });
  else focusInside(tabId);
}

/** From the first branch of the chat on. */
export function BranchChip({ tabId, chat }: { tabId: string; chat: Chat }) {
  const { rows, separateFrom } = useBranchesOf(chat, false);
  const isOpen = useIsOpen(tabId);
  if (!rows.length) return null;
  const now = rows.filter(({ isCurrent }) => isCurrent);
  const first = now[0];
  const main = first && mainOf(first);
  const isWrong = main !== undefined && (isTrouble(main) || isOver(main));
  const about = !first || isWrong ? '' : main!.toPush ? 'not pushed yet' : pullsShort(first.all.map(({ pull }) => pull));
  const goesOn = first ? listed(now.map(({ name }) => visible(name))) : `a new branch from ${separateFrom}`;
  const why = main && (mostAbout(main) ?? about);
  return (
    <button
      type="button"
      className={cx('chip branchchip', (first?.name.length ?? 0) > FITS && 'long')}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={`Your next message goes on with ${goesOn}${why ? `. ${why}` : ''}`}
      data-tip={`Your next message goes on with ${goesOn}${why ? `. ${why}` : ''}`}
      onClick={() => (isOpen ? closeList(tabId, true) : openBranchList(tabId))}
    >
      <Icon name={isWrong ? 'error' : 'call_split'} className={isWrong ? 'trouble' : undefined} />
      <span className="bname" style={{ minWidth: `${Math.min(first?.name.length ?? LEAST, LEAST) * 0.46}em` }}>{first ? <BranchName name={first.name} hasTip={false} /> : NEW(separateFrom!)}</span>
      {now.length > 1 && <span className="more">+{now.length - 1}</span>}
      {about && <span className="prnow">{about}</span>}
      <Icon name="keyboard_arrow_down" />
    </button>
  );
}

export function BranchList({ tabId, chat }: { tabId: string; chat: ChatState }) {
  return useIsOpen(tabId) ? <OpenList tabId={tabId} chat={chat} /> : null;
}

function OpenList({ tabId, chat: state }: { tabId: string; chat: ChatState }) {
  const { chat } = state;
  const branches = useBranchesOf(chat, true);
  const refusal = useStore(list, (one) => one?.refusal ?? null);
  const isMoving = useStore(moving, (all) => all.includes(chat.id));
  const box = useRef<HTMLElement>(null);
  const { rows, separateFrom } = branches;
  const hasRows = rows.length > 0;
  const hasMore = chat.repositories.length > 1;
  const fixed = whyFixed(state);
  const can = usable(rows);
  const finished = rows.length - can.length;
  const from = defaultOf(rows);

  useLayoutEffect(() => enter(box.current!, 'open'), []);
  useEffect(() => {
    const onPress = ({ target }: Event) => target instanceof Element && !box.current?.contains(target) && !target.closest('.branchchip') && closeList(tabId, false);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      closeList(tabId, false); // The tab or the chat went away.
    };
  }, [tabId]);
  useEffect(() => {
    if (!hasRows) closeList(tabId, false);
  }, [tabId, hasRows]);

  const pick = async (name: string | null, isCurrent: boolean) => {
    if (isCurrent) return closeList(tabId, true);
    if (fixed || isMoving) return;
    const refused = await goOnWith(chat.id, name);
    if (list.get()?.tabId !== tabId) return refused ? showSnack(whyNot(refused).message) : undefined;
    // The row can be gone already, and then the user can be typing.
    const { activeElement } = document;
    if (!refused) return closeList(tabId, activeElement === document.body || !!box.current?.contains(activeElement));
    list.set({ tabId, refusal: refused });
    drawNow();
    box.current?.querySelector<HTMLElement>('[data-refusal]')?.focus({ preventScroll: true });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      return closeList(tabId, true);
    }
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const picks = [...event.currentTarget.querySelectorAll<HTMLElement>('.pick')];
    if (!by || !picks.length) return;
    event.preventDefault();
    const at = picks.findIndex((one) => one.parentElement!.contains(event.target as Node));
    picks[(at + by + picks.length) % picks.length]!.focus();
  };
  const onBlur = ({ relatedTarget, currentTarget }: FocusEvent<HTMLElement>) => {
    if (relatedTarget instanceof Element && !currentTarget.contains(relatedTarget) && !relatedTarget.closest('.branchchip')) closeList(tabId, false);
  };
  const stay = () => {
    list.set({ tabId, refusal: null });
    drawNow();
    box.current?.querySelector<HTMLElement>('.pick[aria-current]')?.focus({ preventScroll: true });
  };
  const isOff = fixed !== null || isMoving || undefined;

  return (
    <section ref={box} className="branchpop" role="dialog" aria-label="Your next message goes on with" onKeyDown={onKeyDown} onBlur={onBlur}>
      {refusal?.buildsOn.length ? (
        <Refused chat={state} buildsOn={refusal.buildsOn} onStay={stay} onLeave={() => closeList(tabId, false)} />
      ) : (
        <>
          <h3>Your next message goes on with</h3>
          <About branches={branches} fixed={fixed} />
          {refusal?.problem && (
            <div className="bnote" role="alert" data-refusal tabIndex={-1}>
              <Icon name="error" className="trouble" />
              <span>
                <Words text={inWords(refusal.problem)} />
              </span>
            </div>
          )}
          {separateFrom && (
            <Row icon="check_circle" isCurrent name={NEW(separateFrom)} says="Goes on here · You name it when you accept" onPick={() => void pick(null, true)} />
          )}
          {can.map((row) => (
            <Row key={row.name} icon={row.isCurrent ? 'check_circle' : 'call_split'} isCurrent={row.isCurrent} isOff={isOff} name={visible(row.name)} says={saysOf(row, hasMore)} onPick={() => void pick(row.name, row.isCurrent)}>
              {row.all.some(({ pull }) => pull) && row.all.map(({ repositoryId, pull }) => pull && <PullButton key={repositoryId} pull={pull} of={hasMore ? nameOf(repositoryId) : null} onOpen={() => closeList(tabId, false)} />)}
            </Row>
          ))}
          {!separateFrom && <Row icon="add" isOff={isOff} name="Start something separate" says={`A new branch from ${from}, without the work above`} onPick={() => void pick(null, false)} />}
          {hasOpenResult(state) && <p className="bnote plain">The result that you have not accepted yet goes along, and its tests run again.</p>}
          <div className="allof">
            <Row
              icon="account_tree"
              name="Branches of this chat"
              says={`What changed, and all you can do with them${finished ? `. ${finished} more ${finished === 1 ? 'is' : 'are'} finished` : ''}`}
              onPick={() => {
                closeList(tabId, false);
                openBranches(chat.id);
              }}
            />
          </div>
        </>
      )}
    </section>
  );
}

export const defaultOf = (rows: BranchRow[]) => visible(rows.flatMap(({ all }) => all.flatMap(({ base }) => base ?? [])).find((base) => !rows.some(({ name }) => name === base)) ?? 'the default branch');

/** Work that is not accepted yet goes along to another branch. */
const hasOpenResult = ({ items }: ChatState) => {
  const last = items.findLast((item) => item.kind === 'result');
  return last?.state === 'open' || last?.state === 'partly-accepted';
};

function saysOf(row: BranchRow, hasMore: boolean): string {
  const main = mainOf(row);
  const count = row.all.length;
  const where = hasMore && (count === 1 ? `Only in ${nameOf(row.all[0]!.repositoryId)}` : count === 2 ? 'In both repositories' : `In ${count} repositories`);
  return [row.isCurrent && 'Goes on here', where, mostAbout(main)].filter(Boolean).join(' · ') || (main.last?.title ?? '');
}

function Row({ icon, name, says, isCurrent, isOff, onPick, children }: { icon: 'check_circle' | 'call_split' | 'add' | 'account_tree'; name: string; says: string; isCurrent?: boolean; isOff?: true | undefined; onPick: () => void; children?: ReactNode }) {
  return (
    <div className={cx('pickrow', isCurrent && 'is-now')}>
      <button type="button" className="pick" aria-current={isCurrent || undefined} aria-disabled={isCurrent ? undefined : isOff} onClick={onPick}>
        <Icon name={icon} filled={isCurrent} className={isCurrent ? 'nowmark' : undefined} />
        <span>
          <b>{name}</b>
          {says && <small>{says}</small>}
        </span>
      </button>
      {children && <span className="pulls">{children}</span>}
    </div>
  );
}

function PullButton({ pull, of, onOpen }: { pull: Pull; of: string | null; onOpen: () => void }) {
  const state = pull.state === 'unknown' ? '' : pull.state;
  const open = () => {
    onOpen();
    focusInside(openPull(pull).id);
  };
  return (
    <button type="button" className="text pullbtn" aria-label={`Open pull request ${pull.number}${of ? ` in ${of}` : ''}${state && `, ${state}`}`} onClick={open}>
      <Icon name="merge" />
      {of ? `#${pull.number} ${state}` : `Pull request ${pull.number}${state && `, ${state}`}`}
    </button>
  );
}

/** Why the state of the pull requests can be from before, and why no other branch can be chosen. */
export function About({ branches: { problem, seenAt }, fixed, isCard }: { branches: BranchesOfChat; fixed: string | null; isCard?: boolean }) {
  const className = cx('bnote', isCard && 'card');
  return (
    <>
      {problem && (
        <div className={className} role="status">
          <Icon name="error" />
          <span>
            <Words text={`${inWords(problem)}${seenAt === null ? '' : ` This is how it was: ${dayAndTime(seenAt)}.`} Puffin looks again by itself.`} />
          </span>
        </div>
      )}
      {fixed && (
        <div className={className} role="status">
          <Icon name="sync" />
          <span>{fixed}</span>
        </div>
      )}
    </>
  );
}

/** The work that is not accepted yet cannot be without these. */
export function Refused({ chat, buildsOn, onStay, onLeave }: { chat: ChatState; buildsOn: string[]; onStay: () => void; onLeave: () => void }) {
  const names = listed(buildsOn.map(visible));
  const accept = () => {
    onLeave();
    goToName(chat.chat.id);
  };
  return (
    <section className="card asksep" data-refusal tabIndex={-1} role="alert">
      <b>This work needs {names}</b>
      <p>The result that you have not accepted yet was made on top of that branch, so it cannot go to another one alone. Nothing changed.</p>
      <div className="row">
        <button type="button" className="filled" onClick={accept}>
          Accept it into a new branch
        </button>
        <button type="button" className="text" onClick={onStay}>
          Leave it here
        </button>
      </div>
      <p className="dim">The new branch then has the commits of {names} too.</p>
    </section>
  );
}
