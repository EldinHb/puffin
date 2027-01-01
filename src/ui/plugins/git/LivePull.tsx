import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AnyPull, EndedPull } from '../../../plugins/git/contract.ts';
import { visible, type ChatState, type Source } from '../../../protocol/index.ts';
import { goToAsk } from '../../chat/actions.ts';
import { askRows } from '../../chat/asks.ts';
import { hasMerged, branchesNow } from '../../chat/branch-words.ts';
import { useBranches } from '../../chat/branches.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { openBranches } from '../../chat/open-branches.ts';
import { openResultOf } from '../../chat/stands.ts';
import { isAtWork } from '../../chat/turns.ts';
import { engineState, useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { WorkingMark } from '../../components/Mark.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { LOCAL, Waits } from '../../components/Waits.tsx';
import { arrived } from '../../lib/arrivals.ts';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { theComputer } from '../../lib/here.ts';
import { cx, dayAndTime } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { say } from '../../shell/state.ts';
import { allPulls, endedPulls, lookKey, mergeKey, refreshPull, removeKey, removeMerged } from './all-pulls.ts';
import { behindOf, deletableSides, deleteButton, doneOf, isUnsureOf, headOf, isQuiet, mergedBy, NOTHING_BEHIND, sidesOf, type CardNow, type ChatNow, type Done } from './card-words.ts';
import { canRead, openSource } from './github.ts';
import { OFF, PullBody } from './MergeCard.tsx';
import { trouble } from './pull-list.ts';
import { useCall, useCalls } from './proposals.ts';

// One live card for each pull request of a chat, from open to merged to a branch that is gone.

export const cardId = (url: string) => `pull:${url}`;

/** A pull request that a chat knows. `isOpened`: it was opened from a card in the chat, which has it in that place. */
export interface ChatPull extends CardNow {
  source: Source;
  isOpened: boolean;
  /** Below which turn its card stands otherwise. Null: at the end of the chat. */
  turnId: string | null;
}

export interface ChatPulls {
  cards: ChatPull[];
  done: Done | null;
}

const NONE: ChatPulls = { cards: [], done: null };

/** The pull requests of one chat, as they are now. */
export function useChatPulls(chat: ChatState | undefined): ChatPulls {
  const chatId = chat?.chat.id ?? '';
  const repositories = chat?.chat.repositories;
  const items = chat?.items;
  const opened = useMemo(() => (items ?? []).flatMap((item) => (item.kind === 'pull-request' ? item.drafts.flatMap(({ opened }) => opened ?? []) : [])), [items]);
  const isAbout = opened.length > 0 || Boolean(repositories?.some(({ branches }) => branches?.some(({ pull }) => pull))) || Boolean(items?.some((item) => item.kind === 'watch' || item.kind === 'round'));
  const all = allPulls.use({}, isAbout && canRead()).value;
  // The engine knows which ended from the branches of the chat, and also from what the chat no longer says.
  const ended = endedPulls.use({ chatId }, canRead() && Boolean(repositories?.length)).value;
  const isOver = Boolean(ended?.pulls.length);
  const places = useBranches(chatId, isAbout && canRead());
  const calls = useCalls();
  return useMemo(() => {
    if (!chat || !(isAbout || isOver)) return NONE;
    const mine = (all?.pulls ?? []).filter((one) => one.isMine);
    const over = ended?.pulls ?? [];
    const branches = chat.chat.repositories.flatMap(({ branches }) => branches ?? []);
    const sources = new Map<string, Source>();
    for (const source of opened) sources.set(source.url, source);
    for (const { source, chat: of } of mine) if (of?.chatId === chat.chat.id && !sources.has(source.url)) sources.set(source.url, source);
    for (const { source } of over) sources.set(source.url, source);
    for (const { pull } of branches) {
      const known = pull && mine.find(({ source }) => source.url === pull.url);
      if (known && !sources.has(pull.url)) sources.set(pull.url, known.source);
    }
    const isOpened = new Set(opened.map(({ url }) => url));
    const names = new Set([...sources.values()].map(({ repository }) => repository));
    const result = openResultOf(chat);
    const cards = [...sources.values()].map((source): ChatPull => {
      const { url, number } = source;
      const pull = mine.find((one) => one.source.url === url);
      const gone = over.find((one) => one.source.url === url);
      const branch = places?.flatMap((place) => place.branches).find((one) => one.pull?.url === url);
      const behind = pull ? behindOf(branch, result !== undefined) : NOTHING_BEHIND;
      const merging = calls[mergeKey(url)];
      const place = all?.places.find(({ repositoryId }) => repositoryId === pull?.repositoryId) ?? all?.places[0];
      const head = headOf({
        pull: gone ? undefined : pull, ended: gone, number, of: names.size > 1 ? source.repository.split('/').at(-1)! : null,
        isMerging: merging?.isBusy ?? false, isUnsure: isUnsureOf(merging?.problem),
        isPaused: all?.isPaused ?? false, behind, isLost: !pull && !gone && Boolean(place?.wrong),
      });
      const name = branches.find((one) => one.pull?.url === url)?.name;
      // Where the work that went in was first accepted.
      const accepted = name === undefined ? undefined : chat.items.find((item) => item.kind === 'result' && item.repositories.some((one) => one.accepted?.branch === name));
      return { url, number, source, head, pull, isPaused: all?.isPaused ?? false, ended: gone, isOpened: isOpened.has(url), turnId: accepted?.turnId ?? null };
    });
    return { cards, done: doneOf(chatNow(chat, cards, places)) };
  }, [chat, isAbout, isOver, all, ended, places, calls, opened]);
}

function chatNow(chat: ChatState, cards: ChatPull[], places: ReturnType<typeof useBranches>): ChatNow {
  const rows = branchesNow(chat.chat, places).rows.flatMap(({ all }) => all);
  const after = rows.find((one) => hasMerged(one) && (one.state === 'ahead' || one.state === 'diverged'));
  const current = rows.filter(({ isCurrent }) => isCurrent);
  const without = places?.flatMap((place) => place.branches).find((one) => one.isOfChat && !one.pull && !one.isMerged && one.state !== 'gone');
  const team = chat.chat.team?.state;
  return {
    cards,
    hasResult: openResultOf(chat) !== undefined,
    cameAfter: after ? { branch: after.name, base: after.base ?? 'the default branch' } : null,
    noPull: without?.name ?? null,
    isBusy: isAtWork(chat) || team === 'stopped' || askRows(chat).some(({ isNeeded }) => isNeeded),
    current: current.length ? { branches: [...new Set(current.map(({ name }) => name))], isMerged: current.every(hasMerged) } : null,
  };
}

/** `chatId` is undefined in the Inbox without its chat. */
export function LivePull({ source, chatId }: { source: Source; chatId: string }) {
  const { url, number } = source;
  const all = allPulls.use({}, canRead());
  const ended = endedPulls.use({ chatId }, canRead()).value?.pulls.find((one) => one.source.url === url);
  const pull = ended ? undefined : all.value?.pulls.find((one) => one.source.url === url && one.isMine);
  const place = all.value?.places.find(({ repositoryId }) => repositoryId === (pull?.repositoryId ?? ended?.repositoryId)) ?? all.value?.places[0];
  const isPaused = all.value?.isPaused ?? false;
  const chat = useEngine((state) => state.chats.get(chatId));
  const head = useChatHead(chat, source, pull, ended, isPaused, place?.wrong !== null);
  const card = useRef<HTMLDivElement>(null);
  const looking = useCall(lookKey(url));

  // What had the focus can go with a change.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const had = focused.current;
    if (!had || had.isConnected) return;
    focused.current = null;
    if (document.activeElement === document.body) card.current?.querySelector<HTMLElement>('h3')?.focus();
  });
  // A change is said once, while the chat is in view. Not one between two waiting states.
  const said = useRef({ row: head.row, title: head.title });
  useEffect(() => {
    const was = said.current;
    said.current = { row: head.row, title: head.title };
    if (was.title === head.title || was.row === 'asking' || (isQuiet(was.row) && isQuiet(head.row))) return;
    if (card.current?.checkVisibility()) say(head.title);
  }, [head.row, head.title]);

  const [isLong, setLong] = useState(false);
  const isAsking = head.row === 'asking' && head.icon !== 'cloud_off' && canRead();
  useEffect(() => {
    if (!isAsking) return;
    const timer = setTimeout(() => setLong(true), 5000);
    return () => clearTimeout(timer);
  }, [isAsking]);

  const lookAgain = async () => {
    say('Looking again');
    if (await refreshPull(url)) say(head.title);
  };
  const title = pull?.source.title ?? ended?.source.title ?? source.title;
  const base = ended?.base || pull?.base;
  const branch = pull?.branch ?? ended?.branch;
  const titleId = `pull-head-${url}`;
  const bad = place && trouble(place);
  return (
    <div ref={card} className="msg" onFocus={({ target }) => void (focused.current = target)} onBlur={({ relatedTarget }) => relatedTarget && !card.current?.contains(relatedTarget) && void (focused.current = null)}>
      <Entering as="section" kind="grow" className="card proposal pullcard" id={cardId(url)} label={head.title}>
        <div className="pullhead">
          <h3 id={titleId} tabIndex={-1}>
            {head.look === 'working' ? <WorkingMark /> : <Icon name={head.icon} filled={head.look === 'good'} className={head.look} />}
            <span>{head.title}</span>
          </h3>
          {canRead() && !ended && (
            <button type="button" className={cx('icon', looking.isBusy && 'turning')} aria-label={`Look again at pull request ${number}`} data-tip="Look again" aria-disabled={looking.isBusy || undefined} onClick={() => void lookAgain()}>
              <Icon name="sync" />
            </button>
          )}
        </div>
        <div>
          <button type="button" className="link" onClick={() => focusInside(openSource(source).id)}>
            <Theirs text={title} />
          </button>
          <small className="dim">
            {source.repository}
            {branch && base ? `, ${visible(branch)} into ${visible(base)}` : ''}
          </small>
        </div>
        {!canRead() ? (
          <p className="dim">{OFF}</p>
        ) : ended ? (
          <Ended ended={ended} chatId={chatId} login={place?.login ?? null} />
        ) : pull?.state === 'open' ? (
          <PullBody pull={pull} place={place} isPaused={isPaused} chatId={chatId} />
        ) : (
          <>
            {bad && <Notice problem={{ code: 'github-unavailable', message: bad, fix: null }} />}
            {!bad && looking.problem && <Notice problem={looking.problem} />}
            {isAsking && isLong && (
              <div className="setting">
                <span className="dim">GitHub takes long to answer.</span>
                <button type="button" className="text" {...linkProps(url)}>
                  Open on GitHub
                </button>
              </div>
            )}
          </>
        )}
      </Entering>
    </div>
  );
}

/** The heading and state of one, with what its chat says about work that stays behind. */
function useChatHead(chat: ChatState | undefined, source: Source, pull: AnyPull | undefined, ended: EndedPull | undefined, isPaused: boolean, isWrong: boolean) {
  const { url, number } = source;
  const places = useBranches(chat?.chat.id ?? '', chat !== undefined && canRead());
  const { isBusy, problem } = useCall(mergeKey(url));
  const branch = places?.flatMap((place) => place.branches).find((one) => one.pull?.url === url);
  const behind = pull && chat ? behindOf(branch, openResultOf(chat) !== undefined) : NOTHING_BEHIND;
  const many = (chat?.chat.repositories.length ?? 0) > 1;
  return headOf({ pull, ended, number, of: many ? source.repository.split('/').at(-1)! : null, isMerging: isBusy, isUnsure: isUnsureOf(problem), isPaused, behind, isLost: !pull && !ended && isWrong });
}

/** Merged or closed, by whom and when, and for both places whether the branch is still there. */
function Ended({ ended, chatId, login }: { ended: EndedPull; chatId: string; login: string | null }) {
  const { source: { url, number }, state, at, commit, base, branch, there, here } = ended;
  const { isBusy, problem } = useCall(removeKey(url));
  const looking = useCall(lookKey(url));
  const group = useRef<HTMLDivElement>(null);
  const button = deleteButton(ended);
  const isMerged = state === 'merged';
  // Said once it is known, and not before.
  const were = useRef({ there: there.is, here: here.is });
  useEffect(() => {
    const was = were.current;
    were.current = { there: there.is, here: here.is };
    if (!group.current?.checkVisibility()) return;
    for (const [now, before, where] of [[there.is, was.there, 'GitHub'], [here.is, was.here, theComputer()]] as const) if (now === 'removed' && before !== 'removed') say(`${visible(branch)} is deleted on ${where}`);
  }, [there.is, here.is, branch]);
  const remove = async () => {
    if (isBusy) return;
    const hadFocus = group.current?.parentElement?.contains(document.activeElement);
    const works = removeMerged(url, deletableSides(ended));
    drawNow();
    if (hadFocus) group.current?.focus();
    if (!(await works)) {
      drawNow();
      if (hadFocus) group.current?.parentElement?.querySelector<HTMLElement>('[data-delete]')?.focus();
    }
  };
  // It stays because of what the base does not have, which the clean up asks about first.
  const isUnknown = isMerged && (there.is === 'unknown' || here.is === 'unknown');
  const hasMore = !isMerged || Boolean(there.hasMore || here.hasMore);
  // A click that was meant for what stood there before deletes nothing.
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (row.current) arrived(row.current);
  }, [button, hasMore, isUnknown]);
  return (
    <div className="pullbody">
      {isMerged ? (
        <p>
          {mergedBy(ended, login)}{' '}
          <span className="dim">
            {at !== null && dayAndTime(at)}
            {commit && (
              <>
                {at !== null && ', '}
                <button type="button" className="link" {...linkProps(url.replace(/pull\/\d+$/, `commit/${commit}`))}>
                  commit {commit.slice(0, 7)}
                </button>
              </>
            )}
          </span>
        </p>
      ) : (
        <p>Its work is not in {base ? visible(base) : 'the default branch'}. You can open it again on GitHub.</p>
      )}
      <div ref={group} className="pullfacts" role="group" aria-label={`The branch ${visible(branch)}`} tabIndex={-1}>
        {sidesOf(ended).map(({ key, icon, look, says, words, isDim }) => (
          <p key={key} className={cx(look, isDim && 'dim')}>
            {icon === 'working' ? <WorkingMark /> : icon ? <Icon name={icon} filled={icon === 'check_circle'} /> : <span />}
            <span>
              {says && <span className="sr">{says}</span>}
              <bdi>{words}</bdi>
            </span>
          </p>
        ))}
      </div>
      {problem && <Notice problem={problem} />}
      {isUnknown && looking.problem && <Notice problem={looking.problem} />}
      <Waits box={row} className="row end" data-answers>
        {!isMerged && (
          <button {...LOCAL} type="button" className="text" {...linkProps(url)}>
            Open on GitHub
          </button>
        )}
        {isUnknown && (
          <button type="button" className="text" aria-label={`Look again at pull request ${number}`} aria-disabled={looking.isBusy || undefined} onClick={() => void (looking.isBusy || refreshPull(url))}>
            {looking.isBusy ? 'Looking…' : 'Look again'}
          </button>
        )}
        {hasMore && (
          <button {...LOCAL} type="button" className="text" aria-label={`Clean up branches, with that of pull request ${number}`} onClick={() => openBranches(chatId, branch)}>
            Clean up branches
          </button>
        )}
        {isMerged && button && (
          <button type="button" className="tonal" data-delete aria-disabled={isBusy || undefined} onClick={() => void remove()}>
            {problem ? 'Try again' : button}
          </button>
        )}
      </Waits>
    </div>
  );
}

/** At the end of the chat, about all of its pull requests together. */
export function WorkDone({ chatId, done }: { chatId: string; done: Done }) {
  const { isDone, words, next, go } = done;
  return (
    <Entering as="section" kind="rise" className="msg workdone" id={`${chatId}-work-done`} label="The work of this chat">
      <Icon name={isDone ? 'check_circle' : 'merge'} filled={isDone} className={isDone ? 'good' : undefined} />
      <p>
        {isDone && <b>The work of this chat is done. </b>}
        {words} {next}
      </p>
      {go && (
        <button
          type="button"
          className="text"
          onClick={() => {
            if (go.to === 'card') goToAsk(chatId, cardId(go.url));
            else if (go.to === 'result') {
              const result = openResultOf(engineState().chats.get(chatId));
              if (result) goToAsk(chatId, result.id);
            }
            else openBranches(chatId, go.branch);
          }}
        >
          {go.label}
        </button>
      )}
    </Entering>
  );
}
