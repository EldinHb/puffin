import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { commands, run } from '../commands/commands.ts';
import { EDGE_KEYS } from '../commands/keys.ts';
import { useEngine } from '../client.ts';
import { Boundary, Broken } from '../components/Boundary.tsx';
import { Icon } from '../components/Icon.tsx';
import { iconNamed } from '../icons/named.ts';
import { focusInside, focusTab, panelElement } from '../lib/focus.ts';
import { markSeen, useEntrance } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx, sharedStart } from '../lib/text.ts';
import { asksIn } from '../plugins/outside/panels.ts';
import { pluginsOn } from '../plugins/registry.ts';
import { useIsPhone } from '../theme/screen.ts';
import { openMenu, type MenuItem } from '../shell/state.ts';
import { closeTab, kindOf, titleOf, useOfTab, useTitle } from '../tabs/kinds.tsx';
import { drag, startDrag } from './drag.ts';
import { even, hiddenIn, moveBar, panesOf, placesOf, showTab, turnTab, type Bar, type Pane, type Rect } from './tree.ts';
import { area, currentLayout, focus, gather, moving, setLayout, tabById, workspace, type Tab } from './workspace.ts';

const STRIP = 42;

const paneKey = (id: string) => `pane-${id}`;
const placed = ({ x, y, w, h }: Rect): CSSProperties => ({ left: x, top: y, width: w, height: h });

/** The working area. When it cannot be drawn, the user still has a way on. */
export function WorkArea() {
  return (
    <Boundary
      fallback={(again) => (
        <Broken
          what="Something went wrong with the panes."
          next="Your chats and what you typed are still there."
          action="Show everything in one pane"
          onAction={() => {
            gather();
            again();
          }}
        />
      )}
    >
      <Panes />
    </Boundary>
  );
}

/** All panes and tabs. See styles/panes.css for why they lie beside each other instead of inside. */
function Panes() {
  // What was open at the last quit is simply there again. Only panes that come after it enter.
  useState(() => markSeen(panesOf(currentLayout().root).map(({ id }) => paneKey(id))));
  const { layout, tabs } = useStore(workspace);
  const size = useStore(area);
  const moved = useStore(moving);
  const element = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const work = element.current!.parentElement!;
    const measure = () => area.set({ w: work.clientWidth, h: work.clientHeight });
    measure();
    // In the same frame, so that panes never lag behind the window or the sidebar.
    const sizes = new ResizeObserver(() => flushSync(measure));
    sizes.observe(work);
    return () => sizes.disconnect();
  }, []);

  const hidden = hiddenIn(layout, size);
  const { panes, bars } = placesOf(layout.root, size, hidden);
  const isPhone = useIsPhone();
  // On a phone the focused pane is all that there is room for. The tree of panes stays as it is.
  const zoomed = isPhone ? layout.focusId : layout.zoomId;
  const strip = isPhone ? 0 : STRIP;
  const isAway = (paneId: string) => (zoomed ? zoomed !== paneId : hidden.has(paneId));
  const stateOf = (paneId: string) => (isAway(paneId) ? 'away' : paneId === zoomed && 'zoomed');
  // A pane without room keeps the place it had, so that nothing in it moves until it is back.
  const [lastPlaces] = useState(() => new Map<string, Rect>());
  useLayoutEffect(() => {
    for (const [id, rect] of panes) lastPlaces.set(id, rect);
  });
  const rectOf = ({ id }: Pane): Rect =>
    id === zoomed ? { x: 0, y: 0, ...size } : (panes.get(id) ?? lastPlaces.get(id) ?? placesOf(layout.root, size).panes.get(id)!);
  const withoutRoom = panesOf(layout.root).filter(({ id }) => hidden.has(id));
  const all = panesOf(layout.root);
  // By age, so that no pane is ever moved in the page.
  const byAge = [...all].sort((a, b) => a.id.localeCompare(b.id));

  return (
    <div ref={element} className={cx(moved && 'spring')} onFocus={focusPaneOf} onPointerDown={focusPaneOf}>
      {size.w > 0 && (
        <>
          {byAge.map((pane) => (
            <PaneFrame
              key={pane.id}
              pane={pane}
              tabs={pane.tabs.map((id) => tabs.find((tab) => tab.id === id)!)}
              rect={rectOf(pane)}
              isFocused={pane.id === layout.focusId}
              state={stateOf(pane.id)}
              paneCount={all.length}
              withoutRoom={pane.id === layout.focusId && !zoomed ? withoutRoom : NO_PANES}
            />
          ))}
          {!zoomed && bars.map((bar) => <Divider key={`${bar.splitId}-${bar.between[0]}`} bar={bar} />)}
          {tabs.map((tab) => {
            const pane = all.find((one) => one.tabs.includes(tab.id))!;
            const rect = rectOf(pane);
            return (
              <section
                key={tab.id}
                id={`panel-${tab.id}`}
                data-pane={pane.id}
                data-focus={(pane.id === layout.focusId && pane.active === tab.id) || undefined}
                role="tabpanel"
                aria-labelledby={`tab-${tab.id}`}
                className={cx('content', moved?.has(tab.id) && 'moved', pane.active !== tab.id && 'behind', stateOf(pane.id))}
                inert={pane.active !== tab.id || isAway(pane.id)}
                style={placed({ ...rect, y: rect.y + strip, h: Math.max(0, rect.h - strip) })}
              >
                <div className="view">
                  <TabView tab={tab} />
                </div>
              </section>
            );
          })}
        </>
      )}
      <DropPreview />
    </div>
  );
}

const NO_PANES: Pane[] = [];

function focusPaneOf({ target }: { target: EventTarget }) {
  const paneId = (target as Element).closest<HTMLElement>('[data-pane]')?.dataset.pane;
  if (paneId) focus(paneId);
}

/** Draws again only when the tab itself changes, never because panes move. */
const TabView = memo(function TabView({ tab }: { tab: Tab }) {
  const { View } = kindOf(tab.kind);
  return (
    <Boundary
      fallback={(again) => (
        <Broken what="Something went wrong in this tab." next="The rest of Puffin goes on, and your agents too." action="Try again" onAction={again} />
      )}
    >
      <View tab={tab} />
    </Boundary>
  );
});

interface FrameProps {
  pane: Pane;
  tabs: Tab[];
  rect: Rect;
  isFocused: boolean;
  state: 'zoomed' | 'away' | false;
  paneCount: number;
  /** Panes that the user can only reach from here, because the window is too small for them. */
  withoutRoom: Pane[];
}

/** The surface of a pane and its row of tabs. */
function PaneFrame({ pane, tabs, rect, isFocused, state, paneCount, withoutRoom }: FrameProps) {
  const isZoomed = state === 'zoomed';
  const element = useRef<HTMLElement>(null);
  useEntrance(element, 'grow', paneKey(pane.id));
  return (
    <section
      ref={element}
      className={cx('pane', isFocused && 'focus', state)}
      data-pane={pane.id}
      inert={state === 'away'}
      style={placed(rect)}
      role="group"
      aria-label="Pane"
    >
      <header className="strip">
        <Boundary
          fallback={(again) => (
            <button type="button" className="text" onClick={again}>
              Show the tabs again
            </button>
          )}
        >
          <TabRow tabs={tabs} active={pane.active} withoutRoom={withoutRoom} />
          <PlusButton paneId={pane.id} />
        </Boundary>
        <span className="grow" />
        {(paneCount > 1 + withoutRoom.length || isZoomed) && <ZoomButton paneId={pane.id} isZoomed={isZoomed} paneCount={paneCount} />}
      </header>
    </section>
  );
}

const LIST_BUTTON = 30;

/** The tabs of a pane. When they do not all fit they scroll, and a button lists them. */
function TabRow({ tabs, active, withoutRoom }: { tabs: Tab[]; active: string; withoutRoom: Pane[] }) {
  const row = useRef<HTMLDivElement>(null);
  const [isFull, setFull] = useState(false);

  useLayoutEffect(() => {
    const all = row.current!;
    const measure = () => {
      const isTight = all.scrollWidth > all.clientWidth + 1;
      setFull((was) => isTight || (was && all.scrollWidth + LIST_BUTTON > all.parentElement!.clientWidth));
      const tab = all.querySelector<HTMLElement>('[aria-selected=true]');
      if (tab && isTight) all.scrollLeft = tab.offsetLeft - all.offsetLeft - 30;
    };
    measure();
    const sizes = new ResizeObserver(measure);
    sizes.observe(all);
    return () => sizes.disconnect();
  }, [active, tabs]);

  // A wheel that only goes up and down is enough to go through the tabs.
  useEffect(() => {
    const all = row.current!;
    const onWheel = (event: WheelEvent) => {
      if (all.scrollWidth <= all.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      all.scrollLeft += event.deltaY;
    };
    all.addEventListener('wheel', onWheel, { passive: false });
    return () => all.removeEventListener('wheel', onWheel);
  }, []);

  const list = (anchor: HTMLElement) => {
    const item = ({ id, kind }: Tab, checked?: boolean): MenuItem => ({
      text: titleOf(tabById(id)!),
      ...(checked === undefined ? { icon: kindOf(kind).icon } : { checked }),
      run: () => {
        setLayout(showTab(currentLayout(), id));
        focusInside(id);
      },
    });
    openMenu(anchor, 'All tabs', [
      ...tabs.map((tab) => item(tab, tab.id === active)),
      ...(withoutRoom.length ? [{ head: 'No room now' }] : []),
      ...withoutRoom.flatMap((pane) => pane.tabs.flatMap((id) => item(tabById(id)!))),
    ]);
  };

  return (
    <>
      <div ref={row} className="tabs" role="tablist" aria-label="Tabs">
        {tabs.map((tab) => (
          <TabHandle key={tab.id} tab={tab} row={tabs} isActive={tab.id === active} />
        ))}
      </div>
      {(isFull || withoutRoom.length > 0) && (
        <button
          type="button"
          className="icon"
          aria-label="All tabs"
          aria-haspopup="menu"
          data-tip={withoutRoom.length ? `All tabs. ${withoutRoom.length} more ${withoutRoom.length === 1 ? 'pane comes' : 'panes come'} back when there is room` : 'All tabs'}
          onClick={(event) => list(event.currentTarget)}
        >
          <Icon name="keyboard_arrow_down" />
        </button>
      )}
    </>
  );
}

function TabHandle({ tab, row, isActive }: { tab: Tab; row: Tab[]; isActive: boolean }) {
  const title = useTitle(tab);
  const problem = useOfTab(tab, (kind, state) => kind.problem?.(tab.about, state));
  const marked = useOfTab(tab, (kind) => kind.mark?.(tab.about));
  const waits = useEngine(({ pluginAsks }) => asksIn(panelElement(tab.id), pluginAsks));
  const mark = waits ? 'Needs your approval' : marked;
  const alike = useEngine(() => sharedStart(title, row.filter((one) => one !== tab).map(titleOf)));

  const closeThis = () => {
    closeTab(tab);
    focusTab();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button === 0 && !(event.target as Element).closest('.x')) startDrag(tab.id, event.nativeEvent, closeThis);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key] as 1 | -1 | undefined;
    if (by) {
      event.preventDefault();
      setLayout(turnTab(currentLayout(), by));
      focusTab();
    } else if (event.key === 'Delete' || event.key === 'Backspace') closeThis();
  };

  return (
    <div
      id={`tab-${tab.id}`}
      className="tab"
      role="tab"
      tabIndex={isActive ? 0 : -1}
      aria-selected={isActive}
      aria-controls={`panel-${tab.id}`}
      data-tip={problem ?? mark ? `${title}. ${problem ?? mark}` : title}
      data-tip-if-cut={problem ?? mark ? undefined : true}
      aria-description={problem ?? mark ?? undefined}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onAuxClick={(event) => event.button === 1 && closeThis()}
    >
      <Icon name={problem ? 'error' : kindOf(tab.kind).icon} filled={isActive && !problem} className={cx(problem && 'problem')} />
      <span className="name">
        {alike > 0 && <span className="alike">{title.slice(0, alike)}</span>}
        <span>{title.slice(alike)}</span>
      </span>
      {mark && <span className="dot" aria-hidden="true" />}
      <span className="x" aria-hidden="true" onClick={closeThis}>
        <Icon name="close" />
      </span>
    </div>
  );
}

/** What can be opened that has no category. */
export const plusChoices = () =>
  pluginsOn().flatMap(({ half, manifest }) =>
    manifest.tabs.flatMap(({ id, icon, isInPlus }) => (isInPlus ? (half.tabs[id]?.choices?.() ?? []).map((one): MenuItem => ({ ...one, icon: iconNamed(icon) })) : [])),
  );

/** For what has no category, such as a terminal. With one choice it does that at once. */
function PlusButton({ paneId }: { paneId: string }) {
  const hasAny = useEngine((state) => pluginsOn(state).some(({ manifest }) => manifest.tabs.some(({ isInPlus }) => isInPlus)));
  if (!hasAny) return null;
  const choices = () => {
    focus(paneId);
    return plusChoices();
  };
  const open = (anchor: HTMLElement) => {
    const all = choices();
    if (all.length === 1 && 'run' in all[0]!) all[0].run();
    else openMenu(anchor, 'Open in this pane', all);
  };
  return (
    <button type="button" className="icon" aria-label="Open in this pane" data-tip="Open in this pane" aria-haspopup="menu" onClick={(event) => open(event.currentTarget)}>
      <Icon name="add" />
    </button>
  );
}

function ZoomButton({ paneId, isZoomed, paneCount }: { paneId: string; isZoomed: boolean; paneCount: number }) {
  const zoom = () => {
    focus(paneId);
    run(commands().find(({ id }) => id === 'zoom')!);
  };
  return (
    <button
      type="button"
      className="icon"
      aria-label={isZoomed ? 'Show all panes' : 'Zoom this pane'}
      data-tip={isZoomed ? `Show all ${paneCount} panes` : 'Zoom this pane'}
      aria-pressed={isZoomed}
      onClick={zoom}
    >
      <Icon name={isZoomed ? 'close_fullscreen' : 'open_in_full'} />
    </button>
  );
}

const KEY_STEP = 32;

function Divider({ bar }: { bar: Bar }) {
  const isRow = bar.dir === 'row';

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const handle = event.currentTarget;
    event.preventDefault();
    handle.focus();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('sizing');
    // Always from where the drag began, so that the divider stays under the pointer after a limit.
    const before = currentLayout();
    const start = isRow ? event.clientX : event.clientY;
    let last = before;
    const move = ({ clientX, clientY }: globalThis.PointerEvent) => {
      if (currentLayout() !== last) return stop(); // Something else changed the panes, such as a tab that closed.
      last = moveBar(before, bar, (isRow ? clientX : clientY) - start);
      setLayout(last, { glide: false });
    };
    const stop = () => {
      handle.classList.remove('sizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', stop);
      if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', stop);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const edge = EDGE_KEYS[event.key];
    if (!edge) return;
    event.preventDefault();
    if (isRow !== (edge === 'left' || edge === 'right')) return;
    setLayout(moveBar(currentLayout(), bar, edge === 'left' || edge === 'top' ? -KEY_STEP : KEY_STEP));
  };

  return (
    <div
      className={cx('split', isRow ? 'row-bar' : 'col-bar')}
      role="separator"
      tabIndex={0}
      aria-orientation={isRow ? 'vertical' : 'horizontal'}
      aria-label="Divider. Arrow keys resize."
      aria-valuenow={Math.round(bar.share * 100)}
      style={placed(bar)}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setLayout(even(currentLayout(), bar.splitId))}
    />
  );
}

/** The tab under the pointer, and where it would land. */
function DropPreview() {
  const now = useStore(drag);
  const tab = now && tabById(now.tabId);
  if (!now || !tab) return null;
  const isInRow = now.drop?.index !== undefined;
  return (
    <>
      <div className={cx('zone', now.drop && 'on', isInRow && 'thin')} style={now.drop ? placed(now.drop.rect) : undefined}>
        {now.drop && !isInRow && (now.drop.edge ? 'Split here' : 'Add as a tab')}
      </div>
      <Ghost tab={tab} x={now.x} y={now.y} />
    </>
  );
}

function Ghost({ tab, x, y }: { tab: Tab; x: number; y: number }) {
  return (
    <div className="dragtab" style={{ transform: `translate(${x + 10}px, ${y + 10}px)` }}>
      <Icon name={kindOf(tab.kind).icon} filled />
      <span>{useTitle(tab)}</span>
    </div>
  );
}
