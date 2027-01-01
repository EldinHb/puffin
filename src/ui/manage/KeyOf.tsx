import { useRef, useState, type FormEvent } from 'react';
import { PluginKey, ProblemError, toProblem, type GivenKey, type Plugin, type ServiceKey } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request } from '../client.ts';
import { useProblem } from '../lib/problems.ts';
import { day } from '../lib/text.ts';
import { say } from '../shell/state.ts';
import { theMac } from '../lib/here.ts';
import { OnlyThere } from './OnlyThere.tsx';

/** The key of one service. What is typed goes from here to the app and is nowhere in the state of the window. */
export function KeyOf({ plugin: { id: pluginId, outside }, wanted: { id: keyId, host } }: { plugin: Plugin; wanted: ServiceKey }) {
  const given = outside!.keys[keyId];
  const [isReplacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useProblem();
  const box = useRef<HTMLInputElement>(null);

  const act = async (work: () => Promise<void>, said: string) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
      setReplacing(false);
      say(said);
    } catch (error) {
      setProblem(toProblem(error));
    }
    setBusy(false);
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    const key = box.current!.value.trim();
    const good = PluginKey.safeParse(key);
    if (!good.success) return setProblem({ code: 'invalid', message: good.error.issues[0]!.message, fix: null });
    void act(async () => {
      const reply = await window.puffin.setPluginKey({ pluginId, keyId, hash: outside!.hash, key });
      if (!reply.ok) throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
      if (box.current) box.current.value = '';
    }, `Your key for ${host} is saved`);
  };

  const remove = () => void act(async () => void (await request('removePluginKey', { pluginId, keyId })), `Your key for ${host} is removed`);

  return (
    <section className="servicekey" aria-label={`Key for ${host}`}>
      <h3>Key for {host}</h3>
      {given?.isRefused && <Notice problem={{ code: 'no-key', message: `${host} did not take this key.`, fix: 'Replace it with one that works there.' }} />}
      {given?.state === 'lost' && <Notice problem={{ code: 'no-key', message: `The keychain of ${theMac()} did not open, so Puffin cannot use your key.`, fix: 'Unlock it and open Puffin again, or replace the key.' }} />}
      {given ? (
        <p>
          <b>A key is saved</b> <span className="dim">{sinceOf(given)}</span>
        </p>
      ) : (
        <p>It needs a key of this service. You get one in your account there.</p>
      )}
      {!window.puffin.here.secrets ? (
        <>
          <OnlyThere>You can only give it on {theMac()} itself. There it goes straight into the keychain.</OnlyThere>
          {given && (
            <div className="row">
              <button type="button" className="text" aria-disabled={busy || undefined} onClick={remove}>
                Remove
              </button>
            </div>
          )}
        </>
      ) : !given || isReplacing ? (
        <form className="row" onSubmit={save}>
          <input ref={box} className="input" type="password" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoFocus={isReplacing} aria-label={`Key for ${host}`} placeholder="Paste your key" />
          <button type="submit" className="tonal" aria-disabled={busy || undefined}>
            Save
          </button>
          {given && (
            <button type="button" className="text" onClick={() => { setReplacing(false); setProblem(null); }}>
              Cancel
            </button>
          )}
        </form>
      ) : (
        <div className="row">
          <button type="button" className="tonal" onClick={() => setReplacing(true)}>
            Replace
          </button>
          <button type="button" className="text" aria-disabled={busy || undefined} onClick={remove}>
            Remove
          </button>
        </div>
      )}
      {problem && <Notice problem={problem} />}
      <p className="dim">Puffin keeps it in the keychain of {theMac()} and adds it to requests to this address, and to no other. The plugin and agents never see it, and Puffin does not show it again.</p>
    </section>
  );
}

function sinceOf({ savedAt, usedAt }: GivenKey): string {
  if (usedAt === null) return `Since ${day(savedAt)}. Not used yet.`;
  const at = new Date(usedAt);
  const isToday = at.toDateString() === new Date().toDateString();
  return `Since ${day(savedAt)}. Last used ${isToday ? 'today' : `on ${day(usedAt)}`}, ${at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`;
}

export const needsKey = ({ manifest, isOn, outside }: Plugin) => isOn && !!outside && !outside.removed && !outside.problem && manifest.keys.some(({ id }) => !outside.keys[id]);
