import { useRef, useState, type FormEvent } from 'react';
import { toProblem, type PluginProposal } from '../../protocol/index.ts';
import { openPluginStart } from '../chat/actions.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { useProblem } from '../lib/problems.ts';
import { close, findTab, openTab, retarget } from '../panes/workspace.ts';
import { say } from '../shell/state.ts';
import { Found } from './Found.tsx';
import { PLUGIN } from './manage.ts';
import { theComputer } from '../lib/here.ts';
import { chooseFolder } from '../shell/folders.ts';

/** From a folder or an address. Puffin only reads it until you agree. */
export function AddPlugin({ tabId }: { tabId: string }) {
  const [address, setAddress] = useState('');
  const [isLooking, setLooking] = useState(false);
  const [proposal, setProposal] = useState<PluginProposal | null>(null);
  const [problem, setProblem] = useProblem();
  const latest = useRef(0);

  const look = async (from: string) => {
    if (!from.trim()) return;
    const own = ++latest.current;
    setLooking(true);
    setProposal(null);
    setProblem(null);
    try {
      const found = await request('lookAtPlugin', { from, branch: null });
      if (own === latest.current) setProposal(found.proposal);
    } catch (error) {
      if (own === latest.current) setProblem(toProblem(error));
    }
    if (own === latest.current) setLooking(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void look(address);
  };
  const choose = async () => {
    const folder = await chooseFolder('Choose the folder of the plugin');
    if (folder) await look(folder);
  };
  const done = (pluginId: string) => {
    say('It is added');
    // Its page takes the place of this one, unless it was open already.
    if (findTab(PLUGIN, pluginId)) {
      focusInside(openTab(PLUGIN, pluginId).id);
      close(tabId);
    } else {
      retarget(tabId, pluginId);
      focusInside(tabId);
    }
  };

  return (
    <>
      <h2>Add a plugin</h2>
      <p className="dim">From a folder on {theComputer()}, or from a git address. Puffin only reads it. Nothing of it runs before you agree.</p>
      <form className="address" onSubmit={submit}>
        <input className="input" data-first aria-label="Address of the plugin" placeholder="https://github.com/name/plugin" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={address} onChange={(event) => setAddress(event.target.value)} />
        <button type="submit" className="filled" aria-disabled={isLooking || !address.trim() || undefined}>
          Look
        </button>
      </form>
      <div className="row">
        <button type="button" className="tonal" onClick={() => void choose()}>
          Choose a folder
        </button>
        <button type="button" className="text" onClick={() => openPluginStart()}>
          Make a new one
        </button>
      </div>
      {isLooking && <p role="status">Looking at the plugin…</p>}
      {problem && <Notice problem={problem} />}
      {proposal && <Found key={proposal.id} proposal={proposal} onDone={done} />}
    </>
  );
}
