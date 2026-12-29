import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { MEANS_THEN, SIGNATURE, type PullRequest, type Thread, type Watch } from '../../../plugins/git/contract.ts';
import { openChat } from '../../chat/actions.ts';
import { agentItems, Chip, effortItems, modelItems } from '../../chat/Composer.tsx';
import { effortName } from '../../chat/models.ts';
import { lastChoice, resolve } from '../../chat/drafts.ts';
import { limitChoices, limitItems, limitName, whyNoLimit } from '../../chat/limit.ts';
import { Notice } from '../../chat/Notice.tsx';
import { engineState, useEngine } from '../../client.ts';
import { Words } from '../../components/Words.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { listed, plural, shortName } from '../../lib/text.ts';
import { openMenu } from '../../shell/state.ts';
import { isOnWatch, nameOfAuthor, pulls, watches, watchOf } from './github.ts';
import { projectWith, talkAbout } from './linking.ts';
import { useCall } from './proposals.ts';
import { OWN } from './PullPart.tsx';
import { endWatch, startWatch, STATES } from './watching.ts';

const ROUNDS = [1, 3, 5, 10, 20];

/** For a pull request of the user: letting Puffin watch it, or what it does there now. */
export function WatchPart({ repositoryId, url, threads, isOpen, setOpen }: { repositoryId: string; url: string; threads: Thread[]; isOpen: boolean; setOpen: (isOpen: boolean) => void }) {
  const pull = pulls.use({ repositoryId }).value?.pulls.find(({ source }) => source.url === url);
  const about = watches.use({}).value;
  const { problem } = useCall(url);
  const opener = useRef<HTMLButtonElement>(null);
  if (!about || !pull?.isMine) return null;
  const now = watchOf(about.watches, url);
  if (isOnWatch(now)) return <Watched watch={now} />;
  if (pull.state !== 'open') return null;
  if (pull.cannotWatch) return <p className="dim">Puffin cannot watch this one. {pull.cannotWatch}</p>;
  const close = () => {
    setOpen(false);
    drawNow();
    opener.current?.focus();
  };
  if (isOpen) return <Start pull={pull} threads={threads} means={about.means} notWith={about.notWith} onClose={close} onStarted={() => setOpen(false)} />;
  return (
    <div className="setting">
      <span>
        Let an agent work on new comments
        <small className="dim">You see first what that means.</small>
      </span>
      <button ref={opener} type="button" className="tonal" onClick={() => setOpen(true)}>
        Watch
      </button>
      {problem && <Notice problem={problem} />}
    </div>
  );
}

function Watched({ watch: { chatId, source, state, problem, rounds, mostRounds, asksFirst } }: { watch: Watch }) {
  const { isBusy, problem: own } = useCall(source.url);
  const wrong = own ?? problem;
  return (
    <section className="promptform" aria-label="Watching">
      <p>
        {STATES[state]}
        {rounds > 0 && <small className="dim"> Worked on comments {rounds} of at most {plural(mostRounds, 'time')}.</small>}
        <small className="dim"> {asksFirst ? 'Nothing goes out before you say yes.' : 'It pushes and answers by itself.'}</small>
      </p>
      {wrong && <Notice problem={wrong} />}
      <div className="row end">
        <button type="button" className="text" aria-disabled={isBusy || undefined} onClick={() => void endWatch(source.url)}>
          Stop watching
        </button>
        <button type="button" className="tonal" onClick={() => focusInside(openChat(chatId).id)}>
          Open the chat
        </button>
      </div>
    </section>
  );
}

function Start({ pull: { source, repositoryId }, threads, means, notWith, onClose, onStarted }: { pull: PullRequest; threads: Thread[]; means: string[]; notWith: { agentId: string; reason: string }[]; onClose: () => void; onStarted: () => void }) {
  const { isBusy, problem } = useCall(source.url);
  const state = useEngine((all) => all);
  const last = useStore(lastChoice, (one) => one);
  const [own, choose] = useState<{ agentId?: string; modelId?: string | null; effortId?: string | null }>({});
  const [rounds, setRounds] = useState(5);
  const [limit, setLimit] = useState<number | null>(null);
  const [signature, setSignature] = useState(SIGNATURE);
  const [ticked, setTicked] = useState<string[]>([]);
  const [withLeftOut, setLeftOut] = useState(false);
  const [then, setThen] = useState<keyof typeof MEANS_THEN>('prepare');
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => title.current?.focus(), []);

  const whyNot = (agentId: string) => notWith.find((one) => one.agentId === agentId)?.reason ?? state.agents.find(({ id }) => id === agentId)?.problem?.message ?? null;
  // The agent of the last chat, or else the first one that can do this.
  const first = [last.agentId, ...state.agents.map(({ id }) => id)].find((id) => id !== null && state.agents.some((one) => one.id === id) && !whyNot(id));
  const agentId = own.agentId ?? first;
  const chosen = agentId ? resolve(state, { ...last, ...(agentId !== last.agentId && { modelId: null, effortId: null }), ...own, agentId, modeId: null }) : null;
  const { agent, model, effortId } = chosen ?? { agent: null, model: null, effortId: null };
  const noLimit = whyNoLimit(model);
  const project = projectWith(repositoryId);
  const copies = state.repositories.find(({ id }) => id === repositoryId)?.copies ?? [];
  // A thread goes as one, with what others wrote in it.
  const there = threads.filter(({ isSolved, said }) => !isSolved && said.some(({ isMine }) => !isMine));
  const comments = there.filter(({ id }) => ticked.includes(id)).flatMap(({ said }) => said.flatMap(({ id, isMine }) => (isMine ? [] : [id])));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!agent || !model || !project || isBusy) return;
    const works = await startWatch(source.url, {
      repositoryId, number: source.number, projectId: project.id, agentId: agent.id, modelId: model.id, effortId,
      mostRounds: rounds, limit: noLimit ? null : limit, signature: signature.trim() || null, comments, asksFirst: then === 'prepare', ...(copies.length > 0 && { withLeftOut }),
    });
    if (works) onStarted();
  };
  const agents = (now: string) => agentItems(now, (agentId) => choose({ agentId, modelId: null, effortId: null }))().map((item) => ('id' in item && item.id ? { ...item, cannot: whyNot(item.id) } : item));

  return (
    <form className="promptform watchform" aria-label="Watch this pull request" onSubmit={(event) => void submit(event)} onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <h3 ref={title} tabIndex={-1}>
        Watch this pull request
      </h3>
      <ul>
        {means.map((text) => (
          <li key={text}>
            <Words text={text} />
          </li>
        ))}
      </ul>
      <div className="choice">
        <b>When the work is there</b>
        <div className="row">
          <div className="seg" role="group" aria-label="When the work is there">
            {(['prepare', 'by-itself'] as const).map((one) => (
              <button key={one} type="button" aria-pressed={one === then} onClick={() => setThen(one)}>
                {OWN[one]}
              </button>
            ))}
          </div>
        </div>
        <small className="dim" role="status">
          {MEANS_THEN[then]}
        </small>
      </div>
      {agent && model ? (
        <div className="chips">
          <Chip label={`Agent: ${agent.name}`} onOpen={(anchor) => openMenu(anchor, 'Agent', agents(agent.id))}>
            {agent.name}
          </Chip>
          <Chip label={`Model: ${model.name}`} onOpen={(anchor) => openMenu(anchor, 'Model', modelItems(anchor, agent, model.id, (modelId) => choose({ agentId: agent.id, modelId, effortId: null })))}>
            {shortName(model.name)}
          </Chip>
          {model.efforts.length > 0 && (
            <Chip label={`Effort: ${effortName(agent, model.id, effortId)}`} onOpen={(anchor) => openMenu(anchor, 'Effort', effortItems(agent, model.id, effortId, (effortId) => choose({ agentId: agent.id, modelId: model.id, effortId })))}>
              {effortName(agent, model.id, effortId)}
            </Chip>
          )}
          <Chip
            label={`Stops after ${plural(rounds, 'round')}`}
            tip="Each round works on the comments that are new. After this many it asks you."
            onOpen={(anchor) => openMenu(anchor, 'Rounds', [{ head: 'Stop and ask me after' }, ...ROUNDS.map((count) => ({ text: plural(count, 'round'), checked: count === rounds, run: () => setRounds(count) }))])}
          >
            {plural(rounds, 'round')}
          </Chip>
          <Chip
            label={`Spending limit: ${limitName(noLimit ? null : limit)}`}
            tip={noLimit ?? 'Spending limit for all of it'}
            onOpen={(anchor) => openMenu(anchor, 'Limit', limitItems(limitChoices(noLimit ? null : limit, 0, noLimit), noLimit, setLimit))}
          >
            {limitName(noLimit ? null : limit)}
          </Chip>
        </div>
      ) : (
        <p>
          None of your agents can do this now. {notWith.filter((one) => state.agents.some(({ id }) => id === one.agentId)).map(({ reason }) => reason).join(' ')}
        </p>
      )}
      {there.length > 0 && (
        <fieldset>
          <legend>Of the comments that are there already, work on</legend>
          {there.map(({ id, said }) => (
            <label key={id} className="tickline">
              <input type="checkbox" checked={ticked.includes(id)} onChange={() => setTicked((all) => (all.includes(id) ? all.filter((one) => one !== id) : [...all, id]))} />
              <span>
                {said.map((one) => (
                  <span key={one.id}>
                    <b>{nameOfAuthor(one)}</b> {one.text}
                  </span>
                ))}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <label>
        <span>Last line of each answer. Empty for none</span>
        <input className="input" maxLength={200} value={signature} onChange={(event) => setSignature(event.target.value)} />
      </label>
      {copies.length > 0 && (
        <label className="tickline">
          <input type="checkbox" checked={withLeftOut} onChange={() => setLeftOut(!withLeftOut)} />
          <span>The tests need {listed(copies)}. The agent can then read {copies.length === 1 ? 'that' : 'those'} too</span>
        </label>
      )}
      {problem && <Notice problem={problem} />}
      <div className="row end">
        <button type="button" className="text" onClick={onClose}>
          Cancel
        </button>
        <button className="filled" aria-disabled={isBusy || !agent || undefined}>
          {isBusy ? 'Starting…' : 'Start watching'}
        </button>
      </div>
    </form>
  );
}

/** Below a chat that Puffin runs by itself, where the message box is in the others. */
export function WatchFoot({ chatId }: { chatId: string }) {
  const watch = watches.use({}).value?.watches.findLast((one) => one.chatId === chatId);
  const opened = useEngine((state) => state.chats.get(chatId)?.chat.byItself?.open);
  const { isBusy, problem } = useCall(watch?.source.url ?? chatId);
  const isOn = isOnWatch(watch);
  // A no on the card where it stopped ends it too, but for these, where that is only about what the card says.
  const isAsked = useEngine((state) => state.chats.get(chatId)?.items.some((item) => item.kind === 'watch' && item.state === 'open' && item.why !== 'stranger' && item.why !== 'ready') ?? false);
  const wrong = problem ?? (isOn ? watch.problem : null);
  const isOver = watch && !isOn;
  return (
    // Who comes in with Enter is not on Stop: a second Enter never decides.
    <section className="composer watchfoot" aria-label="Watching" {...(!isOver && { tabIndex: -1, 'data-first': true })}>
      <div>
        <p>
          {isAsked ? 'Puffin waits for your answer above.' : watch ? STATES[watch.state] : 'Puffin runs this chat by itself.'} <span className="dim">You can read along, and not write here.</span>
        </p>
        {opened && opened.length > 0 && <small className="dim">You opened {listed(opened)} for it.</small>}
        {wrong && <Notice problem={wrong} />}
      </div>
      {isOn && !isAsked && (
        <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => void endWatch(watch.source.url)}>
          Stop watching
        </button>
      )}
      {isOver && <Own watch={watch} />}
    </section>
  );
}

/** The user can go on with it in a chat of their own. */
function Own({ watch: { source, chatId } }: { watch: Watch }) {
  const repositoryId = engineState().chats.get(chatId)?.chat.repositories[0]?.repositoryId;
  return (
    repositoryId && (
      <button type="button" className="tonal" data-first onClick={() => talkAbout(source, repositoryId)}>
        Start a chat about this
      </button>
    )
  );
}
