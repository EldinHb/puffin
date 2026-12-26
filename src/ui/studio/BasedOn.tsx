import { choices, choose } from '../chat/drafts.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { focusInside } from '../lib/focus.ts';
import { useStore } from '../lib/store.ts';

/** The plugin that a new one starts from. */
export function BasedOn({ tabId }: { tabId: string }) {
  const from = useStore(choices, (all) => all[tabId]?.studio?.from);
  const name = useEngine((state) => state.plugins.find(({ id }) => id === from)?.manifest.name);
  if (!name) return null;
  return (
    <div className="about">
      <span className="sourcelink" data-tip="It becomes your own plugin, and gets no updates from where the other one came from">
        <Icon name="extension" />
        <span>A copy of {name}</span>
      </span>
      <button
        type="button"
        className="icon"
        aria-label={`Do not start from ${name}`}
        data-tip="Start with nothing"
        onClick={() => {
          choose(tabId, { studio: { from: null }, projectId: null });
          focusInside(tabId);
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
