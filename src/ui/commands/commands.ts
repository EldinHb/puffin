import { toProblem } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { closeTab, newChat, openFolder, removeChat, stopTurn } from '../chat/actions.ts';
import { choose } from '../chat/drafts.ts';
import { isWorking } from '../chat/turns.ts';
import { focusInside, focusTab } from '../lib/focus.ts';
import type { IconName } from '../icons/icons.ts';
import { even, focusedPane, toggleZoom, turnTab } from '../panes/tree.ts';
import { activeTab, canSplit, currentLayout, openTab, paneCount, setLayout, splitFocused } from '../panes/workspace.ts';
import { remember, renaming, showSide, side, showSnack, toggleSide } from '../shell/state.ts';
import { appearance, MODES, SEEDS, setAppearance, type Mode } from '../theme/theme.ts';
import { THEMES, type ThemeId } from '../theme/tokens.ts';

// Everything that can be done by name. The palette, the pane keys, menus and buttons all read this
// list, so a shortcut or a name that is shown somewhere is always the real one.

export interface Command {
  id: string;
  name: string;
  icon: IconName;
  /** Other words that find it. */
  also?: string;
  /** The key after Control B. */
  key?: string;
  /** It takes the focus somewhere itself, which also ends the pane keys. */
  leaves?: boolean;
  run: () => void;
}

const MODE_COMMANDS: Record<Mode, { name: string; icon: IconName }> = {
  light: { name: 'Use light mode', icon: 'light_mode' },
  dark: { name: 'Use dark mode', icon: 'dark_mode' },
  system: { name: 'Use the mode of the system', icon: 'contrast' },
};

/** What can be done with one chat: its menu in the sidebar, and the palette for the chat in view. */
export function chatCommands(chatId: string): Command[] {
  const chat = engineState().chats.get(chatId);
  if (!chat) return [];
  return [
    ...(isWorking(chat)
      ? [{ id: 'stop', name: 'Stop the agent', also: 'cancel interrupt', icon: 'stop', run: () => void stopTurn(chatId) } satisfies Command]
      : []),
    {
      id: 'rename',
      name: 'Rename this chat',
      also: 'title',
      icon: 'edit',
      leaves: true,
      run: () => {
        showSide('chats');
        const { projectId } = chat.chat;
        side.set((now) => ({ ...now, shut: now.shut.filter((id) => id !== projectId) }));
        renaming.set(chatId);
      },
    },
    { id: 'remove', name: 'Remove this chat', also: 'delete', icon: 'delete', run: () => void removeChat(chatId) },
  ];
}

async function openFolderInNewChat() {
  try {
    const projectId = await openFolder();
    if (!projectId) return;
    const tab = openTab('chat', null);
    choose(tab.id, { projectId });
    focusInside(tab.id);
  } catch (error) {
    showSnack(toProblem(error).message);
  }
}

/** The commands that work right now. One that cannot do anything is not in the list. */
export function commands(): Command[] {
  const layout = currentLayout();
  const tab = activeTab();
  const look = appearance.get();
  const list: (Command | false)[] = [
    { id: 'chat', name: 'New chat', icon: 'add', key: 'C', leaves: true, run: newChat },
    { id: 'folder', name: 'Open a folder', also: 'project add', icon: 'folder_open', leaves: true, run: () => void openFolderInNewChat() },
    canSplit('right') && { id: 'right', name: 'Split right', also: 'pane vertical', icon: 'splitscreen_right', key: '|', run: () => splitFocused('right') },
    canSplit('bottom') && { id: 'down', name: 'Split down', also: 'pane horizontal bottom', icon: 'splitscreen_bottom', key: '-', run: () => splitFocused('bottom') },
    paneCount() > 1 && {
      id: 'zoom',
      name: layout.zoomId ? 'Show all panes' : 'Zoom this pane',
      also: 'zoom maximise full screen',
      icon: layout.zoomId ? 'close_fullscreen' : 'open_in_full',
      key: 'Z',
      run: () => setLayout(toggleZoom(layout, focusedPane(layout).id)),
    },
    paneCount() > 1 && { id: 'even', name: 'Make panes equal', also: 'balance resize same size', icon: 'grid_view', key: '=', run: () => setLayout(even(layout)) },
    ...(focusedPane(layout).tabs.length > 1
      ? [
          { id: 'next', name: 'Next tab', icon: 'arrow_forward', key: ']', run: () => setLayout(turnTab(layout, 1)) } satisfies Command,
          { id: 'previous', name: 'Previous tab', icon: 'arrow_back', key: '[', run: () => setLayout(turnTab(layout, -1)) } satisfies Command,
        ]
      : []),
    { id: 'close', name: 'Close this tab', icon: 'close', key: 'X', run: () => closeTab(tab) },
    { id: 'side', name: side.get().isOpen ? 'Hide the sidebar' : 'Show the sidebar', also: 'toggle panel', icon: 'dock_to_right', key: 'S', run: toggleSide },
    ...(tab.kind === 'chat' && tab.about ? chatCommands(tab.about) : []),
    ...MODES.filter((mode) => mode !== look.mode).map(
      (mode): Command => ({ id: `mode-${mode}`, ...MODE_COMMANDS[mode], also: 'change theme appearance night day', run: () => setAppearance({ mode }) }),
    ),
    ...(Object.keys(THEMES) as ThemeId[])
      .filter((theme) => theme !== look.theme)
      .map((theme): Command => ({ id: `theme-${theme}`, name: `Use the ${THEMES[theme].name} theme`, also: 'change appearance', icon: 'palette', run: () => setAppearance({ theme }) })),
    ...SEEDS.filter(({ seed }) => seed !== look.seed).map(
      ({ name, seed }): Command => ({ id: `colour-${name}`, name: `Use the colour ${name}`, also: 'change theme color appearance', icon: 'palette', run: () => setAppearance({ seed }) }),
    ),
  ];
  return list.filter((command) => command !== false);
}

/** Runs a command and leaves the focus where it was useful. */
export function run(command: Command) {
  remember(`cmd:${command.id}`);
  command.run();
  if (!command.leaves) focusTab();
}
