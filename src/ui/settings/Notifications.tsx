import { useState } from 'react';
import type { Summary } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { request, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { Switch } from '../components/Switch.tsx';
import { useProblem } from '../lib/problems.ts';
import { useStore } from '../lib/store.ts';
import { areRefused, notices } from '../shell/notices.ts';
import { freeTime, MOST_TIMES } from './times.ts';

export function Notifications() {
  const { isOn } = useStore(notices);
  const isRefused = useStore(areRefused);
  const summary = useEngine((state) => state.summary);
  return (
    <>
      <h2>Notifications</h2>
      <p className="dim">A short message of the system, without a sound, only while you are not looking at Puffin. It says a name and what is needed, never a question or a command.</p>
      <div className="setting">
        <div>
          <span>For chats that you started</span>
          <small className="dim">When an agent needs you, is done or has failed.</small>
        </div>
        <Switch isOn={isOn} label="For chats that you started" onChange={(next) => notices.set({ isOn: next })} />
      </div>
      {summary && <Summaries summary={summary} />}
      {window.puffin.afar ? <Here isWanted={isOn || !!summary?.isOn} isRefused={isRefused} /> : (isOn || summary?.isOn) && isRefused && <p role="status">The system did not show the last one. Allow notifications for Puffin in System Settings, under Notifications.</p>}
      <p className="dim">Pull requests, scheduled runs and teams send no message of their own. They count in the number at the Inbox at once.</p>
    </>
  );
}

/** A page shows them only while it is open, and only after the user allowed it there. */
function Here({ isWanted, isRefused }: { isWanted: boolean; isRefused: boolean }) {
  const notifications = window.puffin.afar!.notifications;
  const [state, setState] = useState(() => notifications?.state() ?? null);
  if (!notifications) return <p role="status">This browser gets no notifications from Puffin. The Puffin app on another Mac does.</p>;
  if (!isWanted) return null;
  if (window.puffin.afar!.isInApp) return <p className={isRefused ? undefined : 'dim'} role="status">{isRefused ? 'The system did not show the last one. Allow notifications for Puffin in System Settings of this Mac, under Notifications.' : 'They come on this Mac while this window is open.'}</p>;
  if (state === 'refused') return <p role="status">This browser does not let Puffin notify you. Allow it in the settings of the browser for this page.</p>;
  if (state === 'ask') {
    return (
      <div className="setting">
        <div>
          <span>Notifications on this device</span>
          <small className="dim">Only while this page is open.</small>
        </div>
        <button type="button" className="tonal" onClick={() => void notifications.ask().then(setState)}>
          Allow
        </button>
      </div>
    );
  }
  return <p className="dim" role="status">{isRefused ? 'This browser did not show the last one.' : 'They come while this page is open.'}</p>;
}

function Summaries({ summary: { isOn, times } }: { summary: Summary }) {
  const [problem, setProblem] = useProblem();
  const save = (next: Partial<Pick<Summary, 'isOn' | 'times'>>) => {
    setProblem(null);
    request('setSummaries', { isOn, times, ...next }).catch(setProblem);
  };
  const free = freeTime(times);
  return (
    <>
      <div className="setting">
        <div>
          <span>Summaries</span>
          <small className="dim">What waits for you, and what was done without you. Nothing comes when there is nothing to say.</small>
        </div>
        <Switch isOn={isOn} label="Summaries" onChange={(next) => save({ isOn: next })} />
      </div>
      {isOn && (
        <div className="setting times" role="group" aria-label="Times of the summaries">
          <span>At</span>
          <div className="row">
            {times.map((time, index) => (
              <Time
                key={index}
                time={time}
                onChange={(next) => save({ times: [...new Set(times.map((one) => (one === time ? next : one)))] })}
                onRemove={times.length > 1 ? () => save({ times: times.filter((one) => one !== time) }) : null}
              />
            ))}
            {times.length < MOST_TIMES && (
              <button type="button" className="text" onClick={() => save({ times: [...times, free] })}>
                <Icon name="add" /> Add a time
              </button>
            )}
          </div>
        </div>
      )}
      {problem && <Notice problem={problem} />}
    </>
  );
}

/** Saved when the user is ready with it, because halfway through typing it is another time. */
function Time({ time, onChange, onRemove }: { time: string; onChange: (time: string) => void; onRemove: (() => void) | null }) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => {
    if (draft && draft !== time) onChange(draft);
    setDraft(null);
  };
  return (
    <span className="time">
      <input type="time" className="input" aria-label={`Summary at ${time}`} value={draft ?? time} onChange={(event) => setDraft(event.target.value)} onBlur={save} onKeyDown={(event) => event.key === 'Enter' && save()} />
      {onRemove && (
        <button type="button" className="icon" aria-label={`Remove ${time}`} data-tip="Remove" onClick={(event) => {
            event.currentTarget.closest('.times')?.querySelector('input')?.focus(); // This button goes.
            onRemove();
          }}>
          <Icon name="close" />
        </button>
      )}
    </span>
  );
}
