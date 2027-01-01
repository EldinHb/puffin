import type { ReactNode } from 'react';
import { Waits } from '../components/Waits.tsx';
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
import { Remote } from './Remote.tsx';
import { Projects } from './Projects.tsx';
import { Prompts } from './Prompts.tsx';
import { Safeguards } from './Safeguards.tsx';
import { Specialists } from './Specialists.tsx';

const PAGES: Record<SettingsPage, () => ReactNode> = { look: Appearance, start: NewChats, safeguards: Safeguards, specialists: Specialists, prompts: Prompts, projects: Projects, pulls: PullSettings, browser: Links, notices: Notifications, remote: Remote, kept: KeptFiles, keys: Keyboard };

const OF_THIS_DEVICE = ['look', 'keys', 'notices', 'browser'];

export function SettingsTab({ tab }: { tab: Tab }) {
  const pluginId = pluginOf(tab.about!);
  const Page = PAGES[tab.about as SettingsPage];
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Settings">
      {/* What the engine keeps does not wait for a connection. How this device looks and what it knows itself does. */}
      {OF_THIS_DEVICE.includes(tab.about!) ? (
        <div className="col page">
          <Page />
        </div>
      ) : (
        <Waits className="col page" note="You can change settings as soon as the connection is back.">
          {pluginId ? <PluginSettings pluginId={pluginId} /> : <Page />}
        </Waits>
      )}
    </div>
  );
}
