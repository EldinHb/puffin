import { ALWAYS_CLOSED, SAFEGUARDS_ARE, toProblem, type SafeguardId } from '../../protocol/index.ts';
import { request, useEngine } from '../client.ts';
import { Switch } from '../components/Switch.tsx';
import { focusInside } from '../lib/focus.ts';
import { say, showSnack } from '../shell/state.ts';
import { activeTab } from '../panes/workspace.ts';

/** What can happen without a question while one is off. */
const WHEN_OFF: Record<SafeguardId, string> = {
  push: 'A push goes to the remote without a question.',
  post: 'A comment, a release or anything else can go out under your name without a question.',
  lost: 'Work that no checkpoint holds can be changed or deleted without a question, and is then gone.',
  'own-folder': 'Your own folder and git repository can be changed without a question.',
  outside: 'Files outside the project can be changed, and places where keys are kept read, without a question.',
  'others-code': 'Code of someone else can run on your computer without a question.',
  hooks: 'A script that runs by itself can be changed without a question, and then runs later.',
  tools: 'Tools of your servers and plugins can change and send things without a question.',
  unreadable: 'A command that can do anything runs without a question when Puffin cannot read it.',
};

const carryOut = async (work: Promise<unknown>) => {
  try {
    await work;
    return true;
  } catch (error) {
    showSnack(toProblem(error).message);
    return false;
  }
};

/** Puffin's own rules for when an agent has to ask, in the one mode where they count. */
export function Safeguards() {
  const safeguards = useEngine((state) => state.safeguards);
  const isChanged = safeguards.some(({ isOn, isOnByDefault }) => isOn !== isOnByDefault);
  const reset = async () => {
    if (!(await carryOut(request('resetSafeguards', {})))) return;
    focusInside(activeTab().id); // The button is gone.
    say('All safeguards are as they were at first.');
  };
  return (
    <>
      <h2>Safeguards</h2>
      <p className="dim">{SAFEGUARDS_ARE}</p>
      <ul className="safeguards" aria-label="Safeguards">
        {safeguards.map(({ id, name, about, isOn }) => (
          <li key={id} className="setting">
            <span>
              <b>{name}</b>
              <small id={`safeguard-${id}`}>{about}</small>
              {!isOn && <small className="off">Off. {WHEN_OFF[id]}</small>}
            </span>
            <Switch isOn={isOn} label={name} describedBy={`safeguard-${id}`} onChange={(next) => void carryOut(request('setSafeguard', { id, isOn: next })).then((done) => done && !next && say(`${name} is off. ${WHEN_OFF[id]}`))} />
          </li>
        ))}
      </ul>
      {isChanged && (
        <div className="row">
          <button type="button" className="tonal" onClick={() => void reset()}>
            Put all back
          </button>
        </div>
      )}
      <p className="dim">{ALWAYS_CLOSED}</p>
    </>
  );
}
