import { ANSWER_LATER, LOCAL, useAway, Waits } from '../../components/Waits.tsx';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { AnyPull, PullPlace, Way } from '../../../plugins/git/contract.ts';
import { PRODUCT, visible, type BranchesOf, type Source } from '../../../protocol/index.ts';
import { goToAsk, openChat } from '../../chat/actions.ts';
import { useAnswering } from '../../chat/answering.ts';
import { useBranches } from '../../chat/branches.ts';
import { Chip } from '../../chat/Composer.tsx';
import { drafts, setDraft } from '../../chat/drafts.ts';
import { Entering } from '../../chat/Entering.tsx';
import { Exact } from '../../chat/Exact.tsx';
import { Notice } from '../../chat/Notice.tsx';
import { openBranches } from '../../chat/open-branches.ts';
import { openResultOf } from '../../chat/stands.ts';
import { engineState, useEngine } from '../../client.ts';
import { FixedIcon, Icon } from '../../components/Icon.tsx';
import { Theirs } from '../../components/Theirs.tsx';
import { theComputer } from '../../lib/here.ts';
import { arrived } from '../../lib/arrivals.ts';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { plural } from '../../lib/text.ts';
import { linkProps } from '../../shell/links.ts';
import { openMenu, say } from '../../shell/state.ts';
import { allPulls, autoKey, leaveMerge, mergeKey, mergePull, readyKey, readyPull, setRemoves, updatePull } from './all-pulls.ts';
import { AutoOn, AutoQuestion } from './AutoMerge.tsx';
import { afterSays, approvers, behindOf, canMergeNow, isUnsureOf, deletesWhere, factsOf, FACT_ICONS, headOf, inTheWay, LINKS, WAY_MEANS, WAY_NAMES, WAYS, type Behind, type ButtonKey, type Fact, type Head } from './card-words.ts';
import { canRead, openSource } from './github.ts';
import { trouble } from './pull-list.ts';
import { PushOne } from './PushToPull.tsx';
import { forgetCall, useCall } from './proposals.ts';
import { Reason } from './PullPart.tsx';

// What one of the user's own needs before it can go in, and merging it: the same in its card in the chat, in its tab and
// in the Inbox. A question for a yes has the fixed look of approvals, and names what stands in it.

export const OFF = 'The plugin Git is off. Turn it on under Plugins to go on with this.';

/** How the user chose that one goes in, by its address, for as long as the window is open. GitHub's default until then. */
const chosenWays = createStore<Record<string, Way>>({});

type Branch = BranchesOf['branches'][number];

/** The branch of this pull request in its chat, and what would stay behind of it. */
export function useBehind(chatId: string | undefined, url: string): { behind: Behind; branch: Branch | undefined; repositoryId: string | undefined } {
  const places = useBranches(chatId ?? '', Boolean(chatId) && canRead());
  const hasResult = useEngine((state) => openResultOf(state.chats.get(chatId ?? '')) !== undefined);
  for (const place of places ?? []) {
    const branch = place.branches.find(({ pull }) => pull?.url === url);
    if (branch) return { behind: behindOf(branch, hasResult), branch, repositoryId: place.repositoryId };
  }
  return { behind: behindOf(undefined, hasResult), branch: undefined, repositoryId: undefined };
}

/** The heading of the card, or else the part itself: where the focus goes when what had it is gone. */
export const focusHead = (part: Element | null) => (part?.closest('.pullcard')?.querySelector<HTMLElement>('h3[tabindex]') ?? (part as HTMLElement | null))?.focus();

/** The state of one, as its heading and its buttons have it. */
export function useHead(pull: AnyPull, place: PullPlace | undefined, isPaused: boolean, chatId: string | undefined, of: string | null = null) {
  const { url, number } = pull.source;
  const { behind, branch, repositoryId } = useBehind(chatId, url);
  const { isBusy, problem } = useCall(mergeKey(url));
  const head = headOf({ pull, ended: undefined, number, of, isMerging: isBusy, isUnsure: isUnsureOf(problem), isPaused, behind, isLost: false });
  return { head, behind, branch, repositoryId, isWrong: Boolean(place?.wrong) };
}

interface BodyProps {
  pull: AnyPull;
  place: PullPlace | undefined;
  isPaused: boolean;
  /** Where its work is, for what would stay behind. */
  chatId?: string | undefined;
  /** Beside the card of the agent, which has its question already. */
  isBeside?: boolean;
  /** Below the card of an agent the answer comes first, and merging second. */
  head?: Head;
}

export function PullBody({ pull, place, isPaused, chatId = pull.chat?.chatId, isBeside = false }: BodyProps) {
  const { source, status, merge, autoMerge, after, standing } = pull;
  const { url, number } = source;
  const login = place?.login ?? null;
  const { isInbox, give } = useAnswering();
  const { head, behind, branch, repositoryId, isWrong } = useHead(pull, place, isPaused, chatId);
  const hasChat = useEngine((state) => chatId !== undefined && state.chats.has(chatId));
  const merging = useCall(mergeKey(url));
  const auto = useCall(autoKey(url));
  const other = useCall(readyKey(url));
  const wrong = merging.problem ?? auto.problem ?? other.problem ?? pull.problem;
  const picked = useStore(chosenWays, (all) => all[url]);
  const [isAsked, setAsked] = useState<'merge' | 'auto' | null>(null);
  const part = useRef<HTMLDivElement>(null);
  // A chat can know nothing of the branch, such as for one that was opened outside Puffin.
  const isHere = branch && branch.state !== 'gone';
  const removes = after?.removes ?? false;
  const wayOf = (ways: Way[], else_: Way) => (picked && ways.includes(picked) ? picked : else_);
  const way = merge ? wayOf(merge.ways, merge.way) : autoMerge?.way;
  const ways = merge?.ways ?? autoMerge?.ways ?? [];

  // Gone while something is wrong: what is shown is from before.
  const keys = [head.main, ...head.others].filter((key): key is ButtonKey => key !== null && !(isWrong && ['merge', 'anyway', 'auto', 'ready', 'update'].includes(key)) && !(isBeside && key === 'question') && !['push', 'result', 'branch'].includes(key));
  const mayChoose = keys.some((key) => key === 'merge' || key === 'anyway' || key === 'auto') && !autoMerge?.isOn;
  const stops = merge ? inTheWay(merge.stops, behind, pull.branch) : [];
  const asked = isAsked === 'merge' && merge && canMergeNow(pull) && !isWrong ? 'merge' : isAsked === 'auto' && keys.includes('auto') ? 'auto' : null;

  // Asked anew when something changes while it is open, and never again by itself after it went.
  const question = asked === 'merge' ? JSON.stringify([merge!.commit, merge!.base, way, removes, stops]) : null;
  const was = useRef<string | null>(null);
  useEffect(() => {
    if (was.current && question && was.current !== question) say('Something changed. Read it again.');
    was.current = question;
  }, [question]);
  useEffect(() => {
    if (isAsked && !asked) setAsked(null);
  }, [isAsked, asked]);
  // Whether it took the merge was not known. A look at GitHub from after that shows it still open, so it can be tried again.
  const isSettled = isUnsureOf(merging.problem) && !place?.wrong && (place?.lookedAt ?? 0) > (merging.at ?? Infinity);
  useEffect(() => {
    if (isSettled) forgetCall(mergeKey(url));
  }, [isSettled, url]);
  const answer = async (call: () => Promise<boolean>, said: string) => {
    if (isInbox) return give('', call, said); // What went wrong stands here.
    const hadFocus = part.current?.contains(document.activeElement);
    if (!(await call())) return false;
    setAsked(null);
    drawNow();
    if (hadFocus && (document.activeElement === document.body || part.current?.contains(document.activeElement))) focusHead(part.current);
    say(said);
    return true;
  };
  const cancel = () => {
    const was = isAsked;
    setAsked(null);
    drawNow();
    const back = part.current?.querySelector<HTMLElement>(was === 'auto' ? '[data-key="auto"]' : '[data-key="merge"], [data-key="anyway"]');
    if (back) back.focus();
    else focusHead(part.current);
  };
  const solve = () => {
    const text = `Bring the newest commits of ${visible(pull.base)} into ${visible(pull.branch)} and solve the clashes. Keep what both sides meant.`;
    const tab = openChat(chatId!);
    const now = drafts.get()[chatId!]?.trimEnd();
    setDraft(chatId!, now ? `${now}\n${text}` : text);
    focusInside(tab.id);
  };

  // A click that was meant for what stood there before does nothing to a button that comes in its place.
  const row = useRef<HTMLDivElement>(null);
  const before = useRef(keys.join());
  useLayoutEffect(() => {
    if (before.current === keys.join()) return;
    before.current = keys.join();
    if (!row.current) return;
    row.current.dataset.answers = '';
    arrived(row.current);
  });

  const button = (key: ButtonKey) => {
    const isMain = key === head.main;
    const look = isMain ? (key === 'merge' ? 'filled' : 'tonal') : 'text';
    const props = { key, type: 'button' as const, className: look, 'data-key': key };
    const busy = other.isBusy || undefined;
    const ask = (what: 'merge' | 'auto') => () => setAsked(what);
    switch (key) {
      case 'merge':
        return <button {...props} aria-label={`Merge pull request ${number}`} onClick={ask('merge')}>Merge</button>;
      case 'anyway':
        return <button {...props} aria-label={`Merge pull request ${number} anyway`} onClick={ask('merge')}>Merge anyway</button>;
      case 'auto':
        return <button {...props} aria-label={`Turn on auto merge for pull request ${number}`} onClick={ask('auto')}>Turn on auto merge</button>;
      case 'ready':
        return <button {...props} aria-disabled={busy} onClick={() => standing && void answer(() => readyPull(url, standing.commit), `Pull request ${number} is ready for review`)}>{busy ? 'Marking it…' : 'Ready for review'}</button>;
      case 'update':
        return <button {...props} aria-disabled={busy} onClick={() => standing && void answer(() => updatePull(url, standing.commit), 'Getting them')}>{busy ? 'Getting them…' : 'Get them into the branch'}</button>;
      case 'solve':
        return hasChat && <button {...LOCAL} {...props} onClick={solve}>Ask the agent to solve it</button>;
      case 'look':
        return <button {...LOCAL} {...props} onClick={() => focusInside(openSource(source).id)}>Look at the comments</button>;
      case 'checks':
        return <button {...LOCAL} {...props} {...linkProps(`${url}/checks`)}>See the checks</button>;
      case 'github':
        return <button {...LOCAL} {...props} {...linkProps(url)}>Open on GitHub</button>;
      case 'question':
        return hasChat && pull.chat?.itemId && <button {...LOCAL} {...props} onClick={() => goToAsk(pull.chat!.chatId, pull.chat!.itemId!)}>Go to its question</button>;
      case 'agent':
        return pull.workId && <button {...LOCAL} {...props} onClick={() => focusInside(openChat(pull.workId!).id)}>What the agent did</button>;
      default:
        return null;
    }
  };
  // The main one is last, at the right.
  const ordered = [...keys.filter((key) => key !== head.main), ...keys.filter((key) => key === head.main)];
  const bad = place && trouble(place);

  return (
    <div ref={part} className="pullbody" tabIndex={-1}>
      {bad && <Notice problem={{ code: 'github-unavailable', message: bad, fix: null }} />}
      {wrong && !bad && <Notice problem={wrong} />}
      <Facts pull={pull} chatId={chatId} main={head.main} />
      {(behind.toPush > 0 || behind.isResult || behind.isApart) && branch && repositoryId && (
        <>
          {behind.toPush > 0 && (
            <div className="behind">
              <p>
                <b>{plural(behind.toPush, 'commit')} of <bdi>{visible(branch.name)}</bdi> {behind.toPush > 1 ? 'are' : 'is'} not in it yet.</b>
                <small className="dim">{behind.toPush > 1 ? 'They are' : 'It is'} only on {theComputer()}.</small>
              </p>
              {branch.pull && <PushOne chatId={chatId!} repositoryId={repositoryId} of={null} branch={{ ...branch, pull: branch.pull }} />}
            </div>
          )}
          {behind.isResult && (
            <div className="setting">
              <span>
                <b>A result of this chat is not in it yet.</b>
                <small className="dim">You have not accepted it.</small>
              </span>
              <button type="button" className="text" onClick={() => goToResult(chatId!)}>
                Go to the result
              </button>
            </div>
          )}
          {behind.isApart && (
            <div className="setting">
              <span>
                <b><bdi>{visible(branch.name)}</bdi> has other commits here than on GitHub.</b>
              </span>
              <button type="button" className="text" onClick={() => openBranches(chatId!, branch.name)}>
                Look at the branch
              </button>
            </div>
          )}
        </>
      )}
      {autoMerge && <AutoOn pull={pull} login={login} isPaused={isPaused} />}
      {asked === 'merge' ? (
        <MergeQuestion
          key={question}
          pull={pull}
          login={login}
          way={way!}
          removes={removes}
          isHere={isHere}
          stops={stops}
          isBusy={merging.isBusy}
          onCancel={cancel}
          onYes={() => void answer(() => mergePull(url, { ...merge!, way: way! }, removes), 'Merged')}
        />
      ) : asked === 'auto' ? (
        <AutoQuestion pull={pull} login={login} way={wayOf(autoMerge!.ways, autoMerge!.way)} removes={removes} isHere={isHere} onCancel={cancel} onDone={() => setAsked(null)} />
      ) : (
        <>
          {mayChoose && way && <HowItGoesIn url={url} number={number} base={pull.base} ways={ways} way={way} />}
          {after && (mayChoose || autoMerge?.isOn) && <DeleteTick pull={pull} isHere={isHere} />}
          {keys.includes('update') && standing && (
            <p className="dim">
              This adds a commit to <bdi>{visible(pull.branch)}</bdi> on GitHub.{approvers(pull).length > 0 && ' An approval can end by that.'}
            </p>
          )}
          {(ordered.length > 0 || (isInbox && status.is === 'to-merge')) && (
            <Waits box={row} className="row end">
              {isInbox && status.is === 'to-merge' && merge && (
                <button type="button" className="text" aria-disabled={merging.isBusy || undefined} onClick={() => void answer(() => leaveMerge(url, merge.commit), 'Left')}>
                  Not this one
                </button>
              )}
              {ordered.map(button)}
            </Waits>
          )}
        </>
      )}
      {pull.own && pull.own.does !== 'nothing' && place?.settings.isOn && <p className="dim">An agent watches it. The agent of this chat hears what was done there, not what others wrote.</p>}
    </div>
  );
}

function goToResult(chatId: string) {
  const result = openResultOf(engineState().chats.get(chatId));
  if (result) goToAsk(chatId, result.id);
}

function Facts({ pull, chatId, main }: { pull: AnyPull; chatId: string | undefined; main: ButtonKey | null }) {
  const { url, number } = pull.source;
  const go = (link: NonNullable<Fact['link']>) =>
    link === 'look' ? { onClick: () => focusInside(openSource(pull.source).id) } : link === 'answer' ? { onClick: () => chatId && pull.chat?.itemId && goToAsk(pull.chat.chatId, pull.chat.itemId) } : linkProps(link === 'checks' ? `${url}/checks` : url);
  return (
    <ul className="pullfacts" aria-label="What it needs before it can go in">
      {factsOf(pull).map(({ is, words, link }, at) => (
        <li key={at} className={is}>
          <Icon name={FACT_ICONS[is].icon} filled={is === 'done'} />
          <span>
            <span className="sr">{FACT_ICONS[is].says}</span>
            <bdi>{words}</bdi>
          </span>
          {link && link !== main && (
            <button type="button" className="link" aria-label={LINKS[link].name(number)} {...go(link)}>
              {LINKS[link].words}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function HowItGoesIn({ url, number, base, ways, way }: { url: string; number: number; base: string; ways: Way[]; way: Way }) {
  return (
    <div className="setting">
      <span>
        How it goes in
        {ways.length < 2 && <small className="dim">The only way that this repository allows.</small>}
      </span>
      {ways.length < 2 ? (
        <span>{WAY_NAMES[way]}</span>
      ) : (
        <Chip
          label={`How pull request ${number} goes in: ${WAYS[way]}`}
          onOpen={(anchor) =>
            openMenu(anchor, 'How it goes in', ways.map((one) => ({ text: WAY_NAMES[one], small: WAY_MEANS[one](visible(base)), checked: one === way, run: () => chosenWays.set((all) => ({ ...all, [url]: one })) })))
          }
        >
          {WAY_NAMES[way]}
        </Chip>
      )}
    </div>
  );
}

function DeleteTick({ pull: { source, after }, isHere }: { pull: AnyPull; isHere: boolean | undefined }) {
  const { url } = source;
  const { problem } = useCall(readyKey(url));
  const hint = useId();
  const away = useAway();
  return (
    <>
      <label className="tickline">
        <input type="checkbox" checked={after!.removes} disabled={after!.not !== null || away} aria-describedby={hint} onChange={(event) => void setRemoves(url, event.target.checked)} />
        <span>
          <span>Delete the branch after the merge</span>
        </span>
      </label>
      <small id={hint} className="dim under">
        {after!.not ?? problem?.message ?? deletesWhere(after, isHere)}
      </small>
    </>
  );
}

interface QuestionProps {
  pull: AnyPull;
  login: string | null;
  way: Way;
  removes: boolean;
  isHere: boolean | undefined;
  stops: { why: string; about: string | null }[];
  isBusy: boolean;
  onCancel: () => void;
  onYes: () => void;
}

/** Mounted anew for another commit, branch, way or thing in the way, so nobody says yes to it by habit. */
function MergeQuestion({ pull, login, way, removes, isHere, stops, isBusy, onCancel, onYes }: QuestionProps) {
  const { source, merge } = pull;
  const { number, url } = source;
  const { commit, base } = merge!;
  const cancel = useRef<HTMLButtonElement>(null);
  const id = `${url} ${commit} ${base} ${way} ${removes} ${JSON.stringify(stops)} asked`;
  useLayoutEffect(() => cancel.current?.focus(), []); // The button that asked for it is gone.
  return (
    <div onKeyDown={onEscape(onCancel)}>
      <Entering as="section" kind="grow" className="approval merging" id={id} label="Approval">
        <p className="by">
          <FixedIcon name="shield" /> {PRODUCT} asks for your approval
        </p>
        <h3>
          {stops.length ? (
            <>
              {stops.length === 1 ? stops[0]!.why : `${stops.length} things are in the way.`} Merge into <Exact text={base} /> anyway?
            </>
          ) : (
            <>
              Merge pull request {number} into <Exact text={base} />?
            </>
          )}
        </h3>
        <p>
          <Theirs text={source.title} />, commit <code>{commit.slice(0, 7)}</code>
        </p>
        {stops.length ? (
          (stops.length > 1 || stops[0]!.about) && (
            <ul>
              {stops.map((stop) => (
                <li key={stop.why}>
                  <Reason stop={stop} />
                </li>
              ))}
            </ul>
          )
        ) : (
          <ul className="held">
            <Holds>
              <bdi>{approvers(pull).join(', ')}</bdi>, who can write there, approved exactly this commit
            </Holds>
            <Holds>All checks passed on this commit</Holds>
            <Holds>No comment is open</Holds>
          </ul>
        )}
        {merge!.stops.some(({ rule }) => rule === 'agent') && <p>Merging does not send it. Once it is merged, the card of the agent ends, and nothing of it is sent.</p>}
        <p className="why">
          It goes out as {login ?? 'you'}, {WAYS[way]}. {afterSays(pull, removes, isHere)} A merge cannot be taken back from here.
        </p>
        <Waits className="answers" note={ANSWER_LATER}>
          <button {...LOCAL} ref={cancel} type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="yes" aria-disabled={isBusy || undefined} onClick={() => !isBusy && onYes()}>
            {isBusy ? (
              'Merging…'
            ) : (
              <>
                Merge {number} into <Exact text={base} /> {stops.length ? 'anyway' : WAYS[way]}
              </>
            )}
          </button>
        </Waits>
      </Entering>
    </div>
  );
}

export const onEscape = (run: () => void) => (event: KeyboardEvent | MouseEvent) => {
  if (!('key' in event) || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  run();
};

const Holds = ({ children }: { children: ReactNode }) => (
  <li>
    <FixedIcon name="check" />
    <span>{children}</span>
  </li>
);

/** Whether merging is what the user would do next, so that no other button is as strong. */
export const isFreeToMerge = (pull: AnyPull) => pull.isMine && pull.state === 'open' && canMergeNow(pull);

/** In the tab of one of the user's own. */
export function MergePart({ pull, place, isPaused }: { pull: AnyPull; place: PullPlace; isPaused: boolean }) {
  if (!pull.isMine) return null;
  return (
    <section className="card pullcard" aria-label={`Merging pull request ${pull.source.number}`}>
      <PullBody pull={pull} place={place} isPaused={isPaused} />
    </section>
  );
}

/** One of the user's own as the list of all knows it, with who it goes out as. */
function useOwn(url: string) {
  const { value, state } = allPulls.use({}, canRead());
  const pull = value?.pulls.find((one) => one.source.url === url && one.isMine && one.state === 'open');
  const place = value?.places.find(({ repositoryId }) => repositoryId === pull?.repositoryId);
  return { pull, place, isPaused: value?.isPaused ?? false, isKnown: value !== undefined || state?.is === 'refused' };
}

/** In the row of the Inbox of a card of the agent, which is about the answer only. */
export function useMergeTitle(url: string | null, otherwise: string): string {
  const { pull } = useOwn(url ?? '');
  return pull && canMergeNow(pull) ? 'Approved, you can merge it' : otherwise;
}

/** For the Inbox. `otherwise` is for as long as nobody knows what a merge would bring. */
export function MergeOf({ url, otherwise }: { url: string; otherwise: ReactNode }) {
  const { pull, place, isPaused, isKnown } = useOwn(url);
  if (!isKnown) return null; // In a moment.
  return pull && place ? <MergePart pull={pull} place={place} isPaused={isPaused} /> : otherwise;
}

/** Where the merge stands above already, such as in the tab of the pull request and in its chat, which has the card. */
export const MergeAbove = createContext(false);

/** Beside a card of the agent: merging is offered first, and answering is up to the user. `isOffered` so that the card steps back. */
export function useMergeBeside(source: Source): { isOffered: boolean; part: ReactNode } {
  const { pull, place, isPaused } = useOwn(source.url);
  const isAbove = useContext(MergeAbove);
  const isOffered = pull !== undefined && canMergeNow(pull);
  return {
    isOffered,
    part: pull && place && !isAbove && (isOffered || pull.autoMerge?.isOn) && (
      <section className="card pullcard" aria-label={`Merging pull request ${source.number}`}>
        <PullBody pull={pull} place={place} isPaused={isPaused} isBeside />
      </section>
    ),
  };
}
