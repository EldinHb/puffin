import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import { toProblem, type Page, type Place, type Problem } from '../../../protocol/index.ts';
import { stopTurn } from '../../chat/actions.ts';
import { Notice } from '../../chat/Notice.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { useStore } from '../../lib/store.ts';
import { useAway } from '../../components/Waits.tsx';
import { canOpenOnDevice, openOnDevice } from '../../remote/local.ts';
import { isOnMac } from '../../remote/local-address.ts';
import { findTab } from '../../panes/workspace.ts';
import { openMenu, type MenuItem } from '../../shell/state.ts';
import { useIsPhone } from '../../theme/screen.ts';
import { Stage } from '../stage.ts';
import { placeName } from '../where.ts';
import { Closed, FarPage, showAsText } from './FarPage.tsx';
import { bodyOf, browse, isAppThere, keptPage, link, PAGE, pages, revive, tell } from './pages.ts';
import { chosen, letGo, type Chosen } from './point.ts';
import { PointCard } from './PointCard.tsx';
import { useSiteInView } from './useSiteInView.ts';
import { nameOfPage, portOf, siteOf } from './words.ts';

/** A web page, which itself is a view of the app that lies over this tab. */
export function BrowserTab({ about, isInView }: TabProps) {
  const page = useStore(pages, (all) => all?.get(about));
  const frozen = useStore(chosen, (all) => all.get(about));
  const isKnown = useStore(pages, (all) => all !== null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const isClosed = useStore(isAppThere, (is) => is === false);

  // After a restart, only once the user looks at it.
  useEffect(() => {
    const tab = findTab(PAGE, about);
    if (isKnown && !page && isInView && tab) revive(tab.id, about).catch((error: unknown) => setProblem(toProblem(error)));
  }, [isKnown, page, isInView, about]);

  const attempt = async (work: Promise<unknown>) => {
    try {
      await work;
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(toProblem(error));
      return false;
    }
  };

  /** Escape in the page itself ends it too. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !(frozen || page?.isPointing)) return;
    event.preventDefault();
    letGo(about);
    if (page?.isPointing) tell('point', { pageId: about, isOn: false });
    event.currentTarget.querySelector<HTMLElement>('.webbody')?.focus();
  };

  return (
    <div className="webview" onKeyDown={onKeyDown}>
      <Bar page={page} isFrozen={frozen !== undefined} address={page?.address ?? keptPage(about)?.address ?? ''} attempt={attempt} />
      {problem && <Notice problem={problem} />}
      {page && <Notes page={page} />}
      {isClosed ? <Closed /> : window.puffin.afar && page?.address && !page.problem && !frozen ? <FarPage page={page} isInView={isInView} /> : <Body page={page} chosen={frozen} isInView={isInView} />}
    </div>
  );
}

interface BarProps {
  /** The user chose something in it. */
  isFrozen: boolean;
  page: Page | undefined;
  address: string;
  /** False when it was refused. The tab then says why. */
  attempt: (work: Promise<unknown>) => Promise<boolean>;
}

function Bar({ page, isFrozen, address, attempt }: BarProps) {
  const isPhone = useIsPhone();
  const [typed, setTyped] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useSiteInView(input, typed ?? address);
  const step = (to: 'back' | 'forward' | 'reload' | 'stop') => page && void attempt(browse('step', { pageId: page.id, to }));

  const isPointing = isFrozen || page?.isPointing === true;
  const point = () => {
    if (!page) return;
    letGo(page.id);
    void attempt(browse('point', { pageId: page.id, isOn: !isPointing }));
  };

  const cannotPoint = !page?.address || !!page.problem || page.isHanging;
  /** A server on localhost of the Mac, which can be a real page here. */
  const server = page && canOpenOnDevice(page.address) ? page.address : null;
  const away = useAway();
  /** What the device itself can do with the page, and on a phone what has no room in the bar. */
  const more = (): MenuItem[] => {
    const local = URL.canParse(page!.address) && isOnMac(new URL(page!.address).hostname);
    return [
      ...(isPhone
        ? [
            { text: 'Forward', icon: 'arrow_forward' as const, cannot: page!.canGoForward ? null : 'There is nothing forward.', run: () => step('forward') },
            page!.isLoading ? { text: 'Stop loading', icon: 'close' as const, run: () => step('stop') } : { text: 'Load again', icon: 'refresh' as const, run: () => step('reload') },
            { text: isPointing ? 'Stop pointing' : 'Point at something to change it', icon: 'ads_click' as const, cannot: cannotPoint ? 'The page cannot be used now.' : null, run: point },
          ]
        : []),
      { text: 'Show the page as text', icon: 'description', cannot: page!.problem ? 'The page did not load.' : null, run: () => void showAsText(page!.id) },
      // An address of the other computer itself leads nowhere from here, unless Puffin takes it there.
      ...(local ? [] : [{ text: 'Open here', icon: 'web' as const, run: () => void window.puffin.openLink(page!.address) }]),
      ...(isPhone && server ? [{ text: 'Open on this device', sub: 'Opens the real page in a new tab', icon: 'open_in_new' as const, cannot: away ? 'There is no connection now.' : null, run: () => openOnDevice(server) }] : []),
    ];
  };

  const go = async (event: FormEvent) => {
    event.preventDefault();
    const wanted = (typed ?? address).trim();
    if (!page || !wanted) return;
    if (!(await attempt(browse('go', { pageId: page.id, address: wanted })))) return;
    setTyped(null);
    // It becomes a page that can be used, so that is where the keyboard goes.
    if (document.activeElement === input.current) input.current?.closest('.webview')?.querySelector<HTMLElement>('.webbody')?.focus();
  };

  return (
    <div className="webbar">
      <button type="button" className="icon" aria-label="Back" data-tip="Back" disabled={!page?.canGoBack} onClick={() => step('back')}>
        <Icon name="arrow_back" />
      </button>
      {!isPhone && (
      <>
      <button type="button" className="icon" aria-label="Forward" data-tip="Forward" disabled={!page?.canGoForward} onClick={() => step('forward')}>
        <Icon name="arrow_forward" />
      </button>
      {page?.isLoading ? (
        <button type="button" className="icon" aria-label="Stop loading" data-tip="Stop loading" onClick={() => step('stop')}>
          <Icon name="close" />
        </button>
      ) : (
        <button type="button" className="icon" aria-label="Load again" data-tip="Load again" disabled={!page?.address} onClick={() => step('reload')}>
          <Icon name="refresh" />
        </button>
      )}
      </>
      )}
      <form onSubmit={(event) => void go(event)}>
        <input
          ref={input}
          className="input"
          aria-label="Address"
          placeholder="Address, such as localhost:3000"
          autoCapitalize="none" autoCorrect="off" spellCheck={false}
          autoComplete="off"
          data-first={address ? undefined : true}
          value={typed ?? address}
          onChange={(event) => setTyped(event.target.value)}
          onFocus={(event) => event.target.select()}
          onKeyDown={(event) => event.key === 'Escape' && setTyped(null)}
        />
        {page && typed === null && <Whose page={page} />}
        {page?.isPointing && (
          <p className="hint" role="status">
            Click what you want to change. Escape stops.
          </p>
        )}
      </form>
      {!isPhone && (
        <button type="button" className="toggle" aria-pressed={isPointing} data-tip="Point at something to change it" disabled={cannotPoint} onClick={point}>
          <Icon name="ads_click" />
          <span>Point</span>
        </button>
      )}
      {!isPhone && server && (
        <button type="button" className="toggle" aria-label="Open on this device" data-tip="Opens the real page in a new tab" aria-disabled={away || undefined} onClick={() => !away && openOnDevice(server)}>
          <Icon name="open_in_new" />
          <span>Open on this device</span>
        </button>
      )}
      {window.puffin.afar && (
        <button type="button" className="icon" aria-label="More for this page" aria-haspopup="menu" disabled={!page?.address} onClick={(event) => openMenu(event.currentTarget, 'More for this page', more())}>
          <Icon name="more_horiz" />
        </button>
      )}
    </div>
  );
}

/** Whose code a server on this computer runs, by the folder that it works in. */
function Whose({ page }: { page: Page }) {
  const port = portOf(page);
  const { isLoading } = page;
  const [found, setFound] = useState<{ port: number; program: string; place: Place | null } | null>(null);
  useEffect(() => {
    if (port === null || isLoading) return;
    let isOld = false;
    link.call('whose', { port }).then(
      ({ listens }) => !isOld && setFound(listens && { port, ...listens }),
      () => {}, // It is only said when it is known.
    );
    return () => {
      isOld = true;
    };
  }, [port, isLoading]);
  const place = found?.place;
  const name = useEngine((state) => (place ? placeName(place, state) : found?.program));
  if (!found || found.port !== port) return null;
  return (
    <span className="dim" data-tip={`The code you are looking at: ${name}`}>
      {name}
    </span>
  );
}

/** What the page, its agent or Puffin has to say. It stands above the page, which cannot reach it there. */
function Notes({ page }: { page: Page }) {
  const { id: pageId, chatId, agent, dialog, isHanging } = page;
  const name = useEngine(({ chats, agents }) => agents.find(({ id }) => id === chats.get(chatId ?? '')?.chat.agentId)?.name ?? 'The agent');
  const site = siteOf(page.address) || 'This page';
  const answer = (isYes: boolean) => tell('answer', { pageId, isYes });
  const step = (to: 'reload' | 'stop') => {
    tell('step', { pageId, to });
    bodyOf(pageId)?.focus(); // The button goes away.
  };
  return (
    <>
      {isHanging && (
        <Note text={`${site} does not respond.`} isAlert>
          <button type="button" className="text" onClick={() => step('stop')}>
            Stop the page
          </button>
          <button type="button" className="tonal" onClick={() => step('reload')}>
            Reload
          </button>
        </Note>
      )}
      {agent === 'uses' && (
        <Note text={`${name} is using this page.`}>
          <button type="button" className="text" onClick={() => chatId && void stopTurn(chatId)}>
            Stop
          </button>
          <button type="button" className="tonal" onClick={() => tell('takeOver', { pageId })}>
            Take over
          </button>
        </Note>
      )}
      {agent === 'taken' && (
        <Note text={`You have this page. ${name} waits for it.`}>
          <button type="button" className="tonal" onClick={() => tell('giveBack', { pageId })}>
            Give back
          </button>
        </Note>
      )}
      <Refusals page={page} />
      {dialog && (
        <Note from={dialog.kind === 'leave' ? undefined : `${site} says`} text={dialog.kind === 'leave' ? `Leave ${site}? Something there may not be saved.` : dialog.text} isAlert>
          {dialog.kind !== 'alert' && (
            <button type="button" className="text" onClick={() => answer(false)}>
              {dialog.kind === 'leave' ? 'Stay' : 'Cancel'}
            </button>
          )}
          <button type="button" className="tonal" onClick={() => answer(true)}>
            {dialog.kind === 'leave' ? 'Leave' : 'OK'}
          </button>
        </Note>
      )}
    </>
  );
}

/** What Puffin kept from the page, one at a time. A newer one waits its turn, so no button changes under the pointer. */
function Refusals({ page: { id: pageId, refused, alsoRefused } }: { page: Page }) {
  const all = refused ? [refused, ...alsoRefused] : [];
  const [lastId, setLastId] = useState<string | null>(null);
  const shown = all.find(({ id }) => id === lastId) ?? all[0];
  const shownId = shown?.id ?? null;
  if (shownId !== lastId) setLastId(shownId);

  const row = useRef<HTMLDivElement>(null);
  const isAnswered = useRef(false);
  // The button that had the keyboard is gone.
  useLayoutEffect(() => {
    if (isAnswered.current && document.activeElement === document.body) (row.current?.querySelector<HTMLElement>('button:last-child') ?? bodyOf(pageId))?.focus();
    isAnswered.current = false;
  }, [shownId, pageId]);

  if (!shown) return null;
  const answer = (what: 'allow' | 'dismiss') => {
    isAnswered.current = true;
    tell(what, { pageId, refusedId: shown.id });
  };
  return (
    <Note key={shown.id} text={shown.text} more={all.length - 1} row={row} isAlert>
      {shown.allow && (
        <button type="button" className="text" onClick={() => answer('allow')}>
          {shown.allow}
        </button>
      )}
      <button type="button" className="tonal" onClick={() => answer('dismiss')}>
        {shown.allow ? 'No' : 'OK'}
      </button>
    </Note>
  );
}

interface NoteProps {
  from?: string | undefined;
  text: string;
  /** How many wait after this one. */
  more?: number;
  isAlert?: boolean;
  row?: Ref<HTMLDivElement>;
  children: ReactNode;
}

function Note({ from, text, more = 0, isAlert = false, row, children }: NoteProps) {
  return (
    <div className="webnote" role={isAlert ? 'alert' : 'status'}>
      <p>
        {from && <b>{from}</b>}
        <span dir="auto">{text}</span>
        {more > 0 && <small>{more} more after this</small>}
      </p>
      <div ref={row} className="row">
        {children}
      </div>
    </div>
  );
}

function Body({ page, chosen, isInView }: { page: Page | undefined; chosen: Chosen | undefined; isInView: boolean }) {
  const element = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const stage = useRef<Stage | null>(null);
  const id = page?.id;
  const isThere = !!page?.address && !page.problem;
  const isBusy = page?.agent === 'uses';

  useLayoutEffect(() => {
    // From another device there is no view that lies over the tab, and no picture of one to keep.
    if (!id || window.puffin.afar) return;
    const own = (stage.current = new Stage({ place: (at) => tell('place', { pageId: id, at }), still: async () => (await browse('still', { pageId: id })).picture }, element.current!, picture.current!));
    return () => {
      own.end();
      stage.current = null;
    };
  }, [id]);
  const isLive = isThere && !chosen;
  useLayoutEffect(() => stage.current?.set({ isInView, isThere: isLive, isBusy }), [id, isInView, isLive, isBusy]);
  useEffect(() => stage.current?.changed(), [page, isInView]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.target !== event.currentTarget || !id || !isThere) return;
    event.preventDefault();
    tell('focus', { pageId: id });
  };

  return (
    <div
      ref={element}
      className="webbody"
      role="group"
      aria-label={isThere ? `Page: ${nameOfPage(page)}. Enter goes into it.` : 'Page'}
      aria-busy={page?.isLoading}
      tabIndex={isLive ? 0 : -1}
      data-first={isLive || undefined}
      onKeyDown={onKeyDown}
    >
      <img ref={picture} className="still" alt="" hidden={!isLive} />
      {page && chosen && <PointCard page={page} chosen={chosen} />}
      {page?.problem && (
        <div className="empty" role="alert">
          <h2>{page.problem.message}</h2>
          {page.problem.fix && <p>{page.problem.fix}</p>}
          <button type="button" className="tonal" onClick={() => tell('step', { pageId: page.id, to: 'reload' })}>
            Load again
          </button>
        </div>
      )}
      {page && !page.address && !page.problem && (
        <div className="empty">
          <h2>No page yet</h2>
          <p>Type an address above, such as the one of a server that you or an agent started.</p>
        </div>
      )}
    </div>
  );
}
