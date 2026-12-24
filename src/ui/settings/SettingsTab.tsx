import type { Tab } from '../panes/workspace.ts';
import { Appearance } from './Appearance.tsx';
import { Keyboard } from './Keyboard.tsx';

export function SettingsTab({ tab }: { tab: Tab }) {
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Settings">
      <div className="col page">{tab.about === 'keys' ? <Keyboard /> : <Appearance />}</div>
    </div>
  );
}
