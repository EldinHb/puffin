import { useEffect, useRef, type RefObject } from 'react';
import type { TabProps } from '../../../plugin-api/index.ts';
import type { GitFile } from '../../../plugins/git/contract.ts';
import { visible } from '../../../protocol/index.ts';
import { DiffFile, type LineAct } from '../../changes/DiffFile.tsx';
import { fileKey, wanted } from '../../changes/open.ts';
import { Notice } from '../../chat/Notice.tsx';
import { focusInside } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { plural } from '../../lib/text.ts';
import { findTab } from '../../panes/workspace.ts';
import { openFile } from '../files/files.ts';
import { pluginsOn } from '../registry.ts';
import { CHANGES, FROM } from './names.ts';
import { branchName, DIFF, link, states } from './repository.ts';

/** What the user changed in one repository, by file. It follows the disk. */
export function DiffTab({ about: repositoryId }: TabProps) {
  const { value, state } = states.use({ repositoryId });
  const scroller = useRef<HTMLDivElement>(null);
  const goal = useStore(wanted, (one) => (one && one.tabId === findTab(DIFF, repositoryId)?.id ? one : null));

  useEffect(() => {
    if (!goal || !value) return;
    wanted.set(null);
    const file = goal.file && scroller.current!.querySelector(`[data-file="${CSS.escape(goal.file)}"]`);
    if (file) file.scrollIntoView({ block: 'start' });
    (file ? file.querySelector('button') : scroller.current)?.focus({ preventScroll: true });
  }, [goal, value]);

  return (
    <div className="scroll changes" ref={scroller} tabIndex={0} data-first role="region" aria-label="Your changes">
      {state?.is === 'refused' ? (
        <Notice problem={state.problem} />
      ) : (
        value && (
          <>
            <p className="lede">
              {value.files.length ? `${plural(value.files.length, 'file')} changed` : 'Nothing is changed'} <span className="dim">{value.branch ? `on ${visible(value.branch)}` : branchName(value)}</span>
            </p>
            {value.files.map((file) => (
              <FileParts key={file.path} repositoryId={repositoryId} head={value.head} file={file} scroller={scroller} />
            ))}
          </>
        )
      )}
    </div>
  );
}

const ROOM = 8; // Lines, until it is known.

/** One that was staged in part has two: what goes in the next commit, and the rest. */
function FileParts({ repositoryId, head, file, scroller }: { repositoryId: string; head: string | null; file: GitFile; scroller: RefObject<HTMLDivElement | null> }) {
  const { path, from, change, staged, version } = file;
  const parts = staged === 'part' ? (['commit', 'rest'] as const) : [staged === 'yes' ? ('commit' as const) : ('rest' as const)];
  const open: LineAct = { name: 'Open the file at', tip: 'Open the file here', bar: 'Open the file', run: (line) => focusInside(openFile({ kind: 'own', repositoryId }, path, { line, matches: [] }).id) };
  return parts.map((part) => (
    <DiffFile
      // Ticking it shows the same lines, so it is the same part.
      key={part === parts[0] ? 'first' : 'rest'}
      id={part === parts[0] ? fileKey(repositoryId, path) : `${fileKey(repositoryId, path)} rest`}
      path={path}
      facts={
        <>
          {parts.length > 1 && <small className="dim">{part === 'commit' ? 'In the next commit' : 'Not in it yet'}</small>}
          {change !== 'changed' && <small className="dim">{from ? `${FROM} ${visible(from)}` : CHANGES[change]}</small>}
        </>
      }
      size={ROOM}
      version={`${head} ${part} ${version}`}
      load={() => link.call('diff', { repositoryId, path, part })}
      onLine={change !== 'deleted' && pluginsOn().some(({ id }) => id === 'files') ? open : undefined}
      scroller={scroller}
    />
  ));
}
