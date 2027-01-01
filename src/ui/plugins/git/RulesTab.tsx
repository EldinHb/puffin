import { useRef, useState, type ChangeEvent } from 'react';
import type { TabProps, TopicValue } from '../../../plugin-api/index.ts';
import { KINDS, NOT_TRIED, type git, type PullPlace, type SafeRules, type TriedPull } from '../../../plugins/git/contract.ts';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { cx, plural } from '../../lib/text.ts';
import { useNow } from '../../lib/useNow.ts';
import { openMenu } from '../../shell/state.ts';
import { Slow } from '../Refused.tsx';
import { allPulls, nameOfPlace, setPlace } from './all-pulls.ts';
import { openSource } from './github.ts';
import { useCall } from './proposals.ts';
import { Reason } from './PullPart.tsx';
import { daysSince, folderOf, inTwo, KIND_NAMES, numberIn, pathsIn, withTyped } from './rule-text.ts';
import { rulesKey, setRules, trials } from './rules.ts';
import { SayYesFor } from './SayYes.tsx';
import { WentBackNote } from './WentBackNote.tsx';

type Trial = TopicValue<typeof git, 'trial'>;

/** The rules of one repository, and beside them what they would have done with what came in. A change counts for the past at once. */
export function RulesTab({ about: repositoryId, isInView }: TabProps) {
  const { value, state } = trials.use({ repositoryId }, isInView);
  const all = allPulls.use({}, isInView).value;
  const place = all?.places.find((one) => one.repositoryId === repositoryId);
  const { problem } = useCall(rulesKey(repositoryId));
  // Without these nobody reads a pull request there, so there is nothing to approve.
  const reads = place !== undefined && place.settings.isOn && place.settings.reviews !== 'nothing';
  const approve = place?.settings.approve;
  const goes = !reads ? null : approve === 'by-itself' ? `Puffin approves by itself${all!.isPaused ? ', but pull requests are paused now' : ' now'}` : approve === 'never' ? 'Puffin approves nothing here' : null;
  return (
    <div className="scroll" tabIndex={0} data-first role="region" aria-label="What Puffin may approve">
      <div className="col page rules">
        <div>
          <h2>What Puffin may approve</h2>
          <p className="dim">{nameOfPlace(repositoryId)} · {goes ?? 'a trial: Puffin approves nothing yet'}</p>
        </div>
        {value ? (
          <>
            {reads && <WentBackNote place={place} isAt="rules" />}
            <Score trial={value} repositoryId={repositoryId} />
            {reads && <ByItself trial={value} place={place} />}
            {problem && <Notice problem={problem} />}
            <Rules rules={value.rules} trial={value} repositoryId={repositoryId} isByItself={approve === 'by-itself'} />
            <Always />
            <Tried pulls={value.pulls} />
          </>
        ) : state?.is === 'refused' ? (
          <Notice problem={state.problem} />
        ) : (
          <Slow text="Counting…" />
        )}
      </div>
    </div>
  );
}

function Score({ trial: { counts, since, hasNoChecks, pulls }, repositoryId }: { trial: Trial; repositoryId: string }) {
  const now = useNow();
  if (!pulls.length || since === null) {
    return (
      <p>
        {hasNoChecks ? 'This project has no checks, so nothing here is safe enough to approve by itself.' : 'No agent read a pull request here yet. From the first one on you see here what these rules would do.'}
      </p>
    );
  }
  const missed = pulls.filter(({ is }) => is === 'missed');
  return (
    <section className="part" aria-label="The trial">
      <dl className="score">
        <Count number={counts.would} text={`would have been approved, of ${counts.all} in ${plural(daysSince(since, now), 'day')}`} />
        <Count number={counts.agreed} text="you approved too" />
        <Count number={counts.missed} text="you did not agree with" isWrong={counts.missed > 0} />
      </dl>
      {hasNoChecks && <p>This project has no checks, so nothing here is safe enough to approve by itself.</p>}
      {missed.map((pull) => (
        <Missed key={pull.source.url} pull={pull} repositoryId={repositoryId} />
      ))}
    </section>
  );
}

/** From the trial to approving by itself, after one yes, and back at once. */
function ByItself({ trial: { counts, isProven, rules, today = 0 }, place }: { trial: Trial; place: PullPlace }) {
  const { repositoryId, settings } = place;
  const { problem } = useCall(repositoryId);
  const [isAsking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setAsking(false);
    drawNow();
    button.current?.focus();
  };
  const isOn = settings.approve === 'by-itself';
  return (
    <section className="part" aria-label="Approving by itself">
      <div className="row">
        {isOn ? (
          <button key="on" ref={button} type="button" className="tonal" onClick={() => void setPlace(repositoryId, { approve: 'try' }).then(close)}>
            Back to the trial
          </button>
        ) : (
          <button key="off" ref={button} type="button" className={isProven ? 'filled' : 'tonal'} aria-expanded={isAsking} onClick={() => setAsking(true)}>
            Approve these by itself from now on
          </button>
        )}
        <span className="dim">
          {isOn ? `${plural(today, 'approval')} went out in the last day, of at most ${rules.perDay}.` : isProven ? `You looked at ${counts.agreed} of them, and agreed with each.` : `You looked at ${counts.agreed + counts.missed} of them so far. After ten, all agreed, you know more.`}
        </span>
      </div>
      {isAsking && !isOn && <SayYesFor asks="approve" place={place} onNo={close} onYes={() => void setPlace(repositoryId, { approve: 'by-itself' }).then(close)} />}
      {isOn && NOT_TRIED.approve && <p className="dim">{NOT_TRIED.approve}</p>}
      {problem && <Notice problem={problem} />}
    </section>
  );
}

const Count = ({ number, text, isWrong = false }: { number: number; text: string; isWrong?: boolean }) => (
  <div className={cx(isWrong && 'off')}>
    <dt>{text}</dt>
    <dd>{number}</dd>
  </div>
);

/** One with which the user did not agree, and what would have held it back. */
function Missed({ pull: { source, author, neverPath }, repositoryId }: { pull: TriedPull; repositoryId: string }) {
  const { isBusy } = useCall(rulesKey(repositoryId));
  const never = async (path: string, button: HTMLElement) => {
    const page = button.closest<HTMLElement>('.scroll');
    if (!(await setRules(repositoryId, ({ paths }) => ({ paths: [...new Set([...paths, path])] })))) return;
    drawNow();
    page?.focus({ preventScroll: true }); // The card is gone.
  };
  return (
    <section className="card" aria-label={`Pull request ${source.number}`}>
      <p>
        You asked for changes in pull request {source.number} of <bdi>{author.login}</bdi>, and these rules would have approved it.
        {neverPath && (
          <>
            {' '}
            It changes <code>{folderOf(neverPath)}</code>
          </>
        )}
      </p>
      <div className="row">
        {neverPath && (
          <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={({ currentTarget }) => void never(neverPath, currentTarget)}>
            Never approve this {neverPath.endsWith('/**') ? 'folder' : 'file'}
          </button>
        )}
        <button type="button" className="text" onClick={() => focusInside(openSource(source).id)}>
          Look at it
        </button>
      </div>
    </section>
  );
}

function Rules({ rules, trial: { people, others }, repositoryId, isByItself }: { rules: SafeRules; trial: Trial; repositoryId: string; isByItself: boolean }) {
  const { lines, kinds, paths, perDay } = rules;
  const set = (change: Parameters<typeof setRules>[1]) => setRules(repositoryId, change);
  /** Those of the user, or else the ones that count now. */
  const listOf = (now: SafeRules) => now.people ?? people;
  const toAdd = others.filter((one) => !people.includes(one));
  return (
    <section className="part" aria-label="All of these have to hold">
      <h3>All of these have to hold</h3>
      {isByItself && <p className="dim">When you change one, Puffin goes back to the trial until you turn it on again.</p>}
      <NumberRule name="Not more changed lines than" now={lines} most={1000} onChange={(lines) => set(() => ({ lines }))} />
      <div className="choice">
        <span>Only these kinds of files</span>
        <div className="chips" role="group" aria-label="Only these kinds of files">
          {KINDS.map((kind) => {
            const isOn = kinds.includes(kind);
            return (
              <button key={kind} type="button" className="chip" aria-pressed={isOn} onClick={() => void set((now) => ({ kinds: now.kinds.includes(kind) ? now.kinds.filter((one) => one !== kind) : [...now.kinds, kind] }))}>
                {isOn && <Icon name="check" />}
                {KIND_NAMES[kind]}
              </button>
            );
          })}
        </div>
        {!kinds.length && <small className="dim">No kind is chosen, so nothing would be approved.</small>}
        {kinds.includes('tests') && <small className="dim">Tests count only in a pull request with nothing but tests, documentation and texts.</small>}
      </div>
      <div className="choice">
        <span>
          Only from these people
          <small className="dim">{rules.people ? 'Your own list.' : 'Those whose pull requests you approved in the last 90 days.'} What counts is the GitHub account behind every commit and push, not the name in a commit.</small>
        </span>
        <div className="chips" role="group" aria-label="Only from these people">
          {people.map((one) => (
            <button key={one} type="button" className="chip" aria-label={`Take ${one} out`} onClick={() => void set((now) => ({ people: listOf(now).filter((other) => other !== one) }))}>
              <bdi>{one}</bdi>
              <Icon name="close" />
            </button>
          ))}
          {!people.length && <small className="dim">Nobody yet.</small>}
          {(toAdd.length > 0 || rules.people) && (
            <button
              type="button"
              className="text small"
              aria-haspopup="menu"
              onClick={({ currentTarget }) =>
                openMenu(currentTarget, 'Add somebody', [
                  ...toAdd.map((one) => ({ text: one, run: () => void set((now) => ({ people: [...new Set([...listOf(now), one])] })) })),
                  ...(rules.people ? [{ text: 'Again those whom you approved', run: () => void set(() => ({ people: null })) }] : []),
                ])
              }
            >
              <Icon name="add" />
              Add
            </button>
          )}
        </div>
      </div>
      <Paths now={paths} onChange={(change) => set(({ paths }) => ({ paths: change(paths) }))} />
      <NumberRule name="Not more in a day than" about="After that they come to you." now={perDay} most={100} onChange={(perDay) => set(() => ({ perDay }))} />
    </section>
  );
}

/** What is typed stays until it counts, also when the value changes elsewhere. `take` also gets what was there when the typing began, and gives false for what counts already. */
function useOwnText(now: string, take: (text: string, before: string) => Promise<boolean> | false) {
  const [own, setOwn] = useState<string | null>(null);
  const isTaking = useRef(false);
  const before = useRef(now);
  return {
    value: own ?? now,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      if (own === null) before.current = now;
      setOwn(event.target.value);
    },
    onTake: async () => {
      if (own === null || isTaking.current) return;
      const taken = take(own, before.current);
      if (taken === false) return setOwn(null);
      isTaking.current = true;
      const works = await taken;
      isTaking.current = false;
      if (works) setOwn((typed) => (typed === own ? null : typed));
    },
  };
}

/** Counts when you leave the box or press Enter. Something that is no such number goes back to what it was. */
function NumberRule({ name, about, now, most, onChange }: { name: string; about?: string; now: number; most: number; onChange: (number: number) => Promise<boolean> }) {
  const { value, onChange: write, onTake } = useOwnText(`${now}`, (text) => {
    const number = numberIn(text, 1, most);
    return number !== null && number !== now && onChange(number);
  });
  return (
    <label className="setting">
      <span>
        {name}
        {about && <small className="dim">{about}</small>}
      </span>
      <input className="input number" type="number" min={1} max={most} value={value} onChange={write} onBlur={() => void onTake()} onKeyDown={(event) => event.key === 'Enter' && void onTake()} />
    </label>
  );
}

function Paths({ now, onChange }: { now: string[]; onChange: (change: (now: string[]) => string[]) => Promise<boolean> }) {
  const { value, onChange: write, onTake } = useOwnText(now.join(', '), (text, before) => {
    const paths = pathsIn(text);
    // What came in meanwhile, such as with “Never approve this folder”, stays beside what was typed.
    return paths.join() !== now.join() && onChange((all) => withTyped(all, pathsIn(before), paths));
  });
  return (
    <label className="textsetting">
      <span>Never when it changes</span>
      <input className="input codebox" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="billing/**, migrations/**" value={value} onChange={write} onBlur={() => void onTake()} onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && void onTake()} />
      <small className="dim">Paths with a comma between them.</small>
    </label>
  );
}

const ALWAYS = [
  'The agent read all of it and found nothing. It can only say no: the rules are checked by Puffin',
  'All checks passed on the last commit, and there is at least one',
  'No draft, no open comment, and nobody asked for changes',
  'It changes no workflow, hook, install script, list of packages, key, or instructions for agents',
  'It hides nothing: no links in the file system, submodules, attributes of git, files in LFS, files that can now be run, or invisible characters',
  'It goes into the default branch, and GitHub does not merge it by itself after an approval',
  'Right before it approves, Puffin asks GitHub again. If anything is different, the agent looks again',
];

const Always = () => (
  <section className="part" aria-label="These always count too">
    <h3>These always count too</h3>
    <ul className="can">
      {ALWAYS.map((text) => (
        <li key={text}>
          <Icon name="check" />
          <span>{text}</span>
        </li>
      ))}
    </ul>
    <p className="dim">When somebody asks for changes in something that Puffin approved, or takes it back, approving stops in this project and you hear why.</p>
  </section>
);

function Tried({ pulls }: { pulls: TriedPull[] }) {
  if (!pulls.length) return null;
  const { would, came } = inTwo(pulls);
  return (
    <>
      <section className="part" aria-label="Would have been approved">
        <h3>Would have been approved</h3>
        <div>{would.length ? would.map((pull) => <Row key={pull.source.url} pull={pull} />) : <p className="dim">None, with these rules.</p>}</div>
      </section>
      {came.length > 0 && (
        <section className="part" aria-label="Would have come to you">
          <h3>Would have come to you</h3>
          <div>
            {came.map((pull) => (
              <Row key={pull.source.url} pull={pull} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}

const SAYS = { missed: 'You asked for changes', agreed: 'You approved it too', alone: 'You did not look yet' };

function Row({ pull: { source, author, lines, kinds, is, stops } }: { pull: TriedPull }) {
  return (
    <button type="button" className="rowbtn prrow" data-tip={source.title} data-tip-if-cut onClick={() => focusInside(openSource(source).id)}>
      <Icon name={is === 'stopped' ? 'front_hand' : is === 'missed' ? 'error' : 'check_circle'} className={is === 'missed' ? 'bad' : is === 'stopped' ? undefined : 'good'} />
      <span className="two">
        <b>
          <Theirs text={source.title} />
        </b>
        <small>
          {source.number} of <bdi>{author.login}</bdi> · {plural(lines, 'line')}
          {kinds.length > 0 && ` · ${kinds.map((kind) => KIND_NAMES[kind].toLowerCase()).join(', ')}`}
        </small>
      </span>
      <span className="says">{is === 'stopped' ? stops[0] && <Reason stop={stops[0]} /> : SAYS[is]}</span>
    </button>
  );
}
