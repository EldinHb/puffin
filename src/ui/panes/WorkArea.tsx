import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { closeTab } from '../chat/actions.ts';
import { commands, run } from '../commands/commands.ts';
import { EDGE_KEYS } from '../commands/keys.ts';
import { Icon } from '../components/Icon.tsx';
import { focusTab } from '../lib/focus.ts';
import { markSeen, useEntrance } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { KINDS, useTitle } from '../tabs/kinds.tsx';
import { drag, startDrag } from './drag.ts';
import { even, moveBar, panesOf, placesOf, turnTab, type Bar, type Pane, type Rect } from './tree.ts';
import { area, currentLayout, focus, moving, setLayout, tabById, workspace, type Tab } from './workspace.ts';

const STRIP = 42;

const paneKey = (id: string) => `pane-${id}`;
const placed = ({ x, y, w, h }: Rect): CSSProperties => ({ left: x, top: y, width: w, height: h });

/** All panes and tabs. See styles/panes.css for why they lie beside each other instead of inside. */
export function WorkArea() {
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

  const { panes, bars } = placesOf(layout.root, size);
  const zoomed = layout.zoomId;
  const rectOf = (pane: Pane): Rect => (pane.id === zoomed ? { x: 0, y: 0, ...size } : panes.get(pane.id)!);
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
              zoomed={zoomed}
              paneCount={all.length}
            />
          ))}
          {!zoomed && bars.map((bar) => <Divider key={`${bar.splitId}-${bar.index}`} bar={bar} />)}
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
                className={cx('content', moved?.has(tab.id) && 'moved', pane.active !== tab.id && 'behind', placeClass(pane.id, zoomed))}
                inert={pane.active !== tab.id || (zoomed !== null && zoomed !== pane.id)}
                style={placed({ ...rect, y: rect.y + STRIP, h: Math.max(0, rect.h - STRIP) })}
              >
                <TabView tab={tab} />
              </section>
            );
          })}
        </>
      )}
      <DropPreview />
    </div>
  );
}

const placeClass = (paneId: string, zoomed: string | null) => zoomed !== null && (zoomed === paneId ? 'zoomed' : 'away');

function focusPaneOf({ target }: { target: EventTarget }) {
  const paneId = (target as Element).closest<HTMLElement>('[data-pane]')?.dataset.pane;
  if (paneId) focus(paneId);
}

/** Draws again only when the tab itself changes, never because panes move. */
const TabView = memo(function TabView({ tab }: { tab: Tab }) {
  const { View } = KINDS[tab.kind]!;
  return <View tab={tab} />;
});

interface FrameProps {
  pane: Pane;
  tabs: Tab[];
  rect: Rect;
  isFocused: boolean;
  zoomed: string | null;
  paneCount: number;
}

/** The surface of a pane and its row of tabs. */
function PaneFrame({ pane, tabs, rect, isFocused, zoomed, paneCount }: FrameProps) {
  const element = useRef<HTMLElement>(null);
  useEntrance(element, 'grow', paneKey(pane.id));
  return (
    <section
      ref={element}
      className={cx('pane', isFocused && 'focus', placeClass(pane.id, zoomed))}
      data-pane={pane.id}
      inert={zoomed !== null && zoomed !== pane.id}
      style={placed(rect)}
      role="group"
      aria-label="Pane"
    >
      <header className="strip">
        <TabRow tabs={tabs} active={pane.active} />
        <span className="grow" />
        {paneCount > 1 && <ZoomButton paneId={pane.id} isZoomed={zoomed === pane.id} paneCount={paneCount} />}
      </header>
    </section>
  );
}

function TabRow({ tabs, active }: { tabs: Tab[]; active: string }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const all = row.current!;
    const tab = all.querySelector<HTMLElement>('[aria-selected=true]');
    if (tab && all.scrollWidth > all.clientWidth) all.scrollLeft = tab.offsetLeft - all.offsetLeft - 30;
  }, [active, tabs.length]);
  return (
    <div ref={row} className="tabs" role="tablist" aria-label="Tabs">
      {tabs.map((tab) => (
        <TabHandle key={tab.id} tab={tab} isActive={tab.id === active} />
      ))}
    </div>
  );
}

function TabHandle({ tab, isActive }: { tab: Tab; isActive: boolean }) {
  const title = useTitle(tab);

  const closeThis = () => {
    closeTab(tab);
    focusTab();
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button === 0 && !(event.target as Element).closest('.x')) startDrag(tab.id, event.nativeEvent);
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
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onAuxClick={(event) => event.button === 1 && closeThis()}
    >
      <Icon name={KINDS[tab.kind]!.icon} filled={isActive} />
      <span className="name">{title}</span>
      <span className="x" aria-hidden="true" onClick={closeThis}>
        <Icon name="close" />
      </span>
    </div>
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
    const move = ({ clientX, clientY }: globalThis.PointerEvent) =>
      setLayout(moveBar(before, bar, (isRow ? clientX : clientY) - start), { glide: false });
    const stop = () => {
      handle.classList.remove('sizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', stop);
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
      <Icon name={KINDS[tab.kind]!.icon} filled />
      <span>{useTitle(tab)}</span>
    </div>
  );
}
