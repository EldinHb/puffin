import type { Plugin, Shown } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { FixedIcon } from '../../components/Icon.tsx';
import { iconInSlot } from '../../icons/named.ts';
import { cx } from '../../lib/text.ts';
import { isDrawnHere, pluginsOn } from '../registry.ts';
import { useWhere } from '../where.ts';
import { openPanel } from './half.tsx';

// The small places that the code of plugins fills. Puffin draws them and always says whose they are, so
// that a line can never pass for something that Puffin says itself. The icons are fixed, because the theme of the
// same plugin could draw another one as a check mark.

const isFilled = ({ text, icon }: Shown) => text !== '' || icon !== null;

/** What the code of a plugin shows on its own category, for the project of the lists in the sidebar. */
export function useBadge(category: string): Shown | undefined {
  const projectId = useWhere().project?.id;
  const [pluginId, id] = category.split('.');
  return useEngine(({ plugins }) => {
    const plugin = plugins.find((one) => one.id === pluginId && one.isOn && isDrawnHere(one));
    const slot = plugin?.manifest.slots.find((one) => one.where === 'category' && one.category === id);
    return slot && plugin?.outside?.shown.find((one) => one.slot === slot.id && one.projectId === projectId && isFilled(one));
  });
}

export function Badge({ badge: { text, icon, tone } }: { badge: Shown }) {
  return (
    <span className={cx('badge', 'of-plugin', tone)} aria-hidden="true">
      {text || <FixedIcon name={iconInSlot(icon)} />}
    </span>
  );
}

interface Line {
  plugin: Plugin;
  shown: Shown;
  opens: string | undefined;
}

function linesAt(plugins: Plugin[], where: 'reply' | 'result', projectId: string, chatId: string): Line[] {
  return pluginsOn({ plugins }).flatMap((plugin) =>
    plugin.manifest.slots.flatMap((slot): Line[] => {
      if (slot.where !== where) return [];
      const own = plugin.outside?.shown.filter((one) => one.slot === slot.id && one.projectId === projectId && isFilled(one)) ?? [];
      // What it says of this chat comes before what it says of all of them.
      const shown = own.find((one) => one.chatId === chatId) ?? own.find((one) => one.chatId === null);
      return shown ? [{ plugin, shown, opens: slot.opens }] : [];
    }),
  );
}

/** The lines of plugins at the reply box or on the result of a chat. */
export function PluginLines({ where, projectId, chatId }: { where: 'reply' | 'result'; projectId: string; chatId: string }) {
  const plugins = useEngine((state) => state.plugins);
  const lines = linesAt(plugins, where, projectId, chatId);
  if (!lines.length) return null;
  return (
    <ul className="pluginlines" aria-label="From plugins">
      {lines.map(({ plugin, shown: { slot, text, icon, tone }, opens }) => {
        const { name } = plugin.manifest;
        const line = (
          <>
            <FixedIcon name={iconInSlot(icon)} />
            <small>{name}</small>
            {text && <span className={tone}>{text}</span>}
          </>
        );
        const tip = `${text ? `${text}. ` : ''}From the plugin ${name}`;
        return (
          <li key={`${plugin.id}.${slot}`}>
            {opens ? (
              <button type="button" data-tip={tip} onClick={() => openPanel(plugin, opens, { origin: { projectId, chatId }, isBeside: true })}>
                {line}
              </button>
            ) : (
              <span className="line" data-tip={tip}>
                {line}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
