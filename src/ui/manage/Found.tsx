import { useState } from 'react';
import { toProblem, type PluginProposal } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useProblem } from '../lib/problems.ts';
import { Rights } from './Rights.tsx';

/** What Puffin found where a plugin comes from, and the way to take it. What wants more than you agreed to asks at once. */
export function Found({ proposal, isKept = false, onDone }: { proposal: PluginProposal; /** The user goes to a version that Puffin still has. */ isKept?: boolean; onDone: (pluginId: string) => void }) {
  const { manifest, findings, isSame, mayInstall, needsYes, before } = proposal;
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

  return (
    <div className="found">
      {isSame ? (
        <p role="status">You have the newest version.</p>
      ) : (
        <p role="status">
          {manifest && <b>{`${manifest.name} ${manifest.version}`}</b>} {mayInstall ? (isKept && before ? `may do more than ${before.version}, which you use now.` : before ? `is there. You have ${before.version}.` : 'can be added.') : manifest ? 'cannot be added.' : 'This cannot be added.'}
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
      {problem && !isAsking && <Notice problem={problem} />}
      {mayInstall && (
        <button type="button" className="filled" aria-disabled={isBusy || undefined} onClick={() => (needsYes ? setAsking(true) : isBusy || void install())}>
          {needsYes ? 'See what it wants' : 'Update'}
        </button>
      )}
      {isAsking && manifest && <Rights proposal={proposal} isKept={isKept} manifest={manifest} isBusy={isBusy} problem={problem} onYes={() => void install()} onClose={() => setAsking(false)} />}
    </div>
  );
}
