import { SENDS_WITHOUT, toProblem, type Plugin, type PluginTool, type ToolChoice } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { useProblem } from '../lib/problems.ts';
import { openMenu } from '../shell/state.ts';

const NAMES: [ToolChoice, string][] = [
  ['mode', 'As the chat’s mode says'],
  ['always', 'Ask every time'],
  ['once', 'Ask once per chat'],
  ['never', 'Don’t ask'],
  ['off', 'Off'],
];
const canSend = ({ onlyReads, fetches }: PluginTool) => !onlyReads && fetches === undefined;

/** Whether agents ask before they use a tool of a plugin. Only the user chooses, and no plugin can see it. */
export function ToolChoices({ plugin: { id: pluginId, manifest, outside } }: { plugin: Plugin }) {
  const [problem, setProblem] = useProblem();
  const tools = manifest.permissions.includes('agents:tools') ? (manifest.agent?.tools ?? []) : [];
  if (!tools.length) return null;
  const set = (tool: string, choice: ToolChoice) => {
    setProblem(null);
    request('setPluginTool', { pluginId, hash: outside!.hash, tool, choice }).catch((error: unknown) => setProblem(toProblem(error)));
  };
  return (
    <>
      <h3>When agents use its tools</h3>
      <ul className="plainlist">
        {tools.map((tool) => {
          const { name, title } = tool;
          const now = outside!.tools[name] ?? 'mode';
          const chosen = NAMES.find(([one]) => one === now)![1];
          return (
            <li key={name}>
              <span>
                {title}
                {now === 'never' && canSend(tool) && <small className="dim block">{SENDS_WITHOUT}</small>}
              </span>
              <button
                type="button"
                className="tonal"
                aria-haspopup="menu"
                aria-label={`${title}: ${chosen}`}
                onClick={(event) => openMenu(event.currentTarget, title, NAMES.map(([choice, text]) => ({ text, ...(choice === 'never' && canSend(tool) && { sub: SENDS_WITHOUT }), checked: choice === now, run: () => set(name, choice) })))}
              >
                {chosen}
              </button>
            </li>
          );
        })}
      </ul>
      {problem && <Notice problem={problem} />}
      <p className="dim">This holds in every chat and every scheduled run. While an agent plans, only a tool that only reads works.</p>
    </>
  );
}
