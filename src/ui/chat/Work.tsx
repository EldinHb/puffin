import { useLayoutEffect, useRef, useState } from 'react';
import type { StepItem, Turn, Usage } from '../../protocol/index.ts';
import { Icon } from '../components/Icon.tsx';
import { WorkingMark } from '../components/Mark.tsx';
import type { IconName } from '../icons/icons.ts';
import { enter } from '../lib/motion.ts';
import { cx, dollars, duration, plural, shortNumber } from '../lib/text.ts';

const STEP_ICONS: Record<StepItem['action'], IconName> = {
  read: 'folder',
  edit: 'edit',
  command: 'play_arrow',
  search: 'search',
  web: 'web',
  other: 'settings',
};

/** What the agent is doing now, or "Worked for 48 s". Opens to the steps. */
export function Work({ turn, steps, isWaiting }: { turn: Turn; steps: StepItem[]; isWaiting: boolean }) {
  const [isOpen, setOpen] = useState(false);
  const isWorking = turn.state === 'working';
  const current = steps.findLast((step) => step.state === 'working');
  const took = turn.endedAt === null ? '' : `Worked for ${duration(turn.endedAt - turn.startedAt)}`;
  const label = isWorking ? `${plural(steps.length, 'step')} so far` : took;

  return (
    <div className="work">
      <div className="work-line">
        {isWorking && !isWaiting && (
          <span className="busy">
            <WorkingMark />
            <span>{current?.title ?? 'Working'}</span>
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
      </div>
      {isOpen && <Steps steps={steps} turn={turn} />}
    </div>
  );
}

const GAPS: Record<Turn['checkpointGaps'][number], string> = {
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
          <li key={step.id} className={cx(step.state === 'failed' && 'failed')}>
            <Icon name={step.state === 'failed' ? 'error' : STEP_ICONS[step.action]} />
            <div>
              <span>
                {step.title}
                {step.state === 'failed' && ' (failed)'}
                {step.state === 'stopped' && ' (stopped)'}
              </span>
              {step.note && <p className="dim">“{step.note}”</p>}
              {(step.detail || step.output) && <pre>{[step.detail, step.output].filter(Boolean).join('\n')}</pre>}
            </div>
          </li>
        ))}
      </ol>
      {checkpointGaps.length > 0 && <p className="dim">The checkpoint before this work may miss {checkpointGaps.map((gap) => GAPS[gap]).join(', and ')}.</p>}
      {usage && <p className="dim">{describeUse(usage)}</p>}
    </div>
  );
}

/** "14.2k tokens read, 312 written, about $0.02" */
export function describeUse({ inputTokens, outputTokens, dollars: amount }: Usage): string {
  const tokens = `${shortNumber(inputTokens)} tokens read, ${shortNumber(outputTokens)} written`;
  return amount === null ? `${tokens}. No price is known for this model.` : `${tokens}, about ${dollars(amount)}`;
}
