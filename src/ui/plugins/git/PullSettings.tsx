import { useRef, useState, type ReactNode } from 'react';
import { YES, type AnyPull, type Own, type PullPlace, type PullSettings as Settings, type PullsForAll } from '../../../plugins/git/contract.ts';
import { Chip } from '../../chat/Composer.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Switch } from '../../components/Switch.tsx';
import type { IconName } from '../../icons/icons.ts';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { listed } from '../../lib/text.ts';
import { openMenu } from '../../shell/state.ts';
import { Slow } from '../Refused.tsx';
import { whereNow } from '../where.ts';
import { AgentChips } from './AgentChips.tsx';
import { allPulls, FOR_ALL, nameOfPlace, setForAll, setPlace } from './all-pulls.ts';
import { useCall } from './proposals.ts';
import { OWN } from './PullPart.tsx';
import { loginOf, ownWay } from './pull-list.ts';
import { openRules, trials } from './rules.ts';
import { SayYes } from './SayYes.tsx';

/** What agents may do with pull requests: first what goes out without asking, then the choices of one project, then those of all. */
export function PullSettings() {
  const { value, state } = allPulls.use({});
  const [chosen, choose] = useState<string | null>(null);
  if (!value) {
    return (
      <>
        <h2>Pull requests</h2>
        {state?.is === 'refused' ? <Notice problem={state.problem} /> : <Slow text="Asking GitHub…" />}
      </>
    );
  }
  const { places, forAll, pulls } = value;
  const { project } = whereNow();
  const now = project?.repositories.map(({ repositoryId }) => repositoryId) ?? [];
  const place = places.find(({ repositoryId }) => repositoryId === chosen) ?? places.find(({ repositoryId }) => now.includes(repositoryId)) ?? (project ? undefined : places[0]);
  return (
    <>
      <h2>Pull requests</h2>
      <WithoutAsking places={places} pulls={pulls} />
      {place ? (
        <OfPlace key={place.repositoryId} place={place} places={places} onChoose={choose} />
      ) : places.length ? (
        <section className="part" aria-label={`In ${project!.name}`}>
          <WhichProject name={project!.name} places={places} onChoose={choose} />
          <p className="dim">This project is not on GitHub, so there is nothing to choose for it. Your other projects are in the list above.</p>
        </section>
      ) : (
        <p className="dim">None of your projects is on GitHub.</p>
      )}
      <OfAll forAll={forAll} />
      <p className="dim">Agents work while Puffin runs on this computer, also with its window closed. What came in while it was off or asleep is picked up afterwards.</p>
    </>
  );
}

const GOES_OUT: { icon: IconName; does: string; what: string; isSo: (settings: Settings) => boolean }[] = [
  { icon: 'arrow_upward', does: 'Push and answer', what: 'on your own pull requests', isSo: ({ own }) => own === 'by-itself' },
  { icon: 'forum', does: 'Post comments', what: 'on pull requests of others', isSo: ({ comments, reviews }) => comments === 'post' && reviews !== 'nothing' },
];

function WithoutAsking({ places, pulls }: { places: PullPlace[]; pulls: AnyPull[] }) {
  const all = GOES_OUT.flatMap(({ isSo, ...one }) => {
    const where = places.filter(({ settings }) => settings.isOn && isSo(settings)).map(({ repositoryId }) => nameOfPlace(repositoryId)).sort();
    return where.length ? [{ ...one, what: `${one.what}, in ${listed(where)}` }] : [];
  });
  // Chosen for one pull request apart.
  for (const { repositoryId, numbers } of ownWay(places, pulls)) {
    all.push({ icon: 'arrow_upward', does: 'Push and answer', what: `on pull request ${listed(numbers.map(String))} in ${nameOfPlace(repositoryId)}, as you chose there` });
  }
  const login = loginOf(places);
  const title = all.length ? `What goes out as ${login} without asking` : `Nothing goes out as ${login} without asking`;
  return (
    <section className={all.length ? 'asyou some' : 'asyou'} aria-label="Without asking">
      <h3>{title}</h3>
      {all.length > 0 && (
        <>
          <ul>
            {all.map(({ icon, does, what }) => (
              <li key={`${does} ${what}`}>
                <Icon name={icon} />
                <span>
                  <b>{does}</b> {what}
                </span>
              </li>
            ))}
          </ul>
          <p className="dim">Everything else waits for your yes.</p>
        </>
      )}
    </section>
  );
}

const REVIEWS: Record<Settings['reviews'], string> = { asked: 'When my review is asked', all: 'All of them', nothing: 'Nothing' };
const APPROVE: Record<Settings['approve'], string> = { never: 'Never', try: 'Try it out first', 'by-itself': 'By itself' };
const COMMENTS: Record<Settings['comments'], string> = { ask: 'Ask me first', post: 'Post them by itself' };

/** `now` is absent for a project that is in none of the places. */
function WhichProject({ name, now, places, onChoose }: { name: string; now?: string; places: PullPlace[]; onChoose: (id: string) => void }) {
  return (
    <div className="setting">
      <h3>In this project</h3>
      {places.length > 1 || !now ? (
        <Chip label={`Project: ${name}`} onOpen={(anchor) => openMenu(anchor, 'Project', places.map((one) => ({ text: nameOfPlace(one.repositoryId), checked: one.repositoryId === now, run: () => onChoose(one.repositoryId) })))}>
          {name}
        </Chip>
      ) : (
        <span className="dim">{name}</span>
      )}
    </div>
  );
}

type Asks = keyof typeof YES_FOR;
/** What the settings become with that yes. */
const YES_FOR = { own: { own: 'by-itself' }, comments: { comments: 'post' }, approve: { approve: 'by-itself' } } as const;

function OfPlace({ place: { repositoryId, login, settings }, places, onChoose }: { place: PullPlace; places: PullPlace[]; onChoose: (id: string) => void }) {
  const { problem } = useCall(repositoryId);
  const [asks, setAsks] = useState<Asks | null>(null);
  const part = useRef<HTMLElement>(null);
  const name = nameOfPlace(repositoryId);
  const { isOn, own, reviews, comments } = settings;
  /** Back to the button that asked it. */
  const close = (id: Asks) => {
    setAsks(null);
    drawNow();
    part.current?.querySelector<HTMLElement>(`[data-of=${id}] [aria-pressed=true]`)?.focus();
  };
  const ask = (id: Asks) => (
    <SayYes title={YES[id].title} text={YES[id].text.replace('{project}', () => name).replace('{login}', () => login ?? 'you')} onNo={() => close(id)} onYes={() => void setPlace(repositoryId, YES_FOR[id]).then(() => close(id))} />
  );
  return (
    <section ref={part} className="part" aria-label={`In ${name}`}>
      <WhichProject name={name} now={repositoryId} places={places} onChoose={onChoose} />
      <div className="setting">
        <span>Let agents work on pull requests</span>
        <Switch isOn={isOn} label="Let agents work on pull requests" onChange={(isOn) => void setPlace(repositoryId, { isOn })} />
      </div>
      {isOn && (
        <>
          <Choice id="own" name="Your own" about="An agent fixes failing checks and comments of others, in the chat that made it. At most three rounds, then it comes to you." all={OWN} now={own} onChoose={(own: Own) => (own === 'by-itself' && settings.own !== own ? setAsks('own') : (setAsks(null), void setPlace(repositoryId, { own })))}>
            {asks === 'own' && ask('own')}
          </Choice>
          <Choice id="reviews" name="Reviews of others" about="An agent reads it as soon as Puffin sees it. It runs no code of it." all={REVIEWS} now={reviews} onChoose={(reviews: Settings['reviews']) => void setPlace(repositoryId, { reviews })} />
          {reviews !== 'nothing' && (
            <Choice id="comments" name="When it has comments" all={COMMENTS} now={comments} onChoose={(comments: Settings['comments']) => (comments === 'post' && settings.comments !== comments ? setAsks('comments') : (setAsks(null), void setPlace(repositoryId, { comments })))}>
              {asks === 'comments' && ask('comments')}
            </Choice>
          )}
          {reviews !== 'nothing' && (
            <Approve repositoryId={repositoryId} now={settings.approve} onChoose={(approve) => (approve === 'by-itself' && settings.approve !== approve ? setAsks('approve') : (setAsks(null), void setPlace(repositoryId, { approve })))}>
              {asks === 'approve' && ask('approve')}
            </Approve>
          )}
        </>
      )}
      {problem && <Notice problem={problem} />}
    </section>
  );
}

/** Nothing is approved yet. The trial says what the rules would have done. */
function Approve({ repositoryId, now, onChoose, children }: { repositoryId: string; now: Settings['approve']; onChoose: (approve: Settings['approve']) => void; children: ReactNode }) {
  const { value } = trials.use({ repositoryId });
  const { all = 0, would = 0, missed = 0 } = value?.counts ?? {};
  const about = now === 'never' ? 'Each one waits for you.' : `Puffin approves nothing yet.${all ? ` It would have approved ${would} of ${all}, and you did not agree with ${missed || 'none'}.` : ' It shows you what it would have approved.'}`;
  return (
    <Choice
      id="approve"
      name="Approve what is safe"
      about={about}
      all={APPROVE}
      now={now}
      onChoose={onChoose}
      beside={
        now === 'try' && (
          <button type="button" className="text" onClick={() => focusInside(openRules(repositoryId).id)}>
            Rules and trial
          </button>
        )
      }
    >
      {children}
    </Choice>
  );
}

function Choice<T extends string>({ id, name, about, all, now, onChoose, beside, children }: { id: string; name: string; about?: string; beside?: ReactNode; all: Record<T, string>; now: T; onChoose: (one: T) => void; children?: ReactNode }) {
  return (
    <div className="choice" data-of={id}>
      <span>
        <b>{name}</b>
        {about && <small className="dim">{about}</small>}
      </span>
      <div className="row">
        <div className="seg" role="group" aria-label={name}>
          {(Object.keys(all) as T[]).map((one) => (
            <button key={one} type="button" aria-pressed={one === now} onClick={() => onChoose(one)}>
              {all[one]}
            </button>
          ))}
        </div>
        {beside}
      </div>
      {children}
    </div>
  );
}

function OfAll({ forAll: { reviewer, leavesPart, signature } }: { forAll: PullsForAll }) {
  const { problem } = useCall(FOR_ALL);
  return (
    <section className="part" aria-label="In all projects">
      <h3>In all projects</h3>
      <div className="setting">
        <span>
          Agent for reviews
          <small className="dim">For your own, it is the agent of the chat.</small>
        </span>
        <AgentChips label="Agent for reviews" without="As in new chats" now={reviewer} onChange={(reviewer) => void setForAll({ reviewer })} />
      </div>
      <div className="setting">
        <span>
          Leave part of the subscription for you
          <small className="dim">Agents stop with pull requests when 80% of the week is used.</small>
        </span>
        <Switch isOn={leavesPart} label="Leave part of the subscription for you" onChange={(leavesPart) => void setForAll({ leavesPart })} />
      </div>
      <Signature key={signature} now={signature ?? ''} />
      {problem && <Notice problem={problem} />}
    </section>
  );
}

/** Counts when you leave the box or press Enter. */
function Signature({ now }: { now: string }) {
  const [text, setText] = useState(now);
  const take = () => text.trim() !== now && void setForAll({ signature: text.trim() || null });
  return (
    <label className="textsetting">
      <span>Last line of what agents write</span>
      <input className="input" maxLength={200} value={text} onChange={(event) => setText(event.target.value)} onBlur={take} onKeyDown={(event) => event.key === 'Enter' && !event.nativeEvent.isComposing && take()} />
      <small className="dim">Empty for none.</small>
    </label>
  );
}
