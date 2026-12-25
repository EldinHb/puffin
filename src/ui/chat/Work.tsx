import { useLayoutEffect, useRef, useState } from 'react';
import type { StepItem, Turn, Usage } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { WorkingMark } from '../components/Mark.tsx';
import type { IconName } from '../icons/icons.ts';
import { enter } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { cx, dollars, dollarsAtLeast, duration, plainOutput, plural, shortNumber } from '../lib/text.ts';
import { stopping } from './actions.ts';
import { Exact } from './Exact.tsx';
import { Picture } from './PointedNote.tsx';

const STEP_ICONS: Record<StepItem['action'], IconName> = {
  read: 'folder',
  edit: 'edit',
  command: 'play_arrow',
  search: 'search',
  web: 'web',
  other: 'settings',
};

/** What the agent is doing now, or "Worked for 48 s". Opens to the steps. `others` names the models that were not chosen. */
export function Work({ turn, steps, others, isWaiting }: { turn: Turn; steps: StepItem[]; others: string | null; isWaiting: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const isWorking = turn.state === 'working';
  const isStopping = useStore(stopping, (all) => all[turn.id] ?? false);
  const current = steps.findLast((step) => step.state === 'working');
  const took = turn.endedAt === null ? '' : `Worked for ${duration(turn.endedAt - turn.startedAt)}`;
  const label = isWorking ? `${plural(steps.length, 'step')} so far` : took;

  return (
    <div className="work">
      <div className="work-line">
        {isWorking && !isWaiting && (
          <span className="busy">
            <WorkingMark />
            <span>{isStopping ? 'Stopping' : current ? [current.helper, current.title].filter(Boolean).join(': ') : 'Working'}</span>
          </span>
        )}
        {steps.length > 0 ? (
          <button type="button" className="fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
            <Icon name="chevron_right" />
            <span>{label}</span>
          </button>
        ) : (
          !isWorking && <span className="dim">{took}</span>
        )}
        {!isWorking && others && <span className="dim">{others}</span>}
      </div>
      {isOpen && <Steps steps={steps} turn={turn} />}
    </div>
  );
}

const GAPS: Record<Turn['checkpointGaps'][number]['what'], string> = {
  submodules: 'changes inside submodules',
  'changing-files': 'files that kept changing while it was made',
  staged: 'which changes were staged, because of a merge conflict',
};

function Steps({ steps, turn: { usage, checkpointGaps } }: { steps: StepItem[]; turn: Turn }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => enter(body.current!, 'open'), []);
  return (
    <div className="fold-body" ref={body}>
      <ol className="steps">
        {steps.map((step) => (
          <Step key={step.id} step={step} />
        ))}
      </ol>
      {checkpointGaps.length > 0 && <p className="dim">The checkpoint before this work may miss {checkpointGaps.map((gap) => GAPS[gap.what]).join(', and ')}.</p>}
      {usage && <p className="dim">{describeUse(usage)}</p>}
    </div>
  );
}

/** One line, because an agent takes many steps with a lot of output. Opens to all of it. */
function Step({ step }: { step: StepItem }) {
  const { action, title, detail, note, about: ours, output, picture, helper, state } = step;
  const [isOpen, setOpen] = useState(false);
  const words = ours ?? (note && `“${note}”`);
  const about = words ?? detail;
  const line = (
    <>
      <b>
        {helper && `${helper}: `}
        {title}
        {state === 'failed' && ' (failed)'}
        {state === 'stopped' && ' (stopped)'}
      </b>
      {about && <span className={cx('dim', !words && 'path', ours && 'ours')}>{isOpen && !words ? '' : about}</span>}
    </>
  );
  return (
    <li className={cx(state === 'failed' && 'failed', helper !== null && 'helped')}>
      <Icon name={state === 'failed' ? 'error' : STEP_ICONS[action]} />
      <div>
        {detail || output || picture ? (
          <button type="button" className="step" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
            {line}
            <Icon name="chevron_right" />
          </button>
        ) : (
          <span className="step">{line}</span>
        )}
        {isOpen && <StepBody detail={detail} output={output && plainOutput(output)} picture={picture} />}
      </div>
    </li>
  );
}

function StepBody({ detail, output, picture }: { detail: string | null; output: string | null; picture: string | undefined }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => enter(body.current!, 'open'), []);
  return (
    <div ref={body}>
      {detail && (
        <pre tabIndex={0} role="group" aria-label="What it was">
          <Exact text={detail} />
        </pre>
      )}
      {output && (
        <pre className="output" tabIndex={0} role="group" aria-label="Output">
          {output}
        </pre>
      )}
      {picture && <Picture of={picture} what="The page after this step" />}
    </div>
  );
}

/** "14.2k tokens read, 312 written, about $0.02" */
export function describeUse({ inputTokens, outputTokens, dollars: amount }: Usage, isPartial = false): string {
  const tokens = `${shortNumber(inputTokens)} tokens read, ${shortNumber(outputTokens)} written`;
  const least = isPartial && amount !== null ? dollarsAtLeast(amount) : null;
  if (amount === null || (isPartial && !least)) return `${tokens}. The price is not known.`;
  return least ? `${tokens}, ${least}. The price of a part is not known.` : `${tokens}, ${dollars(amount)}`;
}
