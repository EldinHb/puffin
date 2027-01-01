import { useEffect, useRef, type RefObject } from 'react';
import { resultStatus, toProblem, visible, type ChangedFile, type ResultItem } from '../../protocol/index.ts';
import { Notice } from '../chat/Notice.tsx';
import { FileFacts } from '../chat/Result.tsx';
import { renewed, resultOf } from '../chat/results.ts';
import { loadChat, request, useEngine } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { Icon } from '../components/Icon.tsx';
import { placeOf } from '../lib/places.ts';
import { useStore } from '../lib/store.ts';
import { plural } from '../lib/text.ts';
import { useProblem } from '../lib/problems.ts';
import type { Tab } from '../panes/workspace.ts';
import { DiffFile } from './DiffFile.tsx';
import { fileKey, partsOf, talkAbout, wanted } from './open.ts';

/** The changes of a result, by file. Each file is fetched and drawn when it comes near. */
export function ChangesTab({ tab }: { tab: Tab }) {
  const [chatId, itemId] = partsOf(tab.about);
  const result = useEngine((state) => resultOf(state.chats.get(chatId), itemId));
  const mustLoad = useEngine((state) => state.connection === 'online' && state.chats.get(chatId)?.loaded === false);
  const [problem, setProblem] = useProblem();
  const scroller = useRef<HTMLDivElement>(null);
  const goal = useStore(wanted, (one) => (one?.tabId === tab.id ? one : null));

  useEffect(() => {
    if (!mustLoad) return;
    loadChat(chatId).then(
      () => setProblem(null),
      (error: unknown) => setProblem(toProblem(error)),
    );
  }, [chatId, mustLoad, setProblem]);

  useEffect(() => {
    if (!goal || !result) return;
    wanted.set(null);
    const file = goal.file && scroller.current!.querySelector(`[data-file="${CSS.escape(goal.file)}"]`);
    if (file) file.scrollIntoView({ block: 'start' });
    (file ? file.querySelector('button') : scroller.current)?.focus({ preventScroll: true });
  }, [goal, result]);

  return (
    <div className="scroll changes" ref={scroller} tabIndex={0} data-first role="region" aria-label="Changes">
      {problem && <Notice problem={problem} />}
      {result && <Changes result={result} scroller={scroller} />}
    </div>
  );
}

function Changes({ result, scroller }: { result: ResultItem; scroller: RefObject<HTMLDivElement | null> }) {
  const count = useEngine((state) => state.chats.get(result.chatId)?.chat.repositories.length ?? 1);
  const all = useEngine((state) => state.repositories);
  const files = result.repositories.flatMap((one) => one.files);
  const sum = (key: 'added' | 'removed') => files.reduce((sum, file) => sum + file[key], 0);
  const branches = [...new Set(result.repositories.flatMap(({ accepted }) => accepted?.branch ?? []))];
  const state = result.state === 'accepted' ? `accepted into ${branches.map(visible).join(' and ')}` : resultStatus(result).icon === 'result' ? 'not accepted yet' : resultStatus(result).text;
  return (
    <>
      <p className="lede">
        {plural(files.length, 'file')} changed <Delta added={sum('added')} removed={sum('removed')} /> <span className="dim">{state}</span>
      </p>
      {result.repositories.map(({ repositoryId, files }) => {
        const repository = all.find(({ id }) => id === repositoryId);
        const name = count > 1 ? repository?.name : undefined;
        const place = repository && placeOf(repository, all);
        return (
          <div key={repositoryId}>
            {name && (
              <h3>
                <Icon name="folder" />
                {name}
                {place && <small className="dim">{place}</small>}
              </h3>
            )}
            {files.map((file) => (
              <FileChanges key={file.path} result={result} repositoryId={repositoryId} repositoryName={name} file={file} scroller={scroller} />
            ))}
          </div>
        );
      })}
    </>
  );
}

interface FileChangesProps {
  result: ResultItem;
  repositoryId: string;
  /** Only when there are several. */
  repositoryName: string | undefined;
  file: ChangedFile;
  scroller: RefObject<HTMLDivElement | null>;
}

function FileChanges({ result: { chatId, turnId, id: itemId }, repositoryId, repositoryName, file, scroller }: FileChangesProps) {
  const { path, added, removed, change, canRun } = file;
  // A result keeps its id when it is brought up to date.
  const version = `${itemId} ${useStore(renewed, (all) => all[itemId]) ?? 0}`;
  const talk = (line: number, text: string, isRemoved: boolean) => {
    const quote = text.trim().length > 80 ? `${text.trim().slice(0, 79)}…` : text.trim();
    talkAbout(chatId, `In ${path}${repositoryName ? ` of ${repositoryName}` : ''}, ${isRemoved ? 'the old ' : ''}line ${line}${quote && ` “${quote}”`}`);
  };
  return (
    <DiffFile
      id={fileKey(repositoryId, path)}
      path={path}
      facts={
        <>
          {change !== 'changed' && <small className="dim">{change === 'added' ? 'New' : 'Deleted'}</small>}
          <FileFacts file={file} />
          <Delta added={added} removed={removed} />
        </>
      }
      size={added + removed}
      version={version}
      load={() => request('loadDiff', { chatId, turnId, itemId, repositoryId, path })}
      canRun={canRun}
      onLine={{ name: 'Say something about', tip: 'Say something about this line', bar: 'Say something', run: talk }}
      scroller={scroller}
    />
  );
}
