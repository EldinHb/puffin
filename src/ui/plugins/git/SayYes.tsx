import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { NOT_TRIED, YES, type PullPlace } from '../../../plugins/git/contract.ts';
import { visible } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';
import { arrived } from '../../lib/arrivals.ts';
import { listed, plural } from '../../lib/text.ts';
import { Slow } from '../Refused.tsx';
import { allPulls, nameOfPlace } from './all-pulls.ts';
import { approvedAtOnce, mergedAtOnce } from './pull-list.ts';
import { inTrial, ofKinds, startOf, startOfMerges } from './rule-text.ts';
import { trials } from './rules.ts';

/** One yes, in what others will notice of it. Without `isReady` what it is about is not in view yet, so there is no button. `about` is what a click has to have seen. */
export function SayYes({ title, text, yes = 'Let them', isReady = true, about, children, onYes, onNo }: { title: string; text: string; yes?: string; isReady?: boolean; about?: string | undefined; children?: ReactNode; onYes: () => void; onNo: () => void }) {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => box.current?.focus(), []);
  useLayoutEffect(() => void arrived(box.current!), [isReady, about]);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onNo();
  };
  return (
    <section ref={box} className="fullask" data-answers tabIndex={-1} aria-label={title} onKeyDown={onKey}>
      <b>{title}</b>
      <p>{text}</p>
      {children}
      <div className="row">
        {isReady && (
          <button type="button" className="tonal" onClick={onYes}>
            {yes}
          </button>
        )}
        <button type="button" className="text" onClick={onNo}>
          Cancel
        </button>
      </div>
    </section>
  );
}

/** What asks for a yes in a project, and what the settings become with it. */
const TO = { own: { own: 'by-itself' }, comments: { comments: 'post' }, approve: { approve: 'by-itself' }, merge: { merge: 'by-itself' } } as const;
export type Asks = keyof typeof TO;
export const settingWith = (asks: Asks) => TO[asks];
const BUTTONS: Partial<Record<Asks, string>> = { approve: 'Approve by itself', merge: 'Merge by itself' };

/** The yes for one project: what goes out, where and as whom. For approving also by which rules, and what those did in the trial. */
export function SayYesFor({ asks, place: { repositoryId, login }, onYes, onNo }: { asks: Asks; place: PullPlace; onYes: () => void; onNo: () => void }) {
  const isApprove = asks === 'approve';
  const { value: trial, state } = trials.use({ repositoryId }, isApprove);
  const isMerge = asks === 'merge';
  const pulls = allPulls.use({}, isApprove || isMerge).value?.pulls;
  const { title, text } = YES[asks];
  const filled = text.replace('{project}', () => nameOfPlace(repositoryId)).replace('{login}', () => login ?? 'you');
  const isReady = isApprove ? trial !== undefined && pulls !== undefined : !isMerge || pulls !== undefined;
  const start = !isReady || !pulls ? null : isApprove ? startOf(approvedAtOnce(repositoryId, pulls, trial!.pulls), trial!) : isMerge ? startOfMerges(mergedAtOnce(repositoryId, pulls)) : null;
  const note = asks === 'approve' || asks === 'merge' ? NOT_TRIED[asks] : null;
  return (
    <SayYes title={title} text={filled} {...(BUTTONS[asks] && { yes: BUTTONS[asks] })} isReady={isReady} about={start ?? undefined} onYes={onYes} onNo={onNo}>
      {trial && isApprove && (
        <>
          <p>Your rules are now:</p>
          <ul>
            <li>Not more than {plural(trial.rules.lines, 'changed line')}</li>
            <li>{ofKinds(trial.rules.kinds)}</li>
            <li>
              {trial.people.length ? (
                <>
                  Only of <bdi>{listed(trial.people)}</bdi>
                </>
              ) : (
                'Of nobody yet, so nothing is approved'
              )}
            </li>
            {trial.rules.paths.length > 0 && (
              <li>
                Never when it changes <code>{trial.rules.paths.map(visible).join(', ')}</code>
              </li>
            )}
            <li>Not more than {trial.rules.perDay} in a day</li>
          </ul>
          <p>{inTrial(trial)}</p>
        </>
      )}
      {!trial && isApprove && (state?.is === 'refused' ? <Notice problem={state.problem} /> : <Slow text="Counting…" />)}
      {start && <p>{start}</p>}
      {note && <p>{note}</p>}
    </SayYes>
  );
}
