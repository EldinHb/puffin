import type { IconName } from '../icons/icons.ts';

export const SETTINGS = [
  { id: 'look', name: 'Appearance', icon: 'palette', also: 'theme colour color mode dark light' },
  { id: 'projects', name: 'Projects', icon: 'folder', also: 'allowed network addresses permissions' },
  { id: 'keys', name: 'Keyboard', icon: 'keyboard', also: 'shortcuts keys' },
] as const satisfies { id: string; name: string; icon: IconName; also: string }[];

export type SettingsPage = (typeof SETTINGS)[number]['id'];
