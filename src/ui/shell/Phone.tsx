import { useEffect, useLayoutEffect, useRef } from 'react';
import { useEngine } from '../client.ts';
import { changesCommand, chatCommands, run, type Command } from '../commands/commands.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { inbox } from '../inbox/inbox.ts';
import { drawNow, focusInside } from '../lib/focus.ts';
import { macName } from '../lib/here.ts';
import { useStore } from '../lib/store.ts';
import { focusedPane, showTab } from '../panes/tree.ts';
import { closeTab, kindOf, titleOf, useTitle } from '../tabs/kinds.tsx';
import { plusChoices } from '../panes/WorkArea.tsx';
import { currentLayout, setLayout, tabById, workspace, type Tab } from '../panes/workspace.ts';
import { tabExtras, view } from './phone.ts';
import { openMenu, openPalette, side, showSide, useCategories, type MenuItem } from './state.ts';

/** The name of a list as the bar says it. */
const shortName = (id: string, name: string) => (id === 'chats' ? 'Chats' : name);

function showList(category: string) {
  const again = view.get() === 'list' && side.get().category === category;
  showSide(category);
  view.set('list');
  drawNow();
  // A second tap on it goes to the top.
  if (again) document.querySelector('#side .scroll')?.scrollTo({ top: 0 });
}

/** The five places at the bottom, which never change. */
export function Nav() {
  const { all, shown } = useCategories();
  const isList = useStore(view, (now) => now === 'list');
  const waiting = useStore(inbox, (now) => now.count);
  const tabs = useStore(workspace, (now) => now.tabs.length);
  const more = all.filter(({ id, isHidden }) => id !== 'inbox' && id !== 'chats' && !isHidden);
  const isMore = isList && shown.id !== 'inbox' && shown.id !== 'chats';

  const showMore = (anchor: HTMLElement) =>
    openMenu(anchor, 'More', [
      ...more.map((one): MenuItem => ({ text: one.name, icon: one.icon, run: () => showList(one.id) })),
      { head: 'Open' },
      ...plusChoices(),
    ]);
  const showTabs = (anchor: HTMLElement) => {
    const { layout, tabs } = workspace.get();
    const { active } = focusedPane(layout);
    openMenu(
      anchor,
      'Open tabs',
      tabs.map((tab): MenuItem => ({
        text: titleOf(tab),
        icon: kindOf(tab.kind).icon,
        ...(tab.id === active && { checked: true }),
        shut: () => closeTab(tabById(tab.id)!),
        run: () => {
          setLayout(showTab({ ...currentLayout(), zoomId: null }, tab.id));
          view.set('tab');
          focusInside(tab.id);
        },
      })),
    );
  };

  const place = (name: string, label: string, icon: IconName, isCurrent: boolean, onClick: (button: HTMLElement) => void, badge = 0, opens = false) => (
    <button type="button" aria-label={label} aria-current={isCurrent ? 'page' : undefined} aria-haspopup={opens ? 'dialog' : undefined} onClick={(event) => onClick(event.currentTarget)}>
      <span>
        <Icon name={icon} filled={isCurrent} />
        {badge > 0 && (
          <span className="badge" aria-hidden="true">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </span>
      <span>{name}</span>
    </button>
  );
  return (
    <nav id="nav" aria-label="Main">
      {place('Inbox', waiting ? `Inbox, ${waiting} waiting for you` : 'Inbox', 'inbox', isList && shown.id === 'inbox', () => showList('inbox'), waiting)}
      {place('Chats', 'Chats', 'forum', isList && shown.id === 'chats', () => showList('chats'))}
      {place('Find', 'Find', 'search', false, openPalette, 0, true)}
      {place('Tabs', `Tabs, ${tabs} open`, 'tab', false, showTabs, tabs, true)}
      {place('More', 'More', 'more_horiz', isMore, showMore, 0, true)}
    </nav>
  );
}

/** At the top: the way back and the name of the tab, or above a list only which Mac this is. */
export function PhoneBar() {
  const isList = useStore(view, (now) => now === 'list');
  const { shown } = useCategories();
  const mac = macName()!;
  // The list and the work are both there: the one that is not shown takes no focus and is not read.
  useLayoutEffect(() => {
    document.body.dataset.view = isList ? 'list' : 'tab';
    document.getElementById('work')!.inert = isList;
    return () => {
      delete document.body.dataset.view;
      document.getElementById('work')!.inert = false;
    };
  }, [isList]);
  if (isList) {
    return (
      <p className="listbar">
        <Icon name="laptop_mac" />
        <span>{mac}</span>
      </p>
    );
  }
  return <TabBar back={shortName(shown.id, shown.name)} mac={mac} />;
}

/** What the row of the chat in the list and the keys of the tab offer on a desktop. */
const offered = (tab: Tab): Command[] => (tab.kind === 'chat' && tab.about ? [...changesCommand(tab), ...chatCommands(tab.about)] : []);

function TabBar({ back, mac }: { back: string; mac: string }) {
  const tab = useStore(workspace, ({ layout, tabs }) => tabs.find(({ id }) => id === focusedPane(layout).active)!);
  const title = useTitle(tab);
  const project = useEngine(({ chats, projects }) => {
    const chat = tab.about ? chats.get(tab.about)?.chat : undefined;
    return chat ? (projects.find(({ id }) => id === chat.projectId)?.name ?? null) : null;
  });
  const heading = useRef<HTMLHeadingElement>(null);
  // Who went to a tab hears where they are.
  useEffect(() => {
    if (document.activeElement === document.body || document.activeElement?.closest('[inert], #nav, #side')) heading.current?.focus();
  }, [tab.id]);
  return (
    <div className="phonebar">
      <button type="button" className="icon" aria-label={`Back to ${back}`} onClick={() => view.set('list')}>
        <Icon name="arrow_back" />
      </button>
      <div>
        <h1 ref={heading} tabIndex={-1}>
          {title}
        </h1>
        <small>{project ? `${project} on ${mac}` : mac}</small>
      </div>
      <button
        type="button"
        className="icon"
        aria-label="More for this tab"
        aria-haspopup="menu"
        onClick={(event) =>
          openMenu(event.currentTarget, title, [
            ...(tabExtras.get(tab.id)?.() ?? []),
            ...offered(tab).map((command): MenuItem => ({ text: command.name, icon: command.icon, run: () => (command.leaves ? command.run() : run(command)) })),
            {
              text: 'Close this tab',
              icon: 'close',
              run: () => {
                closeTab(tabById(tab.id)!);
                view.set('list');
              },
            },
          ])
        }
      >
        <Icon name="more_horiz" />
      </button>
    </div>
  );
}
