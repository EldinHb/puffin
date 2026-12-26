import type { TabProps, TabType, WindowPlugin } from '../../../plugin-api/index.ts';
import { toProblem, type Plugin } from '../../../protocol/index.ts';
import { engineState, request } from '../../client.ts';
import { focusInside } from '../../lib/focus.ts';
import { showSnack, useCategories } from '../../shell/state.ts';
import { activeTab, openTab } from '../../panes/workspace.ts';
import { isRecord } from '../../lib/check.ts';
import { keepFor } from '../kept.ts';
import { nameIn } from '../registry.ts';
import { useWhere, whereNow } from '../where.ts';
import { Panel, type Origin } from './Panel.tsx';
import type { PanelPlace } from './panels.ts';

// A plugin from outside has no code in the window. This makes its half from the manifest, so that the rail,
// the tabs, the palette and the pane keys do not know the difference.

const known = new Map<string, WindowPlugin>();

/** The same one for as long as the version is the same, or its panels would begin again. */
export function outsideWindow(plugin: Plugin): WindowPlugin | undefined {
  const key = `${plugin.id} ${plugin.outside!.hash}`;
  const half = known.get(key) ?? make(plugin);
  known.set(key, half);
  return half;
}

/** Where the user is: the chat in view with its project, or else the project of the lists in the sidebar. */
export function originNow(): Origin {
  const { kind, about } = activeTab();
  const chat = kind === 'chat' ? engineState().chats.get(about ?? '')?.chat : undefined;
  const same = !chat && about !== null && kind.includes('.') ? readOrigin(about) : null;
  return chat ? { projectId: chat.projectId, chatId: chat.id } : (same ?? { projectId: whereNow().project?.id ?? null, chatId: null });
}

/** What the tab is about: where it was opened, and which text it got. Opening it there again goes to the same tab. */
const aboutOf = ({ projectId, chatId }: Origin, text: string | null) => ['at', projectId ?? '', chatId ?? '', text === null ? '' : hashOf(text)].join('/');

function readOrigin(about: string): Origin | null {
  const [mark, projectId, chatId] = about.split('/');
  return mark === 'at' ? { projectId: projectId || null, chatId: chatId || null } : null;
}

const hashOf = (text: string) => [...text].reduce((sum, one) => (Math.imul(sum, 31) + one.codePointAt(0)!) | 0, text.length).toString(36);

const isThere = ({ projectId, chatId }: Origin) => {
  const { projects, chats } = engineState();
  return (projectId === null || projects.some(({ id }) => id === projectId)) && (chatId === null || chats.has(chatId));
};

interface Opening {
  /** What it gets to show, such as a block of code. */
  text?: string | null;
  /** Where the user is, unless what they clicked is about another chat. */
  origin?: Origin;
  /** Next to what they read. */
  isBeside?: boolean;
}

/** Opens a tab of a plugin. */
export function openPanel(plugin: Plugin, tabId: string, { text = null, origin = originNow(), isBeside = false }: Opening = {}) {
  const kind = nameIn(plugin.id, tabId);
  const about = aboutOf(origin, text);
  if (text !== null) keepFor(kind, about, { text });
  focusInside(openTab(kind, about, { isBeside }).id);
}

/** Where a notification of its code leads: a category or tab of it. Null when it has no screen. */
export function placeOfPlugin({ id: pluginId, manifest }: Plugin): PanelPlace | null {
  const category = manifest.categories.find(({ panel }) => panel);
  if (category) return { pluginId, tabId: category.id, about: '' };
  const tab = manifest.tabs.find(({ panel }) => panel);
  return tab ? { pluginId, tabId: tab.id, about: aboutOf(originNow(), null) } : null;
}

/** A command that its code does. What goes wrong there is for the user; the engine names the plugin. */
async function runCommand(pluginId: string, commandId: string) {
  try {
    await request('runPluginCommand', { pluginId, commandId, ...originNow() });
  } catch (error) {
    const { message, fix } = toProblem(error);
    showSnack([message, fix].filter(Boolean).join(' '));
  }
}

function make(plugin: Plugin): WindowPlugin {
  const { id: pluginId, manifest } = plugin;
  const tabs = manifest.tabs.flatMap(({ id, name, panel }): [string, TabType][] => {
    if (!panel) return [];
    const View = ({ about, isInView, kept }: TabProps) => (
      <Panel plugin={plugin} file={panel} origin={readOrigin(about) ?? { projectId: null, chatId: null }} text={isRecord(kept) && typeof kept.text === 'string' ? kept.text : null} isInView={isInView} opens={{ pluginId, tabId: id, about }} />
    );
    return [[id, {
      title: () => name,
      exists: (about) => {
        const origin = readOrigin(about);
        return origin !== null && isThere(origin);
      },
      choices: () => [{ text: name, sub: `Of the plugin ${manifest.name}`, run: () => openPanel(plugin, id) }],
      closed: () => null,
      View,
    }]];
  });
  const sidebars = manifest.categories.flatMap(({ id, panel }): [string, () => React.ReactNode][] => (panel ? [[id, () => <InSidebar plugin={plugin} file={panel} tabId={id} />]] : []));
  return {
    id: pluginId,
    tabs: Object.fromEntries(tabs),
    sidebars: Object.fromEntries(sidebars),
    commands: () => Object.fromEntries(manifest.commands.flatMap(({ id, opens, runs }): [string, { run: () => void }][] => {
      if (opens) return [[id, { run: () => openPanel(plugin, opens) }]];
      return runs ? [[id, { run: () => void runCommand(pluginId, id) }]] : [];
    })),
  };
}

/** In the sidebar it is about the project that the other lists show too. */
export function InSidebar({ plugin, file, tabId, children }: { plugin: Plugin; file: string; /** The id of its category. Null in the place of a list of Puffin. */ tabId: string | null; children?: React.ReactNode }) {
  const { isOpen } = useCategories();
  const { project, chat } = useWhere();
  return (
    <div className="sidepanel">
      <Panel plugin={plugin} file={file} origin={{ projectId: project?.id ?? null, chatId: chat?.id ?? null }} isInView={isOpen} opens={tabId === null ? null : { pluginId: plugin.id, tabId, about: '' }}>
        {children}
      </Panel>
    </div>
  );
}
