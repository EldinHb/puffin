import { useRef, useState } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import type { AnyPull, PullPlace } from '../../../plugins/git/contract.ts';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { WorkingMark } from '../../components/Mark.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { Words } from '../../components/Words.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { cx, listed } from '../../lib/text.ts';
import { openTab } from '../../panes/workspace.ts';
import { Slow } from '../Refused.tsx';
import { pluginsOn } from '../registry.ts';
import { openTerminalFor } from '../terminal/terminals.ts';
import { allPulls, FOR_ALL, nameOfPlace, setPlace } from './all-pulls.ts';
import { nameOfAuthor, openSource } from './github.ts';
import { isFreeToMerge } from './MergeCard.tsx';
import { PauseButton } from './PauseButton.tsx';
import { useCall } from './proposals.ts';
import { clock, grouped, GROUPS, isAtWork, saysOf, trouble, troubles, withoutAsking, type Whose } from './pull-list.ts';

const WHOSE: Record<Whose, string> = { all: 'All', mine: 'Yours', others: 'Of others' };
const NONE: Record<Whose, string> = { all: 'No pull request is open.', mine: 'None of yours is open.', others: 'None of others is open.' };

/** The pull requests of all projects, by who has the ball. */
export function AllPulls({ isInView }: TabProps) {
  const { value, state } = allPulls.use({}, isInView);
  const { problem } = useCall(FOR_ALL);
  return (
    <div className="scroll" tabIndex={0} data-first role="region" aria-label="Pull requests">
      <div className="col page source pulls">
        {value ? <Shown {...value} /> : <h2>Pull requests</h2>}
        {!value && (state?.is === 'refused' ? <Notice problem={state.problem} /> : <Slow text="Asking GitHub…" />)}
        {problem && <Notice problem={problem} />}
      </div>
    </div>
  );
}

function Shown({ isPaused, places, pulls }: { isPaused: boolean; places: PullPlace[]; pulls: AnyPull[] }) {
  const [whose, setWhose] = useState<Whose>('all');
  const [showsDone, setShowsDone] = useState(false);
  const isOn = places.some(({ settings }) => settings.isOn);
  const wrong = troubles(places, nameOfPlace);
  if (!places.length) {
    return (
      <>
        <h2>Pull requests</h2>
        <p className="dim">None of your projects is on GitHub. Open a folder with a repository that is, and its pull requests show up here.</p>
      </>
    );
  }
  if (places.every((place) => place.wrong?.is === 'signed-out')) return <SignedOut text={trouble({ ...places[0]!, lookedAt: null })!} />; // Without a list there is nothing old.
  const groups = grouped(pulls, whose).filter((one) => one.pulls.length);
  return (
    <>
      <div className="pagehead">
        <h2>Pull requests</h2>
        <PauseButton />
      </div>
      {isOn && isPaused && <p role="status">Paused. Nothing goes out by itself, and no agent begins. One that is at work finishes first. What you do yourself still works. After “Go on”, Puffin asks GitHub how everything is now, before it sends anything.</p>}
      {wrong.map(({ text, is }) => (
        <p key={text} className="notice calm" role="status">
          <Icon name={is === 'offline' ? 'cloud_off' : is === 'limit' ? 'pause_circle' : 'error'} />
          <span>
            <Words text={text} />
          </span>
        </p>
      ))}
      {!isOn && <FirstTime places={places} pulls={pulls} />}
      <div className="filters">
        <div className="seg" role="group" aria-label="Whose">
          {(Object.keys(WHOSE) as Whose[]).map((one) => (
            <button key={one} type="button" aria-pressed={one === whose} onClick={() => setWhose(one)}>
              {WHOSE[one]}
            </button>
          ))}
        </div>
        {isOn && (
          <button type="button" className="text" onClick={() => focusInside(openTab('settings', 'pulls').id)}>
            What is allowed
          </button>
        )}
      </div>
      {!groups.length && <p className="dim">{NONE[whose]}</p>}
      <div>
        {groups.map(({ ball, pulls }) => {
          const isFold = ball === 'done';
          const name = `${GROUPS[ball]}, ${pulls.length}`;
          return (
            <section key={ball} aria-label={GROUPS[ball]}>
              <h3 className="groupname">
                {isFold ? (
                  <button type="button" className="fold" aria-expanded={showsDone} onClick={() => setShowsDone(!showsDone)}>
                    <Icon name="chevron_right" />
                    <span>{name}</span>
                  </button>
                ) : (
                  name
                )}
              </h3>
              {(!isFold || showsDone) && pulls.map((pull) => <Row key={pull.source.url} pull={pull} waitsForYou={ball === 'you'} isPaused={isPaused} />)}
            </section>
          );
        })}
      </div>
    </>
  );
}

function Row({ pull, waitsForYou, isPaused }: { pull: AnyPull; waitsForYou: boolean; isPaused: boolean }) {
  const { source, repositoryId, status, isMine, asOf } = pull;
  const works = isAtWork(status);
  return (
    <button type="button" className="rowbtn prrow" data-tip={source.title} data-tip-if-cut onClick={() => focusInside(openSource(source).id)}>
      {works ? <WorkingMark /> : <Icon name="merge" />}
      <span className="two">
        <b>
          <Theirs text={source.title} />
        </b>
        <small>
          {nameOfPlace(repositoryId)} {source.number} · {isMine ? 'yours' : `of ${nameOfAuthor(pull)}`}
          {asOf && ` · As of ${clock(asOf)}`}
          {/* Also while something else waits there, such as an answer of an agent. */}
          {status.is !== 'to-merge' && isFreeToMerge(pull) && ' · Approved, you can merge it'}
          {pull.autoMerge?.isOn && ' · Auto merge is on'}
        </small>
      </span>
      <span className={cx('says', waitsForYou && 'needed', works && 'working')}>{saysOf(pull, isPaused)}</span>
    </button>
  );
}

function SignedOut({ text }: { text: string }) {
  const hasTerminal = pluginsOn().some(({ id }) => id === 'terminal');
  return (
    <>
      <h2>Pull requests</h2>
      <p className="notice" role="status">
        <Icon name="error" />
        <span>
          <Words text={text} />
        </span>
      </p>
      {hasTerminal && (
        <div className="row">
          <button type="button" className="tonal" onClick={() => openTerminalFor(null)}>
            Open a terminal
          </button>
        </div>
      )}
    </>
  );
}

const CAN = ['Your own: an agent fixes failing checks and comments, and shows you before it pushes', 'Of others: an agent reviews what is asked of you, and shows you before it posts'];
const NOTHING_MERGED = 'Nothing is approved or merged by itself';

function FirstTime({ places, pulls }: { places: PullPlace[]; pulls: AnyPull[] }) {
  const can = places.some(({ settings }) => settings.approve === 'by-itself' || settings.merge === 'by-itself') ? CAN : [...CAN, NOTHING_MERGED];
  return (
    <>
      <p>Agents can take care of these for you. Turn it on for a project, and Puffin starts carefully: agents prepare, and you decide what is sent.</p>
      <ul className="can">
        {can.map((text) => (
          <li key={text}>
            <Icon name="check" />
            <span>{text}</span>
          </li>
        ))}
      </ul>
      {places.map((place) => (
        <TurnOn key={place.repositoryId} place={place} pulls={pulls.filter(({ repositoryId, state }) => repositoryId === place.repositoryId && state === 'open')} />
      ))}
      <p className="dim">You can change what is allowed at any time, in Settings, Pull requests.</p>
    </>
  );
}

function TurnOn({ place: { repositoryId, settings }, pulls }: { place: PullPlace; pulls: AnyPull[] }) {
  const { isBusy, problem } = useCall(repositoryId);
  const button = useRef<HTMLButtonElement>(null);
  const name = nameOfPlace(repositoryId);
  const mine = pulls.filter(({ isMine }) => isMine).length;
  const asked = pulls.filter(({ asksYou }) => asksYou).length;
  const begins = settings.reviews === 'nothing' ? 0 : pulls.filter(({ status }) => status.is === 'asks-review').length;
  const again = withoutAsking(settings);
  const turnOn = async () => {
    const page = button.current?.closest<HTMLElement>('.scroll');
    if (!(await setPlace(repositoryId, { isOn: true }))) return;
    drawNow();
    page?.focus(); // The button is gone.
    page?.scrollTo(0, 0);
  };
  return (
    <div className="setting">
      <span>
        {name}
        <small className="dim">
          {mine ? `${mine} of yours ${mine === 1 ? 'is' : 'are'} open` : 'None of yours is open'}, {asked ? `${asked} ${asked === 1 ? 'waits' : 'wait'} for your review` : 'and none waits for your review'}
        </small>
        {begins > 0 && <small className="dim">Turn it on, and {begins === 1 ? 'an agent starts on this one now' : begins === 2 ? 'agents start on these 2 now' : `agents start on these ${begins} now, two at a time`}.</small>}
        {again.length > 0 && <small className="dim">You said yes to this before, so it goes out again without asking: {listed(again.map(({ does }) => does.toLowerCase()))}.</small>}
      </span>
      <button ref={button} type="button" className="tonal" aria-label={`Turn on for ${name}`} aria-disabled={isBusy || undefined} onClick={() => void turnOn()}>
        Turn on
      </button>
      {problem && <Notice problem={problem} />}
    </div>
  );
}
