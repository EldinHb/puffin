import { MOST_TEXT } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { iconNamed } from '../../icons/named.ts';
import { pluginsOn } from '../registry.ts';
import { openPanel } from './half.tsx';

/** On a code block: opens it in the tab of a plugin that knows this kind of code. */
export function BlockButtons({ code, language }: { code: string; language: string }) {
  const plugins = useEngine((state) => state.plugins);
  if (!language || code.length > MOST_TEXT) return null;
  return pluginsOn({ plugins }).flatMap((plugin) =>
    plugin.manifest.blocks.flatMap(({ kinds, opens }) => {
      const tab = plugin.outside && kinds.includes(language.toLowerCase()) && plugin.manifest.tabs.find(({ id }) => id === opens);
      if (!tab) return [];
      const name = `Open in ${tab.name}`;
      return (
        <button key={`${plugin.id}.${opens}`} type="button" className="icon" aria-label={name} data-tip={name} onClick={() => openPanel(plugin, opens, { text: code, isBeside: true })}>
          <Icon name={iconNamed(tab.icon)} />
        </button>
      );
    }),
  );
}
