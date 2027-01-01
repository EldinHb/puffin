import { isPhone } from '../theme/screen.ts';
import { asked, others } from '../remote/others.ts';
import { toProblem, WITH_SPECIALISTS } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { openChanges } from '../changes/open.ts';
import { chooseFiles } from '../chat/add-files.ts';
import { canRead } from '../plugins/git/github.ts';
import { chooseLinks } from '../plugins/git/linking.ts';
import { modeOf, newChat, openFolder, openNewChat, openPluginStart, removeChat, setLimit, specialistsIn, stopTurn } from '../chat/actions.ts';
import { openAsks } from '../chat/Asks.tsx';
import { openWork } from '../chat/Stands.tsx';
import { NO_WORK, openResultOf, workOf } from '../chat/stands.ts';
import { dealings } from '../chat/results.ts';
import { askRows } from '../chat/asks.ts';
import { openBranchList } from '../chat/BranchList.tsx';
import { openCleanUp } from '../chat/cleaning.ts';
import { openBranches } from '../chat/open-branches.ts';
import { limitChoices, limitName, whyNoLimit } from '../chat/limit.ts';
import { MODE_ICONS } from '../chat/modes.ts';
import { addRepositoryIn, placeOfTab } from '../chat/repositories.ts';
import { choices, choose, lastChoice, resolve } from '../chat/drafts.ts';
import { isAtWork, totalUse } from '../chat/turns.ts';
import { iconNamed } from '../icons/named.ts';
import { focusBack, focusInside, isWritingInTab } from '../lib/focus.ts';
import type { IconName } from '../icons/icons.ts';
import { openInbox } from '../inbox/inbox.ts';
import { addPlugin } from '../manage/manage.ts';
import { openPreview, studioOf } from '../studio/studio.ts';
import { even, focusedPane, toggleZoom, turnTab } from '../panes/tree.ts';
import { activeTab, canSplit, currentLayout, paneCount, setLayout, splitFocused, type Tab } from '../panes/workspace.ts';
import { remember, renaming, showSide, side, showSnack, toggleSide, undo, undos } from '../shell/state.ts';
import { openProjectSettings } from '../settings/open.ts';
import { removeProject } from '../shell/remove-project.ts';
import { closeTab } from '../tabs/kinds.tsx';
import { nameIn, pluginsOn } from '../plugins/registry.ts';
import { canZoom, zoom, zoomBy } from '../shell/zoom.ts';
import { appearance, chooseSeed, chooseTheme, MODES, SEEDS, seedOf, setMode, themeNow, themesOf, type Mode } from '../theme/theme.ts';

// Everything that can be done by name. The palette, the pane keys, menus and buttons all read this
// list, so a shortcut or a name that is shown somewhere is always the real one.

export interface Command {
  id: string;
  name: string;
  icon: IconName;
  /** Other words that find it. */
  also?: string;
  /** It never comes first, and is only found by these. See `Findable`. */
  onlyBy?: { start: string; word: string } | undefined;
  /** It is how things are now. */
  isNow?: boolean;
  /** The key after Control B. */
  key?: string;
  /** It takes the focus somewhere itself, which also ends the pane keys. */
  leaves?: boolean;
  /** Why it cannot be done right now. */
  cannot?: string | false;
  run: () => void;
}

const MODE_COMMANDS: Record<Mode, { name: string; icon: IconName }> = {
  light: { name: 'Use light mode', icon: 'light_mode' },
  dark: { name: 'Use dark mode', icon: 'dark_mode' },
  system: { name: 'Use the mode of the system', icon: 'contrast' },
};

const hasBranches = (chatId: string | null) => engineState().chats.get(chatId ?? '')?.chat.repositories.some(({ worktree, branches }) => worktree && branches?.length) ?? false;

/** In the panel with the branches of the chat, where the focus goes to it. */
function cleanUp(chatId: string) {
  openBranches(chatId);
  openCleanUp(chatId);
}

/** What can be done with one chat: its menu in the sidebar, and the palette for the chat in view. */
export function chatCommands(chatId: string): Command[] {
  const chat = engineState().chats.get(chatId);
  if (!chat) return [];
  return [
    ...(isAtWork(chat)
      ? [{ id: 'stop', name: chat.chat.team?.state === 'working' ? 'Stop all agents' : 'Stop the agent', also: 'cancel interrupt', icon: 'stop', run: () => void stopTurn(chatId) } satisfies Command]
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
    ...(hasBranches(chatId) ? [{ id: 'branches', name: 'Branches of this chat', also: 'pull request git', icon: 'account_tree', leaves: true, run: () => openBranches(chatId) } satisfies Command] : []),
    ...(chat.chat.repositories.length && !chat.chat.byItself ? [{ id: 'clean-up', name: 'Clean up branches', also: 'remove delete old merged git remote', icon: 'delete', leaves: true, run: () => cleanUp(chatId) } satisfies Command] : []),
    ...repositoryCommand({ id: '', kind: 'chat', about: chatId }),
    { id: 'remove', name: 'Remove this chat', also: 'delete', icon: 'delete', run: () => void removeChat(chatId) },
  ];
}

/** What can be done with one project: the menu at its name in the sidebar, and the palette for each of them. */
export function projectCommands(projectId: string, leave?: () => void): Command[] {
  const { projects } = engineState();
  const project = projects.find(({ id, studio }) => id === projectId && !studio);
  if (!project) return [];
  return [
    { id: `settings-of-${projectId}`, name: `Settings of ${project.name}`, also: 'project repository', icon: 'settings', leaves: true, run: () => openProjectSettings(project) },
    { id: `remove-${projectId}`, name: `Remove ${project.name} from Puffin`, also: 'delete close project folder', icon: 'delete', leaves: true, run: () => void removeProject(projectId, leave) },
  ];
}

/** For the chat in view. Accepting and throwing away stay in the chat, next to the reason. */
export function changesCommand({ kind, about }: Tab): Command[] {
  const result = kind === 'chat' && about ? engineState().chats.get(about)?.items.findLast((item) => item.kind === 'result') : undefined;
  if (!result || result.state === 'shown' || result.state === 'thrown-away') return [];
  return [{ id: 'changes', name: 'Show the changes', also: 'diff files review', icon: 'difference', leaves: true, run: () => openChanges(result) }];
}

/** For the chat in view. The key says why there is nothing. */
function asksCommand({ id, kind, about }: Tab): Command {
  const chat = kind === 'chat' && about ? engineState().chats.get(about) : undefined;
  const hasSome = chat?.loaded && !chat.chat.byItself && askRows(chat).length > 0;
  return { id: 'asks', cannot: !hasSome && 'This chat asks nothing.', name: 'Show what this chat asks', also: 'open questions answer approval kept in view', icon: 'help', key: 'Q', leaves: true, run: () => chat && openAsks(id, chat) };
}

/** For the chat in view: the line above its reply box, or what it stands for. */
function workCommand({ id, kind, about }: Tab): Command {
  const chat = kind === 'chat' && about ? engineState().chats.get(about) : undefined;
  const resultId = openResultOf(chat)?.id;
  const isRefused = Boolean(resultId && dealings.get()[resultId]?.problem);
  const { team, result, stop } = chat?.loaded ? workOf(chat, studioOf(about) !== undefined, isRefused) : NO_WORK;
  const place = team?.place ?? result?.place ?? stop?.place;
  return { id: 'work', cannot: !place && 'Nothing in this chat is at work, stopped or ready to accept.', name: 'Go to the work of this chat', also: 'result accept continue stopped team tasks', icon: 'difference', key: 'W', leaves: true, run: () => place && openWork(id, about!, place) };
}

/** For the chat in view, at its message box. */
function branchCommand({ id, kind, about }: Tab): Command {
  const has = kind === 'chat' && hasBranches(about) && !engineState().chats.get(about!)?.chat.byItself;
  return { id: 'branch', cannot: !has && 'This chat has no branch of its own yet.', name: 'Choose the branch to go on with', also: 'switch git separate next message', icon: 'call_split', key: 'G', leaves: true, run: () => openBranchList(id) };
}

/** For a chat with a message box. */
function filesCommand({ id, kind, about }: Tab): Command[] {
  if (kind !== 'chat' || (about && engineState().chats.get(about)?.chat.byItself)) return [];
  return [{ id: 'files-with-message', name: 'Add files to the message', also: 'attach image picture photo video upload screenshot', icon: 'attach_file', leaves: true, run: () => void chooseFiles(id) }, { id: 'links-with-message', cannot: !canRead() && 'This needs the plugin Git, which is off.', name: 'Add an issue or pull request to the message', also: 'link github ticket several', icon: 'adjust', leaves: true, run: () => chooseLinks(id) }];
}

/** For a chat that may not have started. */
function repositoryCommand(tab: Tab): Command[] {
  const place = placeOfTab(tab);
  if (!place || place.cannotAdd || (tab.about && engineState().chats.get(tab.about)?.chat.byItself)) return [];
  return [{ id: 'repository', name: 'Add a repository', also: 'second project folder several', icon: 'folder', leaves: true, run: () => addRepositoryIn(tab) }];
}

/** For the chat in view. */
function limitCommands(tab: Tab): Command[] {
  if (tab.kind !== 'chat') return [];
  const state = engineState();
  const chat = state.chats.get(tab.about ?? '');
  const start = resolve(state, choices.get()[tab.id] ?? lastChoice.get());
  const model = chat ? state.agents.find(({ id }) => id === chat.chat.agentId)?.models.find(({ id }) => id === chat.chat.modelId) : start.model;
  const pick = async (limit: number | null) => {
    if (!chat) choose(tab.id, { stop: { at: limit } });
    else await setLimit(chat.chat.id, limit);
  };
  return limitChoices(chat ? chat.chat.limit : start.limit, (chat && totalUse(chat)?.dollars) ?? 0, whyNoLimit(model)).map(({ limit, isNow, cannot }) => ({
    id: `limit-${limit}`,
    cannot: cannot ?? false,
    isNow,
    name: limit === null ? 'Limit: none' : `Limit: ${limitName(limit).toLowerCase()}`,
    also: 'spending cost money dollars',
    icon: 'pause_circle',
    run: () => void pick(limit),
  }));
}

/** For the chat in view. */
function modeCommands(tab: Tab): Command[] {
  const mode = modeOf(tab);
  return (mode?.all ?? []).map((one) => ({
    id: `permission-${one.id}`,
    cannot: one.cannot ?? false,
    isNow: one.id === mode!.nowId,
    onlyBy: one.kind === 'full' ? { start: one.name.split(' ')[0]!.toLowerCase(), word: 'mode' } : undefined,
    name: `Mode: ${one.name}`,
    also: 'permission access allow',
    icon: MODE_ICONS[one.kind],
    run: () => mode!.pick(one),
  }));
}

/** For the chat in view. */
function specialistCommands(tab: Tab): Command[] {
  const choice = specialistsIn(tab);
  if (!choice) return [];
  return WITH_SPECIALISTS.map(({ id, name }) => ({ id: `specialists-${id}`, isNow: id === choice.now, name: `Specialists: ${name}`, also: 'with team agents', icon: 'groups', run: () => choice.pick(id) }));
}

/** What the plugins that are on can do now. */
const pluginCommands = () =>
  pluginsOn().flatMap(({ id, manifest, half }) => {
    const own = half.commands?.() ?? {};
    return manifest.commands.flatMap((about): Command[] => {
      const one = own[about.id];
      if (!one) return [];
      const { name, also, icon, paneKey } = about;
      return [{ id: nameIn(id, about.id), name, also, icon: iconNamed(icon), leaves: true, ...(paneKey && { key: paneKey.toUpperCase() }), cannot: one.cannot ?? false, run: one.run }];
    });
  });

async function openFolderInNewChat() {
  try {
    const projectId = await openFolder();
    if (!projectId) return;
    const tab = openNewChat();
    choose(tab.id, { projectId });
    focusInside(tab.id);
  } catch (error) {
    showSnack(toProblem(error).message);
  }
}

const TOO_SMALL = 'This pane is too small to split.';
const ONE_PANE = 'There is only one pane.';
const ONE_TAB = 'There is only one tab in this pane.';

/** The commands that work right now. One that cannot do anything is not in the list. */
export const commands = () => allCommands().filter(({ cannot }) => !cannot);

/** A phone shows one thing at a time, so it has no panes and no sidebar to speak of. */
const OF_PANES = new Set(['right', 'down', 'zoom', 'even', 'next', 'previous', 'side']);

/** Also the ones that cannot do anything now, with the reason. */
export function allCommands(): Command[] {
  const layout = currentLayout();
  const tab = activeTab();
  const look = appearance.get();
  const isOnlyTab = focusedPane(layout).tabs.length === 1;
  const last = undos.get().at(-1);
  const all: Command[] = [
    ...(last ? [{ id: 'undo', name: last.name, also: 'undo restore', icon: 'undo', leaves: true, run: () => undo(last) } satisfies Command] : []),
    { id: 'inbox', name: 'Inbox', also: 'needs you waiting questions approvals', icon: 'inbox', key: 'I', leaves: true, run: openInbox },
    asksCommand(tab),
    workCommand(tab),
    branchCommand(tab),
    { id: 'chat', name: 'New chat', icon: 'add', key: 'C', leaves: true, run: newChat },
    { id: 'folder', name: 'Open a folder', also: 'project add', icon: 'folder_open', leaves: true, run: () => void openFolderInNewChat() },
    ...(window.puffin.here.mac === null
      ? [
        { id: 'connect-other', name: 'Connect to another Puffin', also: 'remote mac open device', icon: 'laptop_mac', leaves: true, run: () => asked.set('connect') } satisfies Command,
        ...others.get().map((one): Command => ({ id: `open-other:${one.id}`, name: `Open ${one.name}`, also: 'remote mac puffin', icon: 'laptop_mac', leaves: true, run: () => void window.puffin.openOther(one.id) })),
        ]
      : []),
    { id: 'add-plugin', name: 'Add a plugin', also: 'install extension theme', icon: 'extension', leaves: true, run: addPlugin },
    { id: 'make-plugin', name: 'Make a plugin', also: 'plugin studio new create extension theme panel tool', icon: 'extension', leaves: true, run: () => openPluginStart() },
    { id: 'right', cannot: !canSplit('right') && TOO_SMALL, name: 'Split right', also: 'pane vertical', icon: 'splitscreen_right', key: '|', run: () => splitFocused('right') },
    { id: 'down', cannot: !canSplit('bottom') && TOO_SMALL, name: 'Split down', also: 'pane horizontal bottom', icon: 'splitscreen_bottom', key: '-', run: () => splitFocused('bottom') },
    {
      id: 'zoom',
      cannot: paneCount() === 1 && ONE_PANE,
      name: layout.zoomId ? 'Show all panes' : 'Zoom this pane',
      also: 'zoom maximise full screen',
      icon: layout.zoomId ? 'close_fullscreen' : 'open_in_full',
      key: 'Z',
      run: () => setLayout(toggleZoom(layout, focusedPane(layout).id)),
    },
    { id: 'even', cannot: paneCount() === 1 && ONE_PANE, name: 'Make panes equal', also: 'balance resize same size', icon: 'grid_view', key: '=', run: () => setLayout(even(layout)) },
    { id: 'next', cannot: isOnlyTab && ONE_TAB, name: 'Next tab', icon: 'arrow_forward', key: ']', run: () => setLayout(turnTab(layout, 1)) },
    { id: 'previous', cannot: isOnlyTab && ONE_TAB, name: 'Previous tab', icon: 'arrow_back', key: '[', run: () => setLayout(turnTab(layout, -1)) },
    { id: 'close', name: 'Close this tab', icon: 'close', key: 'X', run: () => closeTab(tab) },
    { id: 'side', name: side.get().isOpen ? 'Hide the sidebar' : 'Show the sidebar', also: 'toggle panel', icon: 'dock_to_right', key: 'S', run: toggleSide },
    ...(tab.kind === 'chat' && tab.about ? chatCommands(tab.about) : []),
    ...changesCommand(tab),
    ...filesCommand(tab),
    ...(tab.kind === 'chat' && studioOf(tab.about) ? [{ id: 'preview', name: 'Show the preview of this plugin', also: 'plugin studio live', icon: 'visibility', leaves: true, run: () => openPreview(tab.about!) } satisfies Command] : []),
    ...modeCommands(tab),
    ...(tab.about === null ? repositoryCommand(tab) : []),
    ...limitCommands(tab),
    ...specialistCommands(tab),
    ...pluginCommands(),
    ...engineState().projects.flatMap(({ id }) => projectCommands(id)),
    ...(window.puffin.here.zoom
      ? ([
        { id: 'zoom-in', cannot: !canZoom(1) && 'This is as large as it goes.', name: 'Zoom in', also: 'larger bigger text size', icon: 'search', run: () => zoomBy(1) },
        { id: 'zoom-out', cannot: !canZoom(-1) && 'This is as small as it goes.', name: 'Zoom out', also: 'smaller text size', icon: 'search', run: () => zoomBy(-1) },
        { id: 'actual-size', cannot: zoom.get() === 1 && 'This is the actual size.', name: 'Actual size', also: 'zoom reset 100%', icon: 'search', run: () => zoom.set(1) },
        ] satisfies Command[])
      : []),
    ...MODES.filter((mode) => mode !== look.mode).map(
      (mode): Command => ({ id: `mode-${mode}`, ...MODE_COMMANDS[mode], also: 'change theme appearance night day', run: () => setMode(mode) }),
    ),
    ...themesOf(engineState().plugins)
      .filter(({ id }) => id !== look.theme)
      .map(({ id, name }): Command => ({ id: `theme-${id}`, name: `Use the ${name} theme`, also: 'change appearance', icon: 'palette', run: () => chooseTheme(id) })),
    ...SEEDS.filter(({ seed }) => seed !== seedOf(look, themeNow.get())).map(
      ({ name, seed }): Command => ({ id: `colour-${name}`, name: `Use the colour ${name}`, also: 'change theme color appearance', icon: 'palette', run: () => chooseSeed(seed) }),
    ),
  ];
  return isPhone() ? all.filter(({ id }) => !OF_PANES.has(id)) : all;
}

/** Runs a command and leaves the focus where it was useful. */
export function run(command: Command) {
  remember(`cmd:${command.id}`);
  const wasWriting = isWritingInTab();
  command.run();
  if (!command.leaves) focusBack(wasWriting);
}
