import { ANSWER_LATER, LOCAL, Waits } from '../../components/Waits.tsx';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { NOT_TRIED, type AnyPull, type AutoMerge, type Way } from '../../../plugins/git/contract.ts';
import { PRODUCT, visible } from '../../../protocol/index.ts';
import { Entering } from '../../chat/Entering.tsx';
import { FixedIcon, Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { theComputer } from '../../lib/here.ts';
import { drawNow } from '../../lib/focus.ts';
import { say } from '../../shell/state.ts';
import { autoKey, pause, setAutoMerge } from './all-pulls.ts';
import { afterSays, autoMeans, autoOnSays, goesAtOnce, WAYS } from './card-words.ts';
import { focusHead, onEscape } from './MergeCard.tsx';
import { useCall } from './proposals.ts';

// Auto merge: off until the user says yes to it, once, and on every place with the way off.

/** While it is on, or after Puffin turned it off by itself. */
export function AutoOn({ pull: { source, autoMerge }, login, isPaused }: { pull: AnyPull; login: string | null; isPaused: boolean }) {
  const { url, number } = source;
  const { isBusy } = useCall(autoKey(url));
  const part = useRef<HTMLDivElement>(null);
  const { isOn, by, ended } = autoMerge!;
  if (!isOn) {
    return ended ? (
      <p className="autooff" role="status">
        <Icon name="pause_circle" />
        <span>
          <b>Auto merge is off.</b> {ended}
        </span>
      </p>
    ) : null;
  }
  const { title, icon, text } = autoOnSays(autoMerge!, login, isPaused, false);
  const turnOff = async () => {
    if (isBusy) return;
    const body = part.current!.closest('.pullbody')!;
    if (!(await setAutoMerge(url, autoMerge!, false))) return;
    drawNow();
    const next = body.querySelector<HTMLElement>('[data-key="auto"]');
    if (next) next.focus();
    else focusHead(body);
    say('Auto merge is off');
  };
  return (
    <div ref={part} className="setting autoon">
      <span>
        {icon && <Icon name={icon} />}
        <b role="status">{title}</b>
        <small className="dim">{text}</small>
      </span>
      <Waits className="row">
        {isPaused && by === 'puffin' && (
          <button type="button" className="text" onClick={() => void pause(false)}>
            Go on with all pull requests
          </button>
        )}
        <button type="button" className="text" data-key="off" aria-label={`Turn off auto merge for pull request ${number}`} aria-disabled={isBusy || undefined} onClick={() => void turnOff()}>
          {isBusy ? 'Turning off…' : 'Turn off'}
        </button>
      </Waits>
    </div>
  );
}

interface QuestionProps {
  pull: AnyPull;
  login: string | null;
  way: Way;
  removes: boolean;
  isHere: boolean | undefined;
  onCancel: () => void;
  onDone: () => void;
}

/** What the user says yes to, with what it waits for and who does it in the question itself. */
export function AutoQuestion(props: QuestionProps) {
  const { commit, base, ways, can } = props.pull.autoMerge!;
  // Another commit, branch or way is another question.
  return <Question key={JSON.stringify([commit, base, ways, can, props.way, props.removes])} {...props} />;
}

function Question({ pull, login, way, removes, isHere, onCancel, onDone }: QuestionProps) {
  const { source, autoMerge, checks } = pull;
  const { url, number } = source;
  const { commit, base, can } = autoMerge!;
  const { isBusy } = useCall(autoKey(url));
  // Only Puffin keeps to the ticks, so it is chosen where both can.
  const [by, setBy] = useState<AutoMerge['by']>(can.includes('puffin') ? 'puffin' : 'github');
  const [waits, setWaits] = useState({ approval: true, checks: checks !== 'none' });
  const no = useRef<HTMLButtonElement>(null);
  const ids = useId();
  useLayoutEffect(() => no.current?.focus(), []);
  const isNone = by === 'puffin' && !waits.approval && !waits.checks;
  const atOnce = by === 'puffin' && !isNone && goesAtOnce(pull, waits);
  const yes = async () => {
    if (isBusy || isNone) return;
    const body = no.current!.closest('.pullbody')!;
    if (!(await setAutoMerge(url, { ...autoMerge!, way }, true, { by, waitsFor: by === 'puffin' ? waits : undefined, removes }))) return;
    onDone();
    drawNow();
    body.querySelector<HTMLElement>('[data-key="off"]')?.focus();
    say(atOnce ? 'Merging' : 'Auto merge is on');
  };
  const into = visible(base);
  return (
    <div onKeyDown={onEscape(onCancel)}>
      <Entering as="section" kind="grow" className="approval merging" id={`${url} ${commit} ${base} ${way} auto`} label="Approval">
        <p className="by">
          <FixedIcon name="shield" /> {PRODUCT} asks for your approval
        </p>
        <h3>Turn on auto merge for pull request {number}?</h3>
        <p>
          <Theirs text={source.title} />, commit <code>{commit.slice(0, 7)}</code>
        </p>
        {can.includes('puffin') && (
          <fieldset disabled={by === 'github'}>
            <legend>Wait for</legend>
            <label className="also">
              <input type="checkbox" checked={waits.approval} aria-describedby={`${ids}a`} onChange={(event) => setWaits({ ...waits, approval: event.target.checked })} />
              An approval
            </label>
            <small id={`${ids}a`}>Of somebody else who can write there, for the newest commit</small>
            <label className="also">
              <input type="checkbox" checked={waits.checks} aria-describedby={`${ids}c`} onChange={(event) => setWaits({ ...waits, checks: event.target.checked })} />
              All checks
            </label>
            <small id={`${ids}c`}>{checks === 'none' ? 'No check has run yet. It waits until one does.' : 'Each one that runs on the newest commit has to pass'}</small>
          </fieldset>
        )}
        {can.length > 1 ? (
          <fieldset>
            <legend>Who merges it</legend>
            <label className="also">
              <input type="radio" name={`${ids}by`} checked={by === 'puffin'} aria-describedby={`${ids}p`} onChange={() => setBy('puffin')} />
              {PRODUCT}
            </label>
            <small id={`${ids}p`}>While it runs on {theComputer()}. It keeps to your ticks</small>
            <label className="also">
              <input type="radio" name={`${ids}by`} checked={by === 'github'} aria-describedby={`${ids}g`} onChange={() => setBy('github')} />
              GitHub
            </label>
            <small id={`${ids}g`}>Also while {PRODUCT} is closed. Only the rules of the repository count, not your ticks</small>
          </fieldset>
        ) : (
          <p>{by === 'puffin' ? `${PRODUCT} merges it, while it runs on ${theComputer()}. GitHub cannot do it here now.` : `GitHub merges it, also while ${PRODUCT} is closed. Only the rules of the repository count.`}</p>
        )}
        <div className="why">
          {atOnce && (
            <p>
              <b>Nothing of this is in the way, so it goes in right after your yes.</b>
            </p>
          )}
          {!isNone && autoMeans(by, waits, into, login ?? 'you').map((text) => <p key={text}>{text}</p>)}
          <p>
            It goes in {WAYS[way]}. {by === 'github' && removes ? `Then Puffin deletes ${visible(pull.branch)} once it sees the merge, so not while it is closed.` : afterSays(pull, removes, isHere)} A merge can start a release, and cannot be taken back from here. {NOT_TRIED.autoMerge}
          </p>
        </div>
        {isNone && (
          <p id={`${ids}n`} role="status">
            Tick at least one.
          </p>
        )}
        <Waits className="answers" note={ANSWER_LATER}>
          <button {...LOCAL} ref={no} type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="yes" aria-disabled={isBusy || isNone || undefined} aria-describedby={isNone ? `${ids}n` : undefined} onClick={() => void yes()}>
            {isBusy ? 'Turning on…' : atOnce ? `Merge ${number} now` : `Turn on auto merge for ${number}`}
          </button>
        </Waits>
      </Entering>
    </div>
  );
}
