import { askedBy, toProblem, type Plugin } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { describeUse } from '../chat/Work.tsx';
import { request } from '../client.ts';
import { Switch } from '../components/Switch.tsx';
import { useProblem } from '../lib/problems.ts';
import { plural } from '../lib/text.ts';

/** For a plugin that can ask the agent of the user: whether Puffin asks first, and what it used. Only the user chooses. */
export function AsksAgent({ plugin: { id: pluginId, manifest, outside } }: { plugin: Plugin }) {
  const [problem, setProblem] = useProblem();
  if (!askedBy(manifest.permissions).has('agents:ask')) return null;
  const { hash, asksFirst, asked } = outside!;
  const set = (next: boolean) => {
    setProblem(null);
    request('setPluginAsksFirst', { pluginId, hash, asksFirst: next }).catch((error: unknown) => setProblem(toProblem(error)));
  };
  return (
    <>
      <h3>Asking your agent</h3>
      <div className="setting">
        <span>
          Ask before it uses an agent
          <small className="dim">Off: it can ask after any click in its panel, still sealed off and at most 20 times an hour.</small>
        </span>
        <Switch isOn={asksFirst} label="Ask before it uses an agent" onChange={set} />
      </div>
      {asked && (
        <p className="dim">
          It asked {plural(asked.count, 'question')} since you added it: {describeUse(asked.usage)}.
        </p>
      )}
      {problem && <Notice problem={problem} />}
    </>
  );
}
