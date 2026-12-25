import type { IconName } from '../icons/icons.ts';

export const SETTINGS = [
  { id: 'look', name: 'Appearance', icon: 'palette', also: 'theme colour color mode dark light' },
  { id: 'start', name: 'New chats', icon: 'forum', also: 'permission mode default ask plan auto full access spending limit cost money' },
  { id: 'prompts', name: 'Prompts', icon: 'bookmark', also: 'reuse saved texts templates snippets' },
  { id: 'projects', name: 'Projects', icon: 'folder', also: 'repositories tests test command setup copy files sandbox allowed network addresses permissions' },
  { id: 'notices', name: 'Notifications', icon: 'notifications', also: 'notify alert message system banner' },
  { id: 'kept', name: 'Kept files', icon: 'history', also: 'disk room space full deleted removed replaced restore recover storage trash bin' },
  { id: 'plugins', name: 'Plugins', icon: 'extension', also: 'tools turn off on disable files search terminal git github' },
  { id: 'keys', name: 'Keyboard', icon: 'keyboard', also: 'shortcuts keys' },
] as const satisfies { id: string; name: string; icon: IconName; also: string }[];

export type SettingsPage = (typeof SETTINGS)[number]['id'];
