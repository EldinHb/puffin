import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toProblem, visible, type ChatState } from '../../protocol/index.ts';
import { openBranchChanges } from '../changes/open.ts';
import { loadChat, useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { arrived } from '../lib/arrivals.ts';
import { drawNow, focusInside } from '../lib/focus.ts';
import { flash } from '../lib/motion.ts';
import { useProblem } from '../lib/problems.ts';
import { useStore } from '../lib/store.ts';
import { cx, dayAndTime } from '../lib/text.ts';
import type { Tab } from '../panes/workspace.ts';
import { canRead, openPull } from '../plugins/git/github.ts';
import { KeyNotice } from '../plugins/git/KeyNotice.tsx';
import { act, useCall } from '../plugins/git/proposals.ts';
import { isApart, NotAllMine, refusalOf, Subjects, usePush, whyNothing } from '../plugins/git/PushToPull.tsx';
import { link } from '../plugins/git/repository.ts';
import { say, showSnack } from '../shell/state.ts';
import { openChat } from './actions.ts';
import { hasMerged, isFinished, isOver, isTrouble, saidInFull, type BranchNow } from './branch-words.ts';
import { getNewer, goOnWith, lookAtBranches, moving, type Refusal } from './branches.ts';
import { About, defaultOf, Refused } from './BranchList.tsx';
import { CleanUp } from './CleanUp.tsx';
import { openCleanUp } from './cleaning.ts';
import { Notice } from './Notice.tsx';
import { wantedBranch } from './open-branches.ts';
import { nameOf } from './repositories.ts';
import { useBranchesOf, whyFixed } from './useBranchesOf.ts';

/** What the branches of a chat are, and all that can be done with them. */
export function BranchesTab({ tab }: { tab: Tab }) {
  const chatId = tab.about!;
  const chat = useEngine((state) => state.chats.get(chatId));
  const mustLoad = useEngine((state) => state.connection === 'online' && state.chats.get(chatId)?.loaded === false);
  const [problem, setProblem] = useProblem();
  useEffect(() => {
    if (!mustLoad) return;
    loadChat(chatId).then(
      () => setProblem(null),
      (error: unknown) => setProblem(toProblem(error)),
    );
  }, [chatId, mustLoad, setProblem]);
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Branches of this chat">
      <div className="col map">
        {problem && <Notice problem={problem} />}
        {chat && <Branches tabId={tab.id} chat={chat} />}
      </div>
    </div>
  );
}

function Branches({ tabId, chat: state }: { tabId: string; chat: ChatState }) {
  const { chat } = state;
  const branches = useBranchesOf(chat, true);
  const { rows, separateFrom, isLooking } = branches;
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const isMoving = useStore(moving, (all) => all.includes(chat.id));
  const goal = useStore(wantedBranch, (one) => (one?.chatId === chat.id ? one.name : null));
  const page = useRef<HTMLDivElement>(null);
  const fixed = whyFixed(state);
  const isOff = fixed !== null || isMoving || undefined;
  const from = defaultOf(rows);
  const all = rows.flatMap((row) => row.all);

  useEffect(() => {
    if (goal === null) return;
    const card = page.current!.querySelector<HTMLElement>(`[data-branch="${CSS.escape(goal)}"]`);
    if (!card) return;
    wantedBranch.set(null);
    card.scrollIntoView({ block: 'nearest' });
    card.focus({ preventScroll: true });
    flash(card);
  }, [goal, rows]);

  const goOn = async (name: string | null) => {
    if (isOff) return;
    const refused = await goOnWith(chat.id, name);
    setRefusal(refused);
    drawNow();
    // The user can be typing somewhere else by now.
    const { activeElement } = document;
    if (activeElement !== document.body && !page.current?.contains(activeElement)) return;
    const to = refused ? '[data-refusal]' : name === null ? '.bcard' : `[data-branch="${CSS.escape(name)}"]`;
    page.current?.querySelector<HTMLElement>(to)?.focus({ preventScroll: refused === null });
  };
  const stay = () => {
    setRefusal(null);
    drawNow();
    page.current?.querySelector('h2')?.focus();
  };

  return (
    <div ref={page} className="mapin">
      <header>
        <h2 tabIndex={-1} data-first>
          Branches of this chat
        </h2>
        <p className="dim">
          {chat.title}
          {isLooking && <span role="status"> · Looking on GitHub…</span>}
        </p>
      </header>
      <About branches={branches} fixed={fixed} isCard />
      {refusal &&
        (refusal.problem ? (
          <div data-refusal tabIndex={-1}>
            <Notice problem={refusal.problem} />
          </div>
        ) : (
          <Refused chat={state} buildsOn={refusal.buildsOn} onStay={stay} onLeave={() => setRefusal(null)} />
        ))}
      {!rows.length && <p className="dim">This chat has no branch of its own yet. The first comes when you accept its work into a new branch.</p>}
      {chat.repositories.map(({ repositoryId }) => {
        const own = all.filter((one) => one.repositoryId === repositoryId);
        if (!own.length) return null;
        const name = nameOf(repositoryId);
        return (
          <section key={repositoryId} aria-label={name}>
            <p className="trunk">
              <Icon name="folder" />
              <b>{name}</b>
              <span className="dim">from {from}</span>
            </p>
            <ol>
              {separateFrom && (
                <li className="node is-now">
                  <i className="knot" />
                  <section className="bcard" aria-label="New branch" tabIndex={-1}>
                    <Top name="New branch" isCurrent />
                    <p>Nothing in it yet. You name it when you accept.</p>
                  </section>
                </li>
              )}
              {own.map((branch) => (
                <Card key={branch.name} tabId={tabId} chat={state} branch={branch} isOff={isOff} hasProblem={branches.problem !== null} goesWith={rows.find((row) => row.name === branch.name)!.all.length} onGoOn={() => void goOn(branch.name)} />
              ))}
            </ol>
          </section>
        );
      })}
      {rows.length > 0 && !separateFrom && !refusal?.buildsOn.length && (
        <div className="sep">
          <button type="button" className="tonal" aria-disabled={isOff} onClick={() => void goOn(null)}>
            <Icon name="add" />
            Start something separate
          </button>
          <span className="dim">A new branch from {from}, without the work above</span>
        </div>
      )}
      <CleanUp tabId={tabId} chat={chat} />
    </div>
  );
}

const Top = ({ name, isCurrent }: { name: string; isCurrent: boolean }) => (
  <div className="btop">
    <b>{name}</b>
    {isCurrent && (
      <span className="nowtag">
        <Icon name="check_circle" filled />
        Goes on here
      </span>
    )}
  </div>
);

/** What it means for the next Accept that something is wrong with the branch where the chat goes on. */
const meansFor = ({ state }: BranchNow) => (state === 'gone' ? 'Accept goes into a new branch' : state === 'behind' ? 'Accept waits until you have them' : 'Accept waits until they are together');

interface CardProps {
  tabId: string;
  chat: ChatState;
  branch: BranchNow;
  isOff: true | undefined;
  /** Puffin cannot ask GitHub now. */
  hasProblem: boolean;
  /** How many repositories have it. */
  goesWith: number;
  onGoOn: () => void;
}

function Card({ tabId, chat: { chat }, branch, isOff, hasProblem, goesWith, onGoOn }: CardProps) {
  const { repositoryId, name, isCurrent, last, pull, toPush, state, remote, isOnRemote } = branch;
  const card = useRef<HTMLElement>(null);
  const buttons = useRef<HTMLDivElement>(null);
  const isWrong = isTrouble(branch) || isOver(branch);
  const canGo = !isCurrent && !isFinished(branch);
  const said = [saidInFull(branch), branch.isOpen && 'Open in your folder', isTrouble(branch) && isCurrent && meansFor(branch)].filter(Boolean).join('. ');
  /** What the user sent last. Where somebody else pushed too there is nothing to push any more, and why it was refused stays. */
  const [tried, setTried] = useState<string>();
  /** Then it is not news any more that somebody opened a pull request by hand. */
  const [pushed, setPushed] = useState(false);
  const pushing = usePush({ chatId: chat.id, repositoryId, branch: name }, toPush?.commit ?? tried, `pull request ${pull?.number}`);
  const refused = toPush || isApart(state) ? pushing.problem : null;
  const key = `branch:${chat.id}:${repositoryId}:${name}`;
  const { isBusy, problem } = useCall(key);

  const commit = toPush?.commit;
  // What goes out with one click is what stood there to read. So when that is new, a click that was meant for before does nothing.
  useLayoutEffect(() => {
    if (!commit) return;
    buttons.current!.dataset.answers = '';
    arrived(buttons.current!);
  }, [commit]);

  /** The button can be gone after what it does. */
  const keepFocus = () => {
    drawNow();
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  };
  const push = async (isMeant = false) => {
    if (pull && toPush && !pushing.isBusy && !hasProblem) {
      setTried(toPush.commit);
      if (await pushing.push({ pull, toPush }, isMeant)) setPushed(true);
    }
    keepFocus();
  };
  const newer = async () => {
    if (isOff) return;
    // Git can bring them in where the branch is open, and Puffin where it is not.
    const works = await act(key, () => (branch.isOpen ? link.call('pull', { repositoryId, how: null }) : getNewer(chat.id, repositoryId, name)));
    await lookAtBranches(chat.id);
    if (works) showSnack(`${visible(name)} has the newer commits now`);
    keepFocus();
  };
  const makePull = async () => {
    if (isOff || hasProblem) return;
    if (!(await act(key, () => link.call('draftBranchPulls', { chatId: chat.id, places: [{ repositoryId, branch: name }] })))) {
      await lookAtBranches(chat.id); // Somebody can have opened one by hand.
      return keepFocus();
    }
    say('The agent writes the pull request');
    focusInside(openChat(chat.id).id);
  };

  return (
    <li className={cx('node', isCurrent && 'is-now', isFinished(branch) && 'is-over')}>
      <i className="knot">{hasMerged(branch) && <Icon name="merge" />}</i>
      <section ref={card} className="bcard" aria-label={visible(name)} tabIndex={-1} data-branch={name}>
        <Top name={visible(name)} isCurrent={isCurrent} />
        {last && (
          <p>
            <bdi>{last.title}</bdi> <span className="dim">· {dayAndTime(last.at)}</span>
          </p>
        )}
        {said && (
          <p className="nowis">
            {isWrong && <Icon name="error" className="trouble" />}
            <span>{said}</span>
          </p>
        )}
        {state === 'diverged' && !isFinished(branch) && !refused && (
          <p className="dim">
            Bring them together with <code>git pull</code> on this branch, or go on with another one.
          </p>
        )}
        {toPush && (
          <ul className="log pushed" aria-label="Not pushed yet">
            <Subjects toPush={toPush} />
          </ul>
        )}
        {toPush && <NotAllMine toPush={toPush} />}
        {refused && <KeyNotice problem={refusalOf(refused, state)} onMeant={() => void push(true)} />}
        {problem && !(problem.code === 'already-answered' && pushed) && (
          <Notice problem={problem.code === 'already-answered' && pull && !toPush ? { ...problem, fix: isApart(state) ? null : whyNothing({ name, state, isOnRemote }) } : problem} />
        )}
        <div ref={buttons} className="row">
          {toPush && pull && !isFinished(branch) && refused?.code !== 'diverged' && (
            <button type="button" className="filled" aria-disabled={hasProblem || pushing.isBusy || undefined} onClick={() => void push()}>
              {pushing.isBusy ? 'Pushing…' : `Push ${toPush.count > 1 ? 'them' : 'it'} to pull request ${pull.number}`}
            </button>
          )}
          {state === 'behind' && !isFinished(branch) && (
            <button type="button" className="filled" aria-disabled={isOff ?? (isBusy || undefined)} onClick={() => void newer()}>
              {isBusy ? 'Getting them…' : 'Get the newer commits'}
            </button>
          )}
          {canGo && (
            <button type="button" className="tonal" aria-disabled={isOff} onClick={onGoOn}>
              Go on with this
            </button>
          )}
          {pull ? (
            <button key="pull" type="button" className="text" onClick={() => focusInside(openPull(pull, tabId).id)}>
              Pull request {pull.number}
            </button>
          ) : (
            !isFinished(branch) &&
            remote === 'GitHub' &&
            canRead() && (
              <button key="make" type="button" className="text" aria-disabled={isOff ?? (hasProblem || isBusy || undefined)} onClick={() => void makePull()}>
                Make a pull request
              </button>
            )
          )}
          {isFinished(branch) && (state !== 'gone' || isOnRemote) && (
            <button type="button" className="text" aria-label={`Remove ${visible(name)}`} onClick={() => openCleanUp(chat.id, { repositoryId, name })}>
              Remove
            </button>
          )}
          {state !== 'gone' && (
            <button type="button" className="text" onClick={() => focusInside(openBranchChanges(chat.id, repositoryId, name, tabId).id)}>
              What changed
            </button>
          )}
        </div>
        {canGo && goesWith > 1 && <p className="dim">{goesWith === 2 ? 'Both repositories go' : `All ${goesWith} repositories go`} on with it.</p>}
      </section>
    </li>
  );
}
