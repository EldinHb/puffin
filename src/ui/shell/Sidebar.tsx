import { createElement, useLayoutEffect, useRef, type ComponentType, type KeyboardEvent, type ReactNode } from 'react';
import { Boundary, Broken } from '../components/Boundary.tsx';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { focusedPane } from '../panes/tree.ts';
import { openTab, workspace } from '../panes/workspace.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { InboxList } from '../inbox/InboxList.tsx';
import { PluginList } from '../manage/PluginList.tsx';
import { pluginsOn } from '../plugins/registry.ts';
import { useEngine } from '../client.ts';
import { InSidebar } from '../plugins/outside/half.tsx';
import { SCREEN_OF, takeBack, useStandIn } from '../plugins/outside/stand-ins.ts';
import { settingsPages } from '../settings/pages.ts';
import { ChatList } from './ChatList.tsx';
import { view } from './phone.ts';
import { newChat } from '../chat/actions.ts';
import { useIsPhone } from '../theme/screen.ts';
import { remember, useCategories } from './state.ts';

/** A plugin that was just turned off has none any more. */
function listOf(category: string): ComponentType {
  if (category === 'inbox') return InboxList;
  if (category === 'chats') return ChatList;
  if (category === 'settings') return SettingsList;
  if (category === 'plugins') return PluginList;
  const [pluginId, id] = category.split('.') as [string, string];
  return pluginsOn().find((one) => one.id === pluginId)?.half.sidebars[id] ?? ChatList;
}

/** Lists what is in the chosen category. A click opens it in the working area. */
export function Sidebar() {
  const { shown, isOpen: isChosenOpen } = useCategories();
  const isPhone = useIsPhone();
  const isListView = useStore(view, (now) => now === 'list');
  // On a phone the list is there when it is what is shown, whatever a wider window chose.
  const isOpen = isPhone ? isListView : isChosenOpen;
  const standIn = useStandIn(SCREEN_OF[shown.id]);

  useLayoutEffect(() => {
    document.body.classList.toggle('noside', !isOpen);
  }, [isOpen]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const from = event.target as HTMLElement;
    if (!by || !from.classList.contains('item')) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('.item')];
    items[items.indexOf(from) + by]?.focus();
  };

  return (
    <aside id="side" inert={!isOpen} aria-label={shown.name} onKeyDown={onKeyDown}>
      <Boundary key={shown.id} fallback={(again) => <Broken what="Something went wrong here." next="Your chats are still there." action="Try again" onAction={again} />}>
        {standIn ? (
          <InSidebar plugin={standIn.plugin} file={standIn.file} tabId={null}>
            <button type="button" className="text" onClick={() => takeBack(standIn.screen)}>
              Use Puffin’s own
            </button>
          </InSidebar>
        ) : (
          createElement(listOf(shown.id))
        )}
      </Boundary>
      {isPhone && shown.id === 'chats' && (
        <button type="button" className="filled newchat" onClick={newChat}>
          <Icon name="add" /> New chat
        </button>
      )}
    </aside>
  );
}

const scrollPlaces = new Map<string, number>();

/** The part of a list that scrolls. It is where you left it when you come back to the category. */
export function SideScroll({ category, children }: { category: string; children: ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    element.current!.scrollTop = scrollPlaces.get(category) ?? 0;
  }, [category]);
  return (
    <div ref={element} className="scroll" onScroll={(event) => scrollPlaces.set(category, event.currentTarget.scrollTop)}>
      {children}
    </div>
  );
}

function SettingsList() {
  const plugins = useEngine((state) => state.plugins);
  return (
    <>
      <div className="sidehead">
        <h2>Settings</h2>
      </div>
      <SideScroll category="settings">
        {settingsPages(plugins).map(({ id, name, icon }) => (
          <SettingsItem key={id} id={id} name={name} icon={icon} />
        ))}
      </SideScroll>
    </>
  );
}

function SettingsItem({ id, name, icon }: { id: string; name: string; icon: IconName }) {
  const isShown = useIsShown('settings', id);
  const open = () => {
    openTab('settings', id);
    remember(`settings:${id}`);
  };
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={open}>
      <Icon name={icon} />
      <span className="t">{name}</span>
      {id === 'remote' && <RemoteSays />}
    </button>
  );
}

function RemoteSays() {
  const says = useEngine(({ remote }) => {
    if (remote.isOn && remote.problem) return 'Cannot be reached';
    const count = remote.devices.filter(({ isConnected }) => isConnected).length;
    return count ? `${count} connected` : '';
  });
  return says && <small>{says}</small>;
}

/** Whether this is what the focused pane shows. */
export const useIsShown = (kind: string, about: string | null) =>
  useStore(workspace, ({ layout, tabs }) => {
    const active = tabs.find((tab) => tab.id === focusedPane(layout).active);
    return active?.kind === kind && active.about === about;
  });
