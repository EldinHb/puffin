import { useEffect, useState } from 'react';
import type { Source } from '../../../protocol/index.ts';
import { Notice } from '../../chat/Notice.tsx';
import { Icon } from '../../components/Icon.tsx';
import { Words } from '../../components/Words.tsx';
import { cx, plural } from '../../lib/text.ts';
import { useIsShown } from '../../shell/Sidebar.tsx';
import type { Seen } from '../link.ts';
import { Slow } from '../Refused.tsx';
import { Fold } from './Fold.tsx';
import { accounts, gist, issues, isOnWatch, nameOf, openSource, pulls, TABS, watches, watchOf } from './github.ts';

/** The issues and pull requests of a repository, when it is on GitHub. Without them, what to do about it. */
export function GitHubLists({ repositoryId }: { repositoryId: string }) {
  const { value } = accounts.use({ repositoryId });
  if (!value?.repository) {
    if (!value?.isOnGitHub || !value.problem) return null;
    return (
      <section aria-label="GitHub">
        <h3>Issues and pull requests</h3>
        <p className="dim pad" role="status">
          <Words text={[value.problem.message, value.problem.fix].filter(Boolean).join(' ')} />
        </p>
      </section>
    );
  }
  return (
    <>
      <Fold id={`${repositoryId}/pulls`} name="Pull requests">
        <Pulls repositoryId={repositoryId} />
      </Fold>
      <Fold id={`${repositoryId}/issues`} name="Issues">
        <Issues repositoryId={repositoryId} />
      </Fold>
    </>
  );
}

/** What a list says when it has nothing to show. */
function Nothing({ seen: { value, state }, count, none }: { seen: Seen<{ problem: Parameters<typeof Notice>[0]['problem'] | null }>; count: number; none: string }) {
  const problem = value?.problem ?? (state?.is === 'refused' ? state.problem : null);
  if (problem) return <Notice problem={problem} />;
  if (!value) return <Slow text="Asking GitHub…" />;
  return !count && <p className="dim pad">{none}</p>;
}

function Pulls({ repositoryId }: { repositoryId: string }) {
  const seen = pulls.use({ repositoryId });
  const watched = watches.use({}).value?.watches;
  const all = (seen.value?.pulls ?? []).filter(({ state, source }) => state === 'open' || isOnWatch(watchOf(watched, source.url)));
  return (
    <>
      <Nothing seen={seen} count={all.length} none="No pull request is open." />
      {all.map((pull) => {
        const watch = watchOf(watched, pull.source.url);
        return <Row key={pull.source.url} source={pull.source} says={gist(pull, watch)} isUrgent={watch?.state === 'needs-you'} />;
      })}
    </>
  );
}

const TYPE_FOR = 300;

function Issues({ repositoryId }: { repositoryId: string }) {
  const [typed, setTyped] = useState('');
  const [text, setText] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setText(typed.trim()), TYPE_FOR);
    return () => clearTimeout(timer);
  }, [typed]);
  const seen = issues.use({ repositoryId, text });
  const all = seen.value?.issues ?? [];
  return (
    <>
      {!seen.value?.problem && <input className="input finder" type="search" aria-label="Find an issue" placeholder="Find an issue" spellCheck={false} value={typed} onChange={(event) => setTyped(event.target.value)} />}
      <Nothing seen={seen} count={all.length} none={text ? 'No open issue has these words.' : 'No issue is open.'} />
      {all.map(({ source, labels, comments }) => (
        <Row key={source.url} source={source} says={labels[0] ?? (comments ? plural(comments, 'comment') : '')} />
      ))}
    </>
  );
}

function Row({ source, says, isUrgent = false }: { source: Source; says: string; isUrgent?: boolean }) {
  const isShown = useIsShown(TABS[source.kind], source.url);
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} data-tip={`${nameOf(source)}: ${source.title}`} onClick={() => openSource(source)}>
      <Icon name={source.kind === 'issue' ? 'adjust' : 'merge'} />
      <span className="t">{source.title}</span>
      {says && <small className={cx('says', isUrgent && 'problem')}>{says}</small>}
    </button>
  );
}
