import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { resultStatus, toProblem, type ChangedFile, type FileDiff, type ResultItem } from '../../protocol/index.ts';
import { exactPieces } from '../chat/exact.ts';
import { highlightLines, type CodePiece } from '../chat/markdown/highlight.ts';
import { Notice } from '../chat/Notice.tsx';
import { FileFacts, Path } from '../chat/Result.tsx';
import { renewed, resultOf } from '../chat/results.ts';
import { loadChat, request, useEngine } from '../client.ts';
import { Delta } from '../components/Delta.tsx';
import { Icon } from '../components/Icon.tsx';
import { placeOf } from '../lib/places.ts';
import { useStore } from '../lib/store.ts';
import { canRunText, plural } from '../lib/text.ts';
import { useProblem } from '../lib/problems.ts';
import type { Tab } from '../panes/workspace.ts';
import { blocksOf, compare, linesOf, type Row } from './lines.ts';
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
  const state = result.state === 'accepted' ? `accepted into ${branches.join(' and ')}` : resultStatus(result).icon === 'result' ? 'not accepted yet' : resultStatus(result).text;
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

/** True from the moment an element comes near what is in view. */
function useIsNear(element: RefObject<Element | null>, scroller: RefObject<Element | null>, atOnce = false) {
  const [isNear, setNear] = useState(atOnce);
  useEffect(() => {
    if (isNear) return;
    const watcher = new IntersectionObserver((entries) => entries.some(({ isIntersecting }) => isIntersecting) && setNear(true), {
      root: scroller.current,
      rootMargin: '1200px 0px',
    });
    watcher.observe(element.current!);
    return () => watcher.disconnect();
  }, [element, scroller, isNear]);
  return isNear;
}

interface FileChangesProps {
  result: ResultItem;
  repositoryId: string;
  /** Only when there are several. */
  repositoryName: string | undefined;
  file: ChangedFile;
  scroller: RefObject<HTMLDivElement | null>;
}

const OMITTED = { binary: 'This is not text, so there are no lines to show.', 'too-large': 'This file is too large to show here.' };
const LINE = 1.6; // em, as in changes.css

function FileChanges({ result: { chatId, turnId, id: itemId }, repositoryId, repositoryName, file, scroller }: FileChangesProps) {
  const { path, added, removed, change } = file;
  const section = useRef<HTMLElement>(null);
  const [isOpen, setOpen] = useState(true);
  const isNear = useIsNear(section, scroller);
  const isOnline = useEngine((state) => state.connection === 'online');
  const [diff, setDiff] = useState<{ of: string; value: FileDiff } | null>(null);
  const [problem, setProblem] = useProblem();
  const [tries, setTries] = useState(0);
  // A result keeps its id when it is brought up to date.
  const version = `${itemId} ${useStore(renewed, (all) => all[itemId]) ?? 0}`;
  const isMissing = diff?.of !== version;

  // What is here stays until the newer one is, so that nothing jumps.
  useEffect(() => {
    if (!isNear || !isOnline || !isMissing) return;
    let isCurrent = true;
    request('loadDiff', { chatId, turnId, itemId, repositoryId, path }).then(
      (value) => {
        if (!isCurrent) return;
        setDiff({ of: version, value });
        setProblem(null);
      },
      (error: unknown) => isCurrent && setProblem(toProblem(error)),
    );
    return () => {
      isCurrent = false;
    };
  }, [isNear, isOnline, isMissing, version, chatId, turnId, itemId, repositoryId, path, tries, setProblem]);

  const fold = () => {
    setOpen(!isOpen);
    // The bar may stand still at the top, far below where the file begins.
    if (isOpen && section.current!.offsetTop < scroller.current!.scrollTop) section.current!.scrollIntoView({ block: 'start' });
  };
  const talk = (line: number, text: string, isRemoved: boolean) => {
    const quote = text.trim().length > 80 ? `${text.trim().slice(0, 79)}…` : text.trim();
    talkAbout(chatId, `In ${path}${repositoryName ? ` of ${repositoryName}` : ''}, ${isRemoved ? 'the old ' : ''}line ${line}${quote && ` “${quote}”`}`);
  };

  return (
    <section ref={section} className="dfile" data-file={fileKey(repositoryId, path)} aria-label={path}>
      <h4>
        <button type="button" aria-expanded={isOpen} onClick={fold}>
          <Icon name="chevron_right" />
          <span className="path file" data-tip={path}>
            <Path path={path} />
          </span>
          {change !== 'changed' && <small className="dim">{change === 'added' ? 'New' : 'Deleted'}</small>}
          <FileFacts file={file} />
          <Delta added={added} removed={removed} />
        </button>
      </h4>
      {isOpen && problem && (
        <div className="failed">
          <Notice problem={problem} />
          <button type="button" className="tonal" onClick={() => setTries(tries + 1)}>
            Try again
          </button>
        </div>
      )}
      {isOpen &&
        (diff ? (
          diff.value.omitted ? (
            <p className="dim">{OMITTED[diff.value.omitted]}</p>
          ) : (
            <Lines diff={diff.value} path={path} canRun={file.canRun} onTalk={talk} scroller={scroller} />
          )
        ) : (
          !problem && <div className="lines" style={{ height: `${(added + removed) * LINE}em` }} />
        ))}
    </section>
  );
}

interface LinesProps {
  diff: FileDiff;
  path: string;
  canRun: boolean | undefined;
  onTalk: (line: number, text: string, isRemoved: boolean) => void;
  scroller: RefObject<HTMLDivElement | null>;
}

const NONE: ReadonlySet<number> = new Set();

function Lines({ diff, path, canRun, onTalk, scroller }: LinesProps) {
  const [opened, setOpened] = useState(NONE);
  const text = useMemo(() => ({ before: linesOf(diff.before), after: linesOf(diff.after) }), [diff]);
  const rows = useMemo(() => compare(text.before, text.after), [text]);
  const pieces = useMemo(() => ({ before: highlightLines(diff.before ?? '', path), after: highlightLines(diff.after ?? '', path) }), [diff, path]);
  const blocks = useMemo(() => blocksOf(rows, opened), [rows, opened]);
  const firstChange = useMemo(() => rows.findIndex(({ kind }) => kind !== 'same'), [rows]);

  if (firstChange === -1 && canRun !== undefined) return <p className="dim">{canRunText(canRun)}. What is in it did not change.</p>;
  if (firstChange === -1) return <p className="dim">{rows.length ? 'No words changed, only something you cannot see, such as line ends.' : 'This file is empty.'}</p>;

  const onClick = (event: MouseEvent) => {
    const at = (event.target as Element).closest<HTMLElement>('.no')?.dataset.row;
    const row = at && rows[Number(at)];
    if (row) onTalk((row.after ?? row.before!) + 1, row.after === null ? text.before[row.before!]! : text.after[row.after]!, row.kind === 'removed');
  };
  // One stop for Tab; the arrows go from line to line.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !(event.target as Element).matches('.no')) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('.no, .same-lines')];
    const next = all[all.indexOf(event.target as HTMLElement) + step];
    event.preventDefault();
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="lines" onClick={onClick} onKeyDown={onKeyDown}>
      {blocks.map(({ isFold, from, to }, index) =>
        isFold ? (
          <button key={from} type="button" className="same-lines" data-tip="Show them" onClick={() => setOpened(new Set([...opened, from]))}>
            {to - from} lines the same
          </button>
        ) : (
          <RowBlock key={from} rows={rows} from={from} to={to} pieces={pieces} firstChange={firstChange} atOnce={index < 2} scroller={scroller} />
        ),
      )}
    </div>
  );
}

interface RowBlockProps {
  rows: Row[];
  from: number;
  to: number;
  pieces: { before: CodePiece[][]; after: CodePiece[][] };
  firstChange: number;
  atOnce: boolean;
  scroller: RefObject<HTMLDivElement | null>;
}

const SIGNS = { same: '', added: '+', removed: '−' };

const RowBlock = memo(function RowBlock({ rows, from, to, pieces, firstChange, atOnce, scroller }: RowBlockProps) {
  const block = useRef<HTMLDivElement>(null);
  const isNear = useIsNear(block, scroller, atOnce);
  if (!isNear) return <div ref={block} style={{ height: `${(to - from) * LINE}em` }} />;
  return (
    <div ref={block}>
      {rows.slice(from, to).map(({ kind, before, after }, index) => {
        const line = (after ?? before!) + 1;
        const at = from + index;
        return (
          <div key={at} className={`ln ${kind}`}>
            <button type="button" className="no" data-row={at} tabIndex={at === firstChange ? 0 : -1} aria-label={`Say something about ${kind === 'removed' ? 'old ' : ''}line ${line}`} data-tip="Say something about this line">
              {line}
            </button>
            <span className="sg">{SIGNS[kind]}</span>
            <code>
              {(after === null ? pieces.before[before!] : pieces.after[after])?.map((piece, index) => <Piece key={index} piece={piece} />)}
            </code>
          </div>
        );
      })}
    </div>
  );
});

/** Characters that hide, or that turn the order around, are written out. Code is judged by what is seen. */
const Piece = ({ piece: { text, kind } }: { piece: CodePiece }) => (
  <span className={kind ? `c-${kind}` : undefined}>
    {exactPieces(text).map((part, index) => (part.isHidden ? <mark key={index}>{part.text}</mark> : part.text))}
  </span>
);
