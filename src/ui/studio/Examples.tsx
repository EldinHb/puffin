import { choose, drafts, setDraft } from '../chat/drafts.ts';
import { useStart } from '../chat/Composer.tsx';
import { writeOn } from '../chat/prompts.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { iconOf } from '../manage/manage.ts';
import { tabById } from '../panes/workspace.ts';
import { openMenu } from '../shell/state.ts';
import { canChange, changePlugin, madeIn } from './studio.ts';

const EXAMPLES: { name: string; icon: IconName; text: string }[] = [
  { name: 'A theme', icon: 'palette', text: 'A theme like an old paper map: soft sand colours, dark green for what I can click, and a serif font for headings.' },
  { name: 'A panel', icon: 'grid_view', text: 'A panel that shows how large each build is, from dist/stats.json, with the largest files on top.' },
  { name: 'A tool for agents', icon: 'build', text: 'A tool with which my agents keep the decisions we make in this project, and find them again.' },
];
const isExample = (text: string) => EXAMPLES.some((one) => one.text === text);

/** Ways to begin a plugin. An example goes in the message box, where it can still be changed. */
export function Examples({ tabId }: { tabId: string }) {
  const { project } = useStart(tabId);
  const plugins = useEngine((state) => state.plugins).filter(canChange);
  if (project) return null; // It goes on with what is there.

  const write = (text: string) => {
    const typed = drafts.get()[tabId]?.trim() ?? '';
    setDraft(tabId, typed && !isExample(typed) ? `${typed}\n\n${text}` : text);
    writeOn(tabById(tabId)!);
  };
  return (
    <div className="examples" role="group" aria-label="Ways to begin">
      {EXAMPLES.map(({ name, icon, text }) => (
        <button key={name} type="button" className="tonal" onClick={() => write(text)}>
          <Icon name={icon} />
          {name}
        </button>
      ))}
      {plugins.length > 0 && (
        <button
          type="button"
          className="tonal"
          aria-haspopup="menu"
          onClick={(event) =>
            openMenu(
              event.currentTarget,
              'Start from a plugin',
              plugins.map((plugin) => ({
                text: plugin.manifest.name,
                sub: madeIn(plugin) ? 'Made here. Goes on in its chat' : 'Makes a copy that is yours',
                icon: iconOf(plugin.manifest),
                run: () => (madeIn(plugin) ? changePlugin(plugin) : choose(tabId, { studio: { from: plugin.id }, projectId: null })),
              })),
            )
          }
        >
          <Icon name="extension" />
          One I have
          <Icon name="keyboard_arrow_down" />
        </button>
      )}
    </div>
  );
}
