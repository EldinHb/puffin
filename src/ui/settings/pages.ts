import type { Plugin } from '../../protocol/index.ts';
import type { IconName } from '../icons/icons.ts';
import { iconOf } from '../manage/manage.ts';

export const SETTINGS = [
  { id: 'look', name: 'Appearance', icon: 'palette', also: 'theme colour color mode dark light' },
  { id: 'start', name: 'New chats', icon: 'forum', also: 'permission mode default ask plan auto full access spending limit cost money' },
  { id: 'safeguards', name: 'Safeguards', icon: 'shield', also: 'auto permission push post safety ask ask before' },
  { id: 'specialists', name: 'Specialists', icon: 'groups', also: 'team agents designer frontend backend tester reviewer security roles subagents alone by itself' },
  { id: 'prompts', name: 'Prompts', icon: 'bookmark', also: 'reuse saved texts templates snippets' },
  { id: 'projects', name: 'Projects', icon: 'folder', also: 'repositories tests test command setup copy files sandbox allowed network addresses permissions' },
  { id: 'browser', name: 'Browser', icon: 'web', also: 'links open web own default safari chrome' },
  { id: 'notices', name: 'Notifications', icon: 'notifications', also: 'notify alert message system banner' },
  { id: 'remote', name: 'Remote', icon: 'devices', also: 'phone tablet iphone ipad android tailscale pair device connect another mac qr access' },
  { id: 'kept', name: 'Kept files', icon: 'history', also: 'disk room space full deleted removed replaced restore recover storage trash bin' },
  { id: 'keys', name: 'Keyboard', icon: 'keyboard', also: 'shortcuts keys' },
] as const satisfies { id: string; name: string; icon: IconName; also: string }[];

/** What agents do with pull requests. It is of the plugin Git, so it goes with it. */
const PULLS = { id: 'pulls', name: 'Pull requests', tab: 'What is allowed', icon: 'merge', also: 'github agents review comments push answer allowed safe' } as const;

export type SettingsPage = (typeof SETTINGS)[number]['id'] | typeof PULLS.id;

export interface Page {
  id: string;
  name: string;
  /** For the name of its tab, where another tab has that name. */
  tab?: string;
  icon: IconName;
  also: string;
}

const OF_PLUGIN = 'plugin:';
export const pageOf = (pluginId: string) => OF_PLUGIN + pluginId;
/** Null for a page of Puffin itself. */
export const pluginOf = (page: string) => (page.startsWith(OF_PLUGIN) ? page.slice(OF_PLUGIN.length) : null);

/** With one for each plugin from outside that has something to choose. */
export const settingsPages = (plugins: Plugin[]): Page[] => [
  // From another device links open in the browser of that device, so there is nothing to choose about them.
  ...SETTINGS.filter(({ id }) => id !== 'browser' || !globalThis.window?.puffin?.afar).flatMap((page): Page[] => (page.id === 'projects' && plugins.some(({ id, isOn }) => id === 'git' && isOn) ? [page, PULLS] : [page])),
  ...plugins.flatMap(({ id, isOn, outside, manifest }) => (isOn && outside && manifest.settings.length ? [{ id: pageOf(id), name: manifest.name, icon: iconOf(manifest), also: 'plugin settings' }] : [])),
];
