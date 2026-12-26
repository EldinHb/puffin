import { useState } from 'react';
import { toProblem, type Outside, type PluginProposal } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { drawNow, focusTab } from '../lib/focus.ts';
import { useProblem } from '../lib/problems.ts';
import { say } from '../shell/state.ts';
import { Found } from './Found.tsx';

/** Gets the files of a damaged plugin again. The same ones go straight in, and of others the user sees first what they are. */
export function Repair({ pluginId, name, outside }: { pluginId: string; name: string; outside: Outside }) {
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();
  const [proposal, setProposal] = useState<PluginProposal | null>(null);

  const done = (said: string) => {
    say(said);
    drawNow();
    if (document.activeElement === document.body) focusTab(); // The button is gone.
  };
  const repair = async () => {
    if (isBusy) return;
    setBusy(true);
    setProblem(null);
    setProposal(null);
    try {
      const { proposal: found } = await request('lookForUpdate', { pluginId });
      if (found.hash === outside.hash && found.mayInstall && !found.needsYes) {
        await request('installPlugin', { proposalId: found.id });
        done(`${name} is installed again`);
      } else setProposal(found);
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(false);
  };

  return (
    <>
      <button type="button" className="tonal own" aria-disabled={isBusy || undefined} onClick={() => void repair()}>
        Install it again
      </button>
      {isBusy && <p role="status">Getting its files again…</p>}
      {problem && <Notice problem={problem} />}
      {proposal && <Found key={proposal.id} proposal={proposal} onDone={() => done(`${name} now uses version ${proposal.manifest!.version}`)} />}
    </>
  );
}
