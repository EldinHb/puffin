import { useEffect, useRef, useState, type RefObject } from 'react';
import { toProblem, visible, type ChangedFile, type Result } from '../../protocol/index.ts';
import { FileFacts } from '../chat/Result.tsx';
import { useBranches } from '../chat/branches.ts';
import { Notice } from '../chat/Notice.tsx';
import { nameOf } from '../chat/repositories.ts';
import { request, useEngine } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { useProblem } from '../lib/problems.ts';
import { plural } from '../lib/text.ts';
import type { Tab } from '../panes/workspace.ts';
import { DiffFile } from './DiffFile.tsx';
import { branchOf, fileKey } from './open.ts';

/** All that a branch of a chat changes, also when it is merged. It only reads, so it works without a connection too. */
export function BranchChangesTab({ tab }: { tab: Tab }) {
  const { chatId, repositoryId, branch } = branchOf(tab.about);
  const [changes, setChanges] = useState<Result<'loadBranchChanges'> | null>(null);
  const [problem, setProblem] = useProblem();
  const [version, setVersion] = useState(0);
  const isOnline = useEngine((state) => state.connection === 'online');
  const hasMore = useEngine((state) => (state.chats.get(chatId)?.chat.repositories.length ?? 1) > 1);
  const places = useBranches(chatId, true); // It is asked again when a branch is different.
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOnline) return;
    let isOver = false;
    request('loadBranchChanges', { chatId, repositoryId, branch }).then(
      (now) => {
        if (isOver) return;
        setChanges(now);
        setProblem(null);
      },
      (error: unknown) => {
        if (isOver) return;
        const problem = toProblem(error);
        if (problem.code === 'not-found') setChanges(null);
        setProblem(problem);
      },
    );
    return () => {
      isOver = true;
    };
  }, [chatId, repositoryId, branch, isOnline, places, version, setProblem]);

  return (
    <div className="scroll changes" ref={scroller} tabIndex={0} data-first role="region" aria-label={`What changed in ${visible(branch)}`}>
      {problem && <Notice problem={problem} />}
      {changes && (
        <>
          <p className="lede">
            {changes.files.length ? `${plural(changes.files.length, 'file')} changed` : 'Nothing is changed'} <Delta added={sum(changes.files, 'added')} removed={sum(changes.files, 'removed')} />{' '}
            <span className="dim">
              in {visible(branch)}
              {hasMore && ` of ${nameOf(repositoryId)}`}, compared with {visible(changes.base)}
            </span>
          </p>
          {changes.files.map((file) => (
            <File key={file.path} file={file} commit={changes.commit} at={{ chatId, repositoryId, branch }} scroller={scroller} onOutdated={() => setVersion((now) => now + 1)} />
          ))}
        </>
      )}
    </div>
  );
}

const sum = (files: ChangedFile[], key: 'added' | 'removed') => files.reduce((all, file) => all + file[key], 0);

interface FileProps {
  file: ChangedFile;
  commit: string;
  at: { chatId: string; repositoryId: string; branch: string };
  scroller: RefObject<HTMLDivElement | null>;
  onOutdated: () => void;
}

function File({ file, commit, at, scroller, onOutdated }: FileProps) {
  const { path, change, added, removed, canRun } = file;
  const load = async () => {
    try {
      return await request('loadBranchDiff', { ...at, commit, path });
    } catch (error) {
      if (toProblem(error).code === 'outdated') onOutdated();
      throw error;
    }
  };
  return (
    <DiffFile
      id={fileKey(at.repositoryId, path)}
      path={path}
      facts={
        <>
          {change !== 'changed' && <small className="dim">{change === 'added' ? 'New' : 'Deleted'}</small>}
          <FileFacts file={file} />
          <Delta added={added} removed={removed} />
        </>
      }
      size={added + removed}
      version={commit}
      load={load}
      canRun={canRun}
      scroller={scroller}
    />
  );
}
