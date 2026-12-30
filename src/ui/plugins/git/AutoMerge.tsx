import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AUTO_MERGE, NOT_TRIED, type AnyPull, type AutoMerge } from '../../../plugins/git/contract.ts';
import { PRODUCT, visible } from '../../../protocol/index.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Exact } from '../../chat/Exact.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { FixedIcon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { drawNow, holdFocus } from '../../lib/focus.ts';
import { say } from '../../shell/state.ts';
import { autoKey, setAutoMerge } from './all-pulls.ts';
import { WAYS } from './MergeCard.tsx';
import { useCall } from './proposals.ts';

// Merging by itself once it is ready: off until the user says yes to it, once, and on every place with the way off.

const WHO: Record<AutoMerge['by'], string> = { github: 'GitHub', puffin: PRODUCT };

/** `isShort`: only while it is on, or could not be turned off altogether, for above a reply box. */
export function AutoMergeRow({ pull: { source, autoMerge }, login, isPaused, isShort = false }: { pull: AnyPull; login: string | null; isPaused: boolean; isShort?: boolean }) {
  const { url, number } = source;
  const { isBusy, problem } = useCall(autoKey(url));
  const [isAsked, setAsked] = useState(false);
  const part = useRef<HTMLDivElement>(null);
  if (!autoMerge || (isShort && !autoMerge.isOn && !problem)) return null;
  const { isOn, by, who, not, ended, base, way } = autoMerge;
  const focusAsk = () => part.current?.querySelector<HTMLElement>('[data-auto]')?.focus();
  const cancel = () => {
    setAsked(false);
    drawNow();
    focusAsk();
  };
  const turn = async (on: boolean, button: HTMLElement) => {
    if (isBusy) return;
    const keep = holdFocus(button);
    if (!(await setAutoMerge(url, autoMerge, on))) return;
    keep();
    setAsked(false);
    drawNow();
    focusAsk(); // The button that had it is gone.
    say(on ? `${WHO[by]} merges pull request ${number} when it is ready` : 'It no longer merges by itself');
  };
  return (
    <div ref={part} className="automerge">
      {ended && !isOn && <p role="status">{PRODUCT} turned off merging by itself. {ended}</p>}
      {isOn ? (
        <div className="setting">
          <span role="status">
            {isShort ? `Pull request ${number} merges by itself when it is ready` : 'Merges by itself when it is ready'}
            <small className="dim">
              {by === 'github' ? `GitHub does it${who ? `, turned on by ${who}` : ''}, also while ${PRODUCT} is closed.` : `${PRODUCT} does it, while it runs.`} Into <Exact text={base} />, {WAYS[way]}.
              {by === 'puffin' && isPaused && ' Pull requests are paused, so it waits.'}
            </small>
          </span>
          <button type="button" className="text" data-auto aria-label={`Turn off merging pull request ${number} by itself`} aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void turn(false, currentTarget)}>
            {isBusy ? 'Turning off…' : 'Turn off'}
          </button>
        </div>
      ) : not ? (
        <p className="dim">It cannot merge by itself. {not}</p>
      ) : isAsked ? (
        <Question key={JSON.stringify([autoMerge.commit, base, way, by])} pull={source} title={source.title} auto={autoMerge} login={login} isBusy={isBusy} onNo={cancel} onYes={(button) => void turn(true, button)} />
      ) : (
        <button type="button" className="text" data-auto onClick={() => setAsked(true)}>
          Merge by itself when it is ready
        </button>
      )}
      {problem && <Notice problem={problem} />}
    </div>
  );
}

interface QuestionProps {
  pull: AnyPull['source'];
  title: string;
  auto: AutoMerge;
  login: string | null;
  isBusy: boolean;
  onNo: () => void;
  onYes: (button: HTMLElement) => void;
}

/** The fixed look of an approval, as the merge itself has. */
function Question({ pull: { url, number }, title, auto: { commit, base, way, by }, login, isBusy, onNo, onYes }: QuestionProps) {
  const no = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => no.current?.focus(), []);
  const { title: asks, text } = AUTO_MERGE[by];
  const fill = (words: string) => words.replace('{number}', () => String(number)).replace('{base}', () => visible(base)).replace('{login}', () => login ?? 'you');
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onNo();
  };
  return (
    <div onKeyDown={onKey}>
      <Entering as="section" kind="grow" className="approval merging" id={`${url} ${commit} ${base} ${way} ${by}`} label="Approval">
        <p className="by">
          <FixedIcon name="shield" /> {PRODUCT} asks for your approval
        </p>
        <h3>{fill(asks)}</h3>
        <p>
          <Theirs text={title} />, commit <code>{commit.slice(0, 7)}</code>
        </p>
        <p>{fill(text)}</p>
        <p className="why">
          It goes into <Exact text={base} />, {WAYS[way]}, the way this repository does it. {NOT_TRIED.autoMerge}
        </p>
        <div className="answers">
          <button ref={no} type="button" onClick={onNo}>
            Cancel
          </button>
          <button type="button" className="yes" aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => onYes(currentTarget)}>
            {isBusy ? 'Turning on…' : `Merge ${number} by itself`}
          </button>
        </div>
      </Entering>
    </div>
  );
}
