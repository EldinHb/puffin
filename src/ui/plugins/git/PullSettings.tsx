import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { YES, type Own, type PullPlace, type PullSettings as Settings, type PullsForAll } from '../../../plugins/git/contract.ts';
import { agentItems, Chip, effortItems, effortName, modelItems, shortName } from '../../chat/Composer.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Switch } from '../../components/Switch.tsx';
import type { IconName } from '../../icons/icons.ts';
import { drawNow } from '../../lib/focus.ts';
import { listed } from '../../lib/text.ts';
import { openMenu } from '../../shell/state.ts';
import { Slow } from '../Refused.tsx';
import { whereNow } from '../where.ts';
import { allPulls, FOR_ALL, loginOf, nameOfPlace, setForAll, setPlace } from './all-pulls.ts';
import { useCall } from './proposals.ts';
import { OWN } from './PullPart.tsx';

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
  const { places, forAll } = value;
  const now = whereNow().project?.repositories.map(({ repositoryId }) => repositoryId) ?? [];
  const place = places.find(({ repositoryId }) => repositoryId === chosen) ?? places.find(({ repositoryId }) => now.includes(repositoryId)) ?? places[0];
  return (
    <>
      <h2>Pull requests</h2>
      <WithoutAsking places={places} />
      {place ? <OfPlace key={place.repositoryId} place={place} places={places} onChoose={choose} /> : <p className="dim">None of your projects is on GitHub.</p>}
      <OfAll forAll={forAll} />
      <p className="dim">Agents work while Puffin runs on this computer, also with its window closed. What came in while it was off or asleep is picked up afterwards.</p>
    </>
  );
}

const GOES_OUT: { icon: IconName; does: string; what: string; isSo: (settings: Settings) => boolean }[] = [
  { icon: 'arrow_upward', does: 'Push and answer', what: 'on your own pull requests', isSo: ({ own }) => own === 'by-itself' },
  { icon: 'forum', does: 'Post comments', what: 'on pull requests of others', isSo: ({ comments, reviews }) => comments === 'post' && reviews !== 'nothing' },
];

function WithoutAsking({ places }: { places: PullPlace[] }) {
  const all = GOES_OUT.flatMap(({ isSo, ...one }) => {
    const where = places.filter(({ settings }) => settings.isOn && isSo(settings)).map(({ repositoryId }) => nameOfPlace(repositoryId)).sort();
    return where.length ? [{ ...one, where }] : [];
  });
  const login = loginOf(places);
  const title = all.length ? `What goes out as ${login} without asking` : `Nothing goes out as ${login} without asking`;
  return (
    <section className={all.length ? 'asyou some' : 'asyou'} aria-label="Without asking">
      <h3>{title}</h3>
      {all.length > 0 && (
        <>
          <ul>
            {all.map(({ icon, does, what, where }) => (
              <li key={does}>
                <Icon name={icon} />
                <span>
                  <b>{does}</b> {what}, in {listed(where)}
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
const COMMENTS: Record<Settings['comments'], string> = { ask: 'Ask me first', post: 'Post them by itself' };

function OfPlace({ place: { repositoryId, login, settings }, places, onChoose }: { place: PullPlace; places: PullPlace[]; onChoose: (id: string) => void }) {
  const { problem } = useCall(repositoryId);
  const [asks, setAsks] = useState<keyof typeof YES | null>(null);
  const part = useRef<HTMLElement>(null);
  const name = nameOfPlace(repositoryId);
  const { isOn, own, reviews, comments } = settings;
  /** Back to the button that asked it. */
  const close = (id: keyof typeof YES) => {
    setAsks(null);
    drawNow();
    part.current?.querySelector<HTMLElement>(`[data-of=${id}] [aria-pressed=true]`)?.focus();
  };
  const ask = (id: keyof typeof YES) => (
    <Ask id={id} project={name} login={login ?? 'you'} onNo={() => close(id)} onYes={() => void setPlace(repositoryId, id === 'own' ? { own: 'by-itself' } : { comments: 'post' }).then(() => close(id))} />
  );
  return (
    <section ref={part} className="part" aria-label={`In ${name}`}>
      <div className="setting">
        <h3>In this project</h3>
        {places.length > 1 ? (
          <Chip label={`Project: ${name}`} onOpen={(anchor) => openMenu(anchor, 'Project', places.map((one) => ({ text: nameOfPlace(one.repositoryId), checked: one.repositoryId === repositoryId, run: () => onChoose(one.repositoryId) })))}>
            {name}
          </Chip>
        ) : (
          <span className="dim">{name}</span>
        )}
      </div>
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
        </>
      )}
      {problem && <Notice problem={problem} />}
    </section>
  );
}

function Choice<T extends string>({ id, name, about, all, now, onChoose, children }: { id: string; name: string; about?: string; all: Record<T, string>; now: T; onChoose: (one: T) => void; children?: ReactNode }) {
  return (
    <div className="choice" data-of={id}>
      <span>
        <b>{name}</b>
        {about && <small className="dim">{about}</small>}
      </span>
      <div className="seg" role="group" aria-label={name}>
        {(Object.keys(all) as T[]).map((one) => (
          <button key={one} type="button" aria-pressed={one === now} onClick={() => onChoose(one)}>
            {all[one]}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/** One yes, in what others will notice of it. */
function Ask({ id, project, login, onYes, onNo }: { id: keyof typeof YES; project: string; login: string; onYes: () => void; onNo: () => void }) {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => box.current?.focus(), []);
  const { title, text } = YES[id];
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onNo();
  };
  return (
    <section ref={box} className="fullask" tabIndex={-1} aria-label={title} onKeyDown={onKey}>
      <b>{title}</b>
      <p>{text.replace('{project}', () => project).replace('{login}', () => login)}</p>
      <div className="row">
        <button type="button" className="tonal" onClick={onYes}>
          Let them
        </button>
        <button type="button" className="text" onClick={onNo}>
          Cancel
        </button>
      </div>
    </section>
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
        <Reviewer now={reviewer} />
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

function Reviewer({ now }: { now: PullsForAll['reviewer'] }) {
  const agents = useEngine((state) => state.agents);
  const agent = agents.find(({ id }) => id === now?.agentId);
  const model = agent?.models.find(({ id }) => id === now?.modelId);
  const pick = (agentId: string) => {
    const next = agents.find(({ id }) => id === agentId);
    const first = next?.models.find(({ id }) => id === next.defaultModelId) ?? next?.models[0];
    if (next && first) void setForAll({ reviewer: { agentId, modelId: first.id, effortId: first.defaultEffortId } });
  };
  const name = agent?.name ?? now?.agentId ?? 'As in new chats';
  return (
    <div className="chips">
      <Chip label={`Agent for reviews: ${name}`} onOpen={(anchor) => openMenu(anchor, 'Agent for reviews', [{ text: 'As in new chats', checked: !now, run: () => void setForAll({ reviewer: null }) }, ...agentItems(now?.agentId ?? '', pick)()])}>
        {name}
      </Chip>
      {now && agent && (
        <Chip label={`Model: ${model?.name ?? now.modelId}`} onOpen={(anchor) => openMenu(anchor, 'Model', modelItems(anchor, agent, now.modelId, (modelId) => void setForAll({ reviewer: { agentId: agent.id, modelId, effortId: agent.models.find(({ id }) => id === modelId)?.defaultEffortId ?? null } })))}>
          {shortName(model?.name ?? now.modelId)}
        </Chip>
      )}
      {now && agent && model && model.efforts.length > 0 && (
        <Chip label={`Effort: ${effortName(agent, model.id, now.effortId)}`} onOpen={(anchor) => openMenu(anchor, 'Effort', effortItems(agent, model.id, now.effortId, (effortId) => void setForAll({ reviewer: { ...now, effortId } })))}>
          {effortName(agent, model.id, now.effortId)}
        </Chip>
      )}
    </div>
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
