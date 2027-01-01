import { useRef, useState, type ReactNode } from 'react';
import { NOT_TRIED, type AnyPull, type Own, type PullPlace, type PullSettings as Settings, type PullsForAll } from '../../../plugins/git/contract.ts';
import { Chip } from '../../chat/Composer.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Switch } from '../../components/Switch.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { listed, plural } from '../../lib/text.ts';
import { openMenu } from '../../shell/state.ts';
import { Slow } from '../Refused.tsx';
import { whereNow } from '../where.ts';
import { AgentChips } from './AgentChips.tsx';
import { allPulls, FOR_ALL, nameOfPlace, setForAll, setOwn, setPlace } from './all-pulls.ts';
import { isOnWatch, watches } from './github.ts';
import { useCall } from './proposals.ts';
import { OWN } from './PullPart.tsx';
import { PauseButton } from './PauseButton.tsx';
import { chosenByItself, loginOf, ownWay, withoutAsking } from './pull-list.ts';
import { openRules, trials } from './rules.ts';
import { SayYes, SayYesFor, settingWith, type Asks } from './SayYes.tsx';
import { WentBackNote } from './WentBackNote.tsx';
import { theComputer } from '../../lib/here.ts';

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
  const { places, forAll, pulls, isPaused } = value;
  const { project } = whereNow();
  const now = project?.repositories.map(({ repositoryId }) => repositoryId) ?? [];
  const place = places.find(({ repositoryId }) => repositoryId === chosen) ?? places.find(({ repositoryId }) => now.includes(repositoryId)) ?? (project ? undefined : places[0]);
  return (
    <>
      <h2>Pull requests</h2>
      <WithoutAsking places={places} pulls={pulls} isPaused={isPaused} />
      {place ? (
        <OfPlace key={place.repositoryId} place={place} pulls={pulls} places={places} onChoose={choose} />
      ) : places.length ? (
        <section className="part" aria-label={`In ${project!.name}`}>
          <WhichProject name={project!.name} places={places} onChoose={choose} />
          <p className="dim">This project is not on GitHub, so there is nothing to choose for it. Your other projects are in the list above.</p>
        </section>
      ) : (
        <p className="dim">None of your projects is on GitHub.</p>
      )}
      <OfAll forAll={forAll} />
      <p className="dim">Agents work while Puffin runs on {theComputer()}, also with its window closed. What came in while it was off or asleep is picked up afterwards.</p>
    </>
  );
}

function WithoutAsking({ places, pulls, isPaused }: { places: PullPlace[]; pulls: AnyPull[]; isPaused: boolean }) {
  const on = places.filter(({ settings }) => settings.isOn);
  const all = [...new Set(on.flatMap(({ settings }) => withoutAsking(settings)))].map((one) => {
    const where = on.filter(({ settings }) => one.isSo(settings)).map(({ repositoryId }) => nameOfPlace(repositoryId)).sort();
    return { icon: one.icon, does: one.does, what: `${one.what}, in ${listed(where)}` };
  });
  // Chosen for one pull request apart.
  for (const { repositoryId, numbers } of ownWay(places, pulls)) {
    all.push({ icon: 'arrow_upward', does: 'Push and answer', what: `on pull request ${listed(numbers.map(String))} in ${nameOfPlace(repositoryId)}, as you chose there` });
  }
  const watched = watches.use({}).value?.watches.filter((one) => isOnWatch(one) && !one.asksFirst) ?? [];
  for (const repository of new Set(watched.map(({ source }) => source.repository))) {
    const some = watched.filter(({ source }) => source.repository === repository);
    all.push({ icon: 'visibility', does: 'Push and answer', what: `on pull request ${listed(some.map(({ source }) => String(source.number)))} in ${repository}, which Puffin watches` });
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
          <p className="dim">Everything else waits for your yes. What was sent is in the Inbox, under “For your information”.</p>
          {isPaused && <p role="status">Pull requests are paused now, so none of this goes out.</p>}
          <div className="row">
            <PauseButton />
          </div>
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

/** Beside what turns it on again. */
const Again = ({ all }: { all: { does: string }[] }) => all.length > 0 && <small className="dim">You said yes to this before, so it goes out again without asking: {listed(all.map(({ does }) => does.toLowerCase()))}.</small>;

const MERGE: Record<Settings['merge'], string> = { never: 'Say nothing', ask: 'Ask me when it is ready', 'by-itself': 'Merge by itself' };

function OfPlace({ place, pulls, places, onChoose }: { place: PullPlace; pulls: AnyPull[]; places: PullPlace[]; onChoose: (id: string) => void }) {
  const { repositoryId, settings } = place;
  const { problem } = useCall(repositoryId);
  const [asks, setAsks] = useState<Asks | null>(null);
  /** What the user wants instead of “By itself”, while some have that as a choice of their own. */
  const [instead, setInstead] = useState<Own | null>(null);
  const [failed, setFailed] = useState<number[]>([]);
  const part = useRef<HTMLElement>(null);
  const name = nameOfPlace(repositoryId);
  const { isOn, own, reviews, comments, approve, merge } = settings;
  const again = withoutAsking(settings);
  /** What only waits for reviews to be on. */
  const withReviews = withoutAsking({ ...settings, reviews: 'asked' }).filter((one) => !again.includes(one));
  const apart = chosenByItself(repositoryId, pulls);
  /** Back to the button that asked it. */
  const close = (id: Asks) => {
    setAsks(null);
    setInstead(null);
    drawNow();
    part.current?.querySelector<HTMLElement>(`[data-of=${id}] [aria-pressed=true]`)?.focus();
  };
  /** What goes out without asking needs a yes, right below the choice. All else counts at once. */
  const take = (id: Asks, change: Partial<Settings>) => {
    const [key, value] = Object.entries(settingWith(id))[0]!;
    setInstead(null);
    setFailed([]);
    if (change.own && change.own !== 'by-itself' && own === 'by-itself' && apart.length) return (setAsks(null), setInstead(change.own));
    if (change[id] === value && settings[key as Asks] !== value) return setAsks(id);
    setAsks(null);
    void setPlace(repositoryId, change);
  };
  const goBack = async (to: Own, isAll: boolean) => {
    const works = await setPlace(repositoryId, { own: to });
    if (works && isAll) {
      const all = await Promise.all(apart.map(async ({ source: { url, number } }) => ({ number, isBack: await setOwn(url, { own: null }) })));
      setFailed(all.filter(({ isBack }) => !isBack).map(({ number }) => number));
    }
    close('own');
  };
  const ask = (id: Asks) => asks === id && <SayYesFor asks={id} place={place} onNo={() => close(id)} onYes={() => void setPlace(repositoryId, settingWith(id)).then(() => close(id))} />;
  return (
    <section ref={part} className="part" aria-label={`In ${name}`}>
      <WhichProject name={name} now={repositoryId} places={places} onChoose={onChoose} />
      <div className="setting">
        <span>
          Let agents work on pull requests
          {!isOn && <Again all={again} />}
        </span>
        <Switch isOn={isOn} label="Let agents work on pull requests" onChange={(isOn) => void setPlace(repositoryId, { isOn })} />
      </div>
      {isOn && (
        <>
          <Choice id="own" name="Your own" about="An agent fixes failing checks and comments of others, in the chat that made it. At most three rounds, then it comes to you." all={OWN} now={own} onChoose={(own: Own) => take('own', { own })}>
            {ask('own')}
            {instead && <Instead to={instead} numbers={apart.map(({ source }) => source.number)} onNo={() => close('own')} onYes={(isAll) => void goBack(instead, isAll)} />}
            {failed.length > 0 && <p role="alert">Puffin could not take back {named(failed)}. Agents still push and answer there without asking. You can change it in its tab.</p>}
          </Choice>
          <Choice id="reviews" name="Reviews of others" about="An agent reads it as soon as Puffin sees it. It runs no code of it." all={REVIEWS} now={reviews} onChoose={(reviews: Settings['reviews']) => void setPlace(repositoryId, { reviews })}>
            <Again all={withReviews} />
          </Choice>
          {reviews !== 'nothing' && (
            <Choice id="comments" name="When it has comments" all={COMMENTS} now={comments} onChoose={(comments: Settings['comments']) => take('comments', { comments })}>
              {ask('comments')}
            </Choice>
          )}
          {reviews !== 'nothing' && (
            <Approve place={place} onChoose={(approve) => take('approve', { approve })}>
              {ask('approve')}
              {approve === 'by-itself' && NOT_TRIED.approve && <small className="dim">{NOT_TRIED.approve}</small>}
              <WentBackNote place={place} />
            </Approve>
          )}
          <Choice
            id="merge"
            name="Merge your own"
            about="You can always merge one yourself in its tab, as soon as GitHub allows it. This is what Puffin does without being told, once somebody else who can write there approved the last commit, all checks passed on it and no comment is open. Puffin cannot know whether that person looked themselves or let an agent approve."
            all={MERGE}
            now={merge}
            onChoose={(merge: Settings['merge']) => take('merge', { merge })}
          >
            {ask('merge')}
            {merge === 'by-itself' && asks !== 'merge' && NOT_TRIED.merge && <small className="dim">{NOT_TRIED.merge}</small>}
          </Choice>
        </>
      )}
      {problem && <Notice problem={problem} />}
    </section>
  );
}

const named = (numbers: number[]) => `pull request${numbers.length === 1 ? '' : 's'} ${listed(numbers.map(String))}`;

/** The project gets more careful. Those that have a choice of their own would go on by themselves. */
function Instead({ to, numbers, onYes, onNo }: { to: Own; numbers: number[]; onYes: (isAll: boolean) => void; onNo: () => void }) {
  const [isAll, setAll] = useState(true);
  const [one, itself] = numbers.length === 1 ? ['has', 'its own choice'] : ['have', 'their own choice'];
  const names = named(numbers);
  return (
    <SayYes title={`Change this to “${OWN[to]}”?`} text={`${names[0]!.toUpperCase()}${names.slice(1)} ${one} “By itself” as ${itself}. Without a tick here, agents go on pushing and answering there without asking.`} yes="Change it" onNo={onNo} onYes={() => onYes(isAll)}>
      <label className="tickline">
        <input type="checkbox" checked={isAll} onChange={() => setAll(!isAll)} />
        <span>Change {names} too</span>
      </label>
    </SayYes>
  );
}

function Approve({ place: { repositoryId, settings: { approve: now } }, onChoose, children }: { place: PullPlace; onChoose: (approve: Settings['approve']) => void; children: ReactNode }) {
  const { value } = trials.use({ repositoryId });
  const { all = 0, would = 0, missed = 0 } = value?.counts ?? {};
  const about: Record<Settings['approve'], string> = {
    never: 'Each one waits for you.',
    try: `Puffin approves nothing yet.${all ? ` It would have approved ${would} of ${all}, and you did not agree with ${missed || 'none'}.` : ' It shows you what it would have approved.'}`,
    'by-itself': `Only when all your rules hold.${value ? ` ${plural(value.today ?? 0, 'approval')} went out in the last day, of at most ${value.rules.perDay}.` : ''}`,
  };
  return (
    <Choice
      id="approve"
      name="Approve what is safe"
      about={about[now]}
      all={APPROVE}
      now={now}
      onChoose={onChoose}
      beside={
        now !== 'never' && (
          <button type="button" className="text" onClick={() => focusInside(openRules(repositoryId).id)}>
            {now === 'try' ? 'Rules and trial' : 'Rules'}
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
