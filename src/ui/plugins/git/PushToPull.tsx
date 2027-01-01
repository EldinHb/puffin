import { useId, useRef, useState, type ReactNode } from 'react';
import { visible, type BranchesOf, type Problem, type ResultItem } from '../../../protocol/index.ts';
import { looking, lookAtBranches, useBranches } from '../../chat/branches.ts';
import { Notice } from '../../chat/Notice.tsx';
import { nameOf } from '../../chat/repositories.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusInside } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { plural } from '../../lib/text.ts';
import { Confirm } from '../../shell/Confirm.tsx';
import { say } from '../../shell/state.ts';
import { canRead, openPull } from './github.ts';
import { KeyNotice } from './KeyNotice.tsx';
import { act, useCall } from './proposals.ts';
import { link } from './repository.ts';

type Branch = BranchesOf['branches'][number];
export type ToPush = Required<Pick<Branch, 'pull' | 'toPush'>>;

/** Sends what the user saw, and nothing else. False when it did not work. */
export function usePush(at: { chatId: string; repositoryId: string; branch: string }, commit: string | undefined, name: string) {
  const { chatId, repositoryId, branch } = at;
  const key = `push:${chatId}:${repositoryId}:${branch}:${commit}`;
  const { isBusy, problem } = useCall(key);
  const push = async ({ pull, toPush }: ToPush, isMeant = false) => {
    const works = await act(key, () => link.call('pushToPull', { chatId, repositoryId, ...(toPush.result ?? { branch }), url: pull.url, commit: toPush.commit, count: toPush.count, isMeant }));
    if (works) say(`Pushed to ${name}`);
    void lookAtBranches(chatId);
    return works;
  };
  return { isBusy, problem, push };
}

/** Somebody else pushed since. */
export const isApart = (state: Branch['state'] | undefined) => state === 'diverged' || state === 'behind';

/** With nothing of its own on it, the branch only has to get what is new, for which there is a button. */
export const refusalOf = (problem: Problem, state: Branch['state'] | undefined): Problem => (problem.code === 'diverged' && state === 'behind' ? { ...problem, fix: null } : problem);

/** The first lines of what goes along. */
export const Subjects = ({ toPush: { count, subjects } }: Pick<ToPush, 'toPush'>) => (
  <>
    {subjects.map((subject, at) => (
      <li key={at}>
        <span className="dot" />
        <span>{subject}</span>
      </li>
    ))}
    {count > subjects.length && <li className="dim">And {count - subjects.length} more</li>}
  </>
);

/** Of a push without a result of this chat. */
export const NotAllMine = ({ toPush: { count, result } }: Pick<ToPush, 'toPush'>) =>
  !result && <p>{count === 1 ? 'This commit was not made in this chat.' : 'Not all of these commits were made in this chat.'}</p>;

interface Place {
  repositoryId: string;
  branch: string;
}
type Taken = Place & { of: string | null; now: Branch & Pick<ToPush, 'pull'> };

const isTaken = (problem: Problem | null) => problem?.code === 'already-answered';

/**
 * The branches that have an open pull request already, which somebody made on GitHub or with `gh`. After a refusal because of that GitHub is asked
 * again, and until it answered `isUnsure`.
 */
export function useTaken(chatId: string, places: Place[], problem: Problem | null, isWanted = true): { taken: Taken[]; isUnsure: boolean } {
  const isRefused = isTaken(problem);
  const all = useBranches(chatId, isWanted, isRefused);
  const isLooking = useStore(looking, (chats) => chats.includes(chatId));
  if (!isWanted) return { taken: [], isUnsure: false };
  const taken = places.flatMap((place) => {
    const now = all?.find(({ repositoryId }) => repositoryId === place.repositoryId)?.branches.find(({ name }) => name === place.branch);
    return now?.pull?.state === 'open' ? [{ ...place, of: places.length > 1 ? nameOf(place.repositoryId) : null, now: { ...now, pull: now.pull } }] : [];
  });
  return { taken, isUnsure: isRefused && !taken.length && (isLooking || all === undefined) };
}

/** Only for a branch without `toPush`. As long as this computer does not know the branch on the remote, nobody knows what is in the pull request. */
export function whyNothing({ name, state, isOnRemote }: Pick<Branch, 'name' | 'state' | 'isOnRemote'>, isPushed = false): string {
  if (isApart(state)) return `Somebody pushed there since. Bring the two together with \`git pull\` on ${visible(name)}, then push.`;
  if (!isOnRemote && !isPushed) return `Puffin cannot see here what is in it. To be sure, run \`git push\` on ${visible(name)}.`;
  return `It has this work ${isPushed ? 'now' : 'already'}.`;
}

/** In place of opening one: what the user can do with the pull request that is there. `isWritten`: they have a title and a text for it here. */
export function PushInstead({ chatId, taken, problem, isWritten = false }: { chatId: string; taken: Taken[]; problem: Problem | null; isWritten?: boolean }) {
  const [pushed, setPushed] = useState<string[]>([]);
  const isLooking = useStore(looking, (chats) => chats.includes(chatId));
  const wrong = isTaken(problem) ? problem! : { code: 'already-answered' as const, message: taken.map(({ now, branch }) => `Pull request ${now.pull.number} of ${visible(branch)} is open already.`).join(' '), fix: null };
  const waiting = taken.filter(({ now, repositoryId }) => now.toPush && !pushed.includes(repositoryId));
  // With several, the one that needs something speaks for all.
  const said = taken.map(({ now, repositoryId }) => whyNothing(now, pushed.includes(repositoryId)));
  const least = said.find((one) => !one.startsWith('It has')) ?? `${said[0]}${isWritten ? ' Change its title and text on GitHub.' : ''}`;
  const fix = waiting.length ? `Push this work to ${taken.length > 1 ? 'those' : 'that one'}.` : isLooking && wrong.fix ? wrong.fix : least;
  return (
    <>
      <Notice problem={{ ...wrong, fix }} />
      {taken.map(({ repositoryId, branch, of, now }) => (
        <PushOne key={`${repositoryId}/${branch}`} chatId={chatId} repositoryId={repositoryId} of={of} branch={now} onPushed={() => setPushed((all) => [...all, repositoryId])}>
          <button type="button" className="text" onClick={() => focusInside(openPull(now.pull).id)}>
            Pull request {now.pull.number}
          </button>
        </PushOne>
      ))}
    </>
  );
}

/** The pull request on GitHub does not have what was accepted into its branch. Only for the newest result, because that commit has the earlier ones too. */
export function PushToPull({ item }: { item: ResultItem }) {
  const places = useBranches(item.chatId, true, true);
  if (!canRead()) return null;
  return item.repositories.map(({ repositoryId, accepted }) => {
    const branch = places?.find((one) => one.repositoryId === repositoryId)?.branches.find(({ name }) => name === accepted?.branch);
    if (!accepted || branch?.pull?.state !== 'open') return null;
    return <PushOne key={repositoryId} chatId={item.chatId} repositoryId={repositoryId} of={item.repositories.length > 1 ? nameOf(repositoryId) : null} commit={accepted.commit} branch={{ ...branch, pull: branch.pull }} />;
  });
}

interface OneProps {
  chatId: string;
  repositoryId: string;
  of: string | null;
  /** What the Accept of a result made, for when only that may go from here. */
  commit?: string;
  branch: Branch & Pick<ToPush, 'pull'>;
  onPushed?: () => void;
  /** Stands beside the button, and stays without it. */
  children?: ReactNode;
}

export function PushOne({ chatId, repositoryId, of, commit, branch: { name: branch, state, pull, toPush }, onPushed, children }: OneProps) {
  const name = `pull request ${pull.number}${of ? ` of ${of}` : ''}`;
  /** Once somebody else pushed too there is nothing to push, and why it was refused stays. */
  const [tried, setTried] = useState<string>();
  const { isBusy, problem, push: send } = usePush({ chatId, repositoryId, branch }, commit ?? toPush?.commit ?? tried, name);
  /** What the user is asked about, as it was when they clicked. */
  const [asked, setAsked] = useState<ToPush | null>(null);
  const [isPushed, setPushed] = useState(false);
  const isRefused = problem?.code === 'diverged';
  const rest = children ? <div className="row">{children}</div> : null;
  if (isRefused && isApart(state)) return rest ?? <Notice problem={refusalOf(problem, state)} />;
  if (!toPush || (commit && (toPush.commit !== commit || !toPush.result))) return rest;
  if (isPushed) return rest ?? <p className="dim">Pushed to {name}.</p>;
  const push = async (branch: ToPush, isMeant?: boolean) => {
    setAsked(null);
    setTried(branch.toPush.commit);
    if (!(await send(branch, isMeant))) return;
    setPushed(true);
    onPushed?.();
  };
  return (
    <>
      {commit && <p>Nothing is on GitHub yet: {name} does not have this.</p>}
      {!isRefused && (
        <div className="row">
          <button type="button" className="tonal" aria-disabled={isBusy || undefined} onClick={() => !isBusy && setAsked({ pull, toPush })}>
            <Icon name="arrow_upward" />
            {isBusy ? 'Pushing…' : `Push it to ${name}`}
          </button>
          {children}
        </div>
      )}
      {problem && <KeyNotice problem={problem} onMeant={() => void push({ pull, toPush }, true)} />}
      {asked && <AskPush name={name} branch={asked} onClose={() => setAsked(null)} onPush={() => void push(asked)} />}
    </>
  );
}

/** Says exactly what goes along. The user can have made some of the commits. */
function AskPush({ name, branch: { toPush }, onClose, onPush }: { name: string; branch: ToPush; onClose: () => void; onPush: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <Confirm
      title={`Push ${plural(toPush.count, 'commit')} to ${name}?`}
      safe={cancel}
      onClose={onClose}
      buttons={
        <>
          <button ref={cancel} type="button" className="text" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="filled" onClick={onPush}>
            Push
          </button>
        </>
      }
    >
      <p id={id}>Everybody who can see the pull request sees these.</p>
      <NotAllMine toPush={toPush} />
      <ul className="log pushed" tabIndex={0} aria-labelledby={id}>
        <Subjects toPush={toPush} />
      </ul>
    </Confirm>
  );
}
