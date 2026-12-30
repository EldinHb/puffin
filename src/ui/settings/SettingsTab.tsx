import type { ReactNode } from 'react';
import { PullSettings } from '../plugins/git/PullSettings.tsx';
import type { Tab } from '../panes/workspace.ts';
import { Appearance } from './Appearance.tsx';
import { KeptFiles } from './KeptFiles.tsx';
import { Keyboard } from './Keyboard.tsx';
import { Links } from './Links.tsx';
import { NewChats } from './NewChats.tsx';
import { pluginOf, type SettingsPage } from './pages.ts';
import { Notifications } from './Notifications.tsx';
import { PluginSettings } from './PluginSettings.tsx';
import { Projects } from './Projects.tsx';
import { Prompts } from './Prompts.tsx';
import { Safeguards } from './Safeguards.tsx';
import { Specialists } from './Specialists.tsx';

const PAGES: Record<SettingsPage, () => ReactNode> = { look: Appearance, start: NewChats, safeguards: Safeguards, specialists: Specialists, prompts: Prompts, projects: Projects, pulls: PullSettings, browser: Links, notices: Notifications, kept: KeptFiles, keys: Keyboard };

export function SettingsTab({ tab }: { tab: Tab }) {
  const pluginId = pluginOf(tab.about!);
  const Page = PAGES[tab.about as SettingsPage];
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Settings">
      <div className="col page">
        {pluginId ? <PluginSettings pluginId={pluginId} /> : <Page />}
      </div>
    </div>
  );
}
