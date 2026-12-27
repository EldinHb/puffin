import { useState } from 'react';
import { toProblem, type PluginProposal } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useProblem } from '../lib/problems.ts';
import { notUpdate, useOther } from './other.ts';
import { Choices, Rights } from './Rights.tsx';

/** What Puffin found where a plugin comes from, and the way to take it. What wants more than you agreed to asks at once. */
export function Found({ proposal, isKept = false, askedId, onDone }: { proposal: PluginProposal; /** The user goes to a version that Puffin still has. */ isKept?: boolean; /** Of the plugin of which they looked for an update. */ askedId?: string; onDone: (pluginId: string) => void }) {
  const { manifest, findings, isSame, mayInstall, needsYes, before } = proposal;
  // The files of the version in use are damaged, and these are the same ones, whole.
  const isRepair = useEngine(({ plugins }) => !isSame && before !== null && plugins.find(({ id }) => id === manifest?.id)?.outside?.hash === proposal.hash);
  const other = useOther(proposal, askedId);
  const [isAsking, setAsking] = useState(mayInstall && needsYes);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();

  const install = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const { pluginId } = await request('installPlugin', { proposalId: proposal.id });
      setAsking(false);
      onDone(pluginId);
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(false);
  };

  const has = before && (before.version === manifest?.version ? 'the version that you use now, which has the same number' : `${before.version}, which you use now`);
  const what =
    !mayInstall ? (manifest ? 'cannot be added.' : 'This cannot be added.')
    : isRepair ? 'is the version that you use now, and its files in Puffin are damaged. This puts them back as they were. It may do nothing more.'
    : !before ? 'can be added.'
    : isKept && needsYes ? `may do more than ${has}.`
    : before.version === manifest?.version ? 'is there with other files than you have, under the same number.'
    : `is there. You have ${before.version}.`;

  return (
    <div className="found">
      {other && <p role="status">{notUpdate(manifest!.name, other)}</p>}
      {isSame ? (
        <p role="status">{other ? `You have the newest version of ${manifest!.name}.` : 'You have the newest version.'}</p>
      ) : (
        <p role="status">
          {manifest && <b>{`${manifest.name} ${manifest.version}`}</b>} {what}
        </p>
      )}
      {findings.length > 0 && !isSame && (
        <ul className="findings" aria-label="What Puffin found">
          {findings.map(({ level, where, message }) => (
            <li key={`${where} ${message}`}>
              <Icon name="error" className={level === 'error' ? 'problem' : undefined} />
              <span>
                {message}
                {where && <code>{where}</code>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {mayInstall && !needsYes && <Choices proposal={proposal} />}
      {problem && !isAsking && <Notice problem={problem} />}
      {mayInstall && (
        <button type="button" className="filled" aria-disabled={isBusy || undefined} onClick={() => (needsYes ? setAsking(true) : isBusy || void install())}>
          {needsYes ? 'See what it wants' : isRepair ? 'Repair' : 'Update'}
        </button>
      )}
      {isAsking && manifest && <Rights proposal={proposal} other={other} isKept={isKept} manifest={manifest} isBusy={isBusy} problem={problem} onYes={() => void install()} onClose={() => setAsking(false)} />}
    </div>
  );
}
