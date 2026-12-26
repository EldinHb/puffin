import { useState } from 'react';
import { toProblem, type Outside, type PluginProposal } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { drawNow, focusTab } from '../lib/focus.ts';
import { useProblem } from '../lib/problems.ts';
import { say } from '../shell/state.ts';
import { Found } from './Found.tsx';

interface Looked {
  id: string;
  name: string;
  outside: Outside;
}

/** Looks where the plugin came from. When its files here are damaged and the same ones are there, they are put back, and there is nothing left to choose: null. */
export async function lookAgain({ id, name, outside }: Looked): Promise<PluginProposal | null> {
  const { proposal } = await request('lookForUpdate', { pluginId: id });
  if (proposal.hash !== outside.hash || !proposal.mayInstall || proposal.needsYes) return proposal;
  await request('installPlugin', { proposalId: proposal.id });
  say(`${name} is repaired`);
  keepFocus();
  return null;
}

/** What had the focus can be gone with the damage. */
function keepFocus() {
  drawNow();
  if (document.activeElement === document.body) focusTab();
}

/** What is said after the user took what was found. */
export function sayTaken({ id, outside }: Looked, { manifest, hash, before }: PluginProposal, takenId: string) {
  const { name, version } = manifest!;
  say(takenId !== id && !before ? `${name} is added` : hash === outside.hash ? `${name} is repaired` : `${name} now uses version ${version}`);
  keepFocus();
}

/** For a plugin whose files here are damaged. Other files than it had are not put in without a word: the user sees what they are. */
export function Repair(plugin: Looked) {
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();
  const [proposal, setProposal] = useState<PluginProposal | null>(null);

  const repair = async () => {
    if (isBusy) return;
    setBusy(true);
    setProblem(null);
    setProposal(null);
    try {
      setProposal(await lookAgain(plugin));
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(false);
  };

  return (
    <>
      <button type="button" className="tonal own" aria-disabled={isBusy || undefined} onClick={() => void repair()}>
        Repair
      </button>
      {isBusy && <p role="status">Getting its files again…</p>}
      {problem && <Notice problem={problem} />}
      {proposal && <Found key={proposal.id} proposal={proposal} askedId={plugin.id} onDone={(takenId) => sayTaken(plugin, proposal, takenId)} />}
    </>
  );
}
