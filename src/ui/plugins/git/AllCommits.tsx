import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { GitState } from '../../../plugins/git/contract.ts';
import { toProblem } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';
import { onBack } from '../../client.ts';
import { useProblem } from '../../lib/problems.ts';
import { when } from '../../lib/text.ts';
import { Slow } from '../Refused.tsx';
import { link } from './repository.ts';

type Commit = GitState['unpushed'][number];

interface Shown {
  commits: Commit[];
  /** Where the older ones begin. Null at the first commit of all. */
  next: string | null;
}

/** What was shown last, so that the list is there at once, at the same place, when the user comes back to it. */
const seen = new Map<string, Shown>();

const page = (repositoryId: string, after: string | null) => link.call('log', { repositoryId, after });

/** From the newest, at least this many. A merge can put commits anywhere, so what was there is not kept. */
async function newest(repositoryId: string, count: number): Promise<Shown> {
  let shown: Shown = await page(repositoryId, null);
  while (shown.next !== null && shown.commits.length < count) shown = await older(repositoryId, shown);
  return shown;
}

async function older(repositoryId: string, { commits, next }: Shown): Promise<Shown> {
  const more = await page(repositoryId, next);
  return { commits: [...commits, ...more.commits], next: more.next };
}

/** The branch was written again, so the older ones follow on something that is gone. */
const isGone = (error: unknown) => ['not-found', 'invalid'].includes(toProblem(error).code);

async function read(repositoryId: string, now: Shown | undefined, isOlder: boolean): Promise<Shown> {
  try {
    if (isOlder && now) return await older(repositoryId, now);
  } catch (error) {
    if (!isGone(error)) throw error;
  }
  return newest(repositoryId, now?.commits.length ?? 0);
}

/** All commits of a branch, the newest first. Older ones come by themselves only when nothing stands below the list, or that could never be reached. */
export function AllCommits({ repositoryId, branch, head, isLast }: { repositoryId: string; branch: string | null; head: string | null; isLast: boolean }) {
  const key = `${repositoryId}/${branch ?? ''}`;
  const [shown, setShown] = useState(() => seen.get(key));
  const [problem, setProblem] = useProblem();
  const turn = useRef<object>(null);
  const more = useRef<HTMLButtonElement>(null);

  const load = useCallback(
    (isOlder: boolean) => {
      const mine = (turn.current = {});
      read(repositoryId, seen.get(key), isOlder).then(
        (next) => {
          if (mine !== turn.current) return;
          seen.set(key, next);
          setShown(next);
          setProblem(null);
        },
        (error: unknown) => mine === turn.current && setProblem(toProblem(error)),
      );
    },
    [key, repositoryId, setProblem],
  );

  useEffect(() => {
    load(false);
    const stop = onBack(() => load(false));
    return () => {
      stop();
      turn.current = null;
    };
  }, [load, head]);

  const canGoOn = shown !== undefined && shown.next !== null;
  useEffect(() => {
    const button = more.current;
    if (!button || !isLast || problem) return;
    const watcher = new IntersectionObserver(([entry]) => entry!.isIntersecting && load(true), { root: button.closest('.scroll'), rootMargin: '400px' });
    watcher.observe(button);
    return () => watcher.disconnect();
  }, [shown, isLast, problem, load]);

  return (
    <>
      {!shown && !problem && <Slow text="Reading the commits…" />}
      {shown?.commits.length === 0 && <p className="dim pad">There is no commit yet.</p>}
      {shown && shown.commits.length > 0 && (
        <ul className="log all">
          {shown.commits.map((one) => (
            <Row key={one.id} commit={one} />
          ))}
        </ul>
      )}
      {problem && <Notice problem={problem} />}
      {(canGoOn || problem) && (
        <button ref={more} type="button" className="text" onClick={() => load(canGoOn)}>
          {problem ? 'Try again' : 'Show older commits'}
        </button>
      )}
    </>
  );
}

const Row = memo(({ commit: { id, title, author, at } }: { commit: Commit }) => (
  <li>
    <span className="dot" />
    <span>
      <b>{title}</b>
      <small>
        {id.slice(0, 7)} · {author} · {when(at)}
      </small>
    </span>
  </li>
));
Row.displayName = 'Row';
