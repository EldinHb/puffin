import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { toProblem, visible, type FileDiff } from '../../protocol/index.ts';
import { exactPieces } from '../chat/exact.ts';
import { highlightLines, type CodePiece } from '../chat/markdown/highlight.ts';
import { Notice } from '../chat/Notice.tsx';
import { Path } from '../chat/Result.tsx';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { useProblem } from '../lib/problems.ts';
import { canRunText } from '../lib/text.ts';
import { drawNow } from '../lib/focus.ts';
import { createStore, useStore } from '../lib/store.ts';
import { screen } from '../theme/screen.ts';
import { blocksOf, compare, linesOf, type Row } from './lines.ts';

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

/** What the number of a line does. */
export interface LineAct {
  /** Such as "Say something about". The number of the line follows. */
  name: string;
  tip: string;
  /** What the bar under a chosen line says, on a touch screen. */
  bar: string;
  run: (line: number, text: string, isRemoved: boolean) => void;
}

interface DiffFileProps {
  /** How a tab finds it again (see `wanted`). */
  id: string;
  path: string;
  /** What stands behind the path. */
  facts?: ReactNode;
  /** The lines that are expected, for the room until they are here. */
  size: number;
  /** Another one when there is something newer. What is here stays until that has come, so that nothing jumps. */
  version: string;
  load: () => Promise<FileDiff>;
  canRun?: boolean | undefined;
  onLine?: LineAct | undefined;
  scroller: RefObject<HTMLDivElement | null>;
}

const OMITTED = { binary: 'This is not text, so there are no lines to show.', 'too-large': 'This file is too large to show here.' };
const LINE = 1.6; // em, as in changes.css

/** What changed in one file. It is fetched and drawn when it comes near. */
export function DiffFile({ id, path, facts, size, version, load, canRun, onLine, scroller }: DiffFileProps) {
  const section = useRef<HTMLElement>(null);
  const [isOpen, setOpen] = useState(true);
  const isNear = useIsNear(section, scroller);
  const isOnline = useEngine((state) => state.connection === 'online');
  const [diff, setDiff] = useState<{ of: string; value: FileDiff } | null>(null);
  const [problem, setProblem] = useProblem();
  const [tries, setTries] = useState(0);
  const isMissing = diff?.of !== version;
  const loadNow = useRef(load);
  useEffect(() => {
    loadNow.current = load;
  });

  useEffect(() => {
    if (!isNear || !isOnline || !isMissing) return;
    let isCurrent = true;
    loadNow.current().then(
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
  }, [isNear, isOnline, isMissing, version, tries, setProblem]);

  const fold = () => {
    setOpen(!isOpen);
    // The bar may stand still at the top, far below where the file begins.
    if (isOpen && section.current!.offsetTop < scroller.current!.scrollTop) section.current!.scrollIntoView({ block: 'start' });
  };

  return (
    <section ref={section} className="dfile" data-file={id} aria-label={visible(path)}>
      <h4>
        <button type="button" aria-expanded={isOpen} onClick={fold}>
          <Icon name="chevron_right" />
          <span className="path file" data-tip={visible(path)}>
            <Path path={path} />
          </span>
          {facts}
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
            <Lines diff={diff.value} path={path} canRun={canRun} onLine={onLine} scroller={scroller} />
          )
        ) : (
          !problem && <div className="lines" style={{ height: `${size * LINE}em` }} />
        ))}
    </section>
  );
}

interface LinesProps {
  diff: FileDiff;
  path: string;
  canRun: boolean | undefined;
  onLine: LineAct | undefined;
  scroller: RefObject<HTMLDivElement | null>;
}

const NONE: ReadonlySet<number> = new Set();

/** On a touch screen, where a number of a line is too small for a finger: the line that was tapped. One at a time, over all files. */
const chosenLine = createStore<{ of: object; row: number } | null>(null);

function Lines({ diff, path, canRun, onLine, scroller }: LinesProps) {
  const [opened, setOpened] = useState(NONE);
  const text = useMemo(() => ({ before: linesOf(diff.before), after: linesOf(diff.after) }), [diff]);
  const rows = useMemo(() => compare(text.before, text.after), [text]);
  const pieces = useMemo(() => ({ before: highlightLines(diff.before ?? '', path), after: highlightLines(diff.after ?? '', path) }), [diff, path]);
  const blocks = useMemo(() => blocksOf(rows, opened), [rows, opened]);
  const firstChange = useMemo(() => rows.findIndex(({ kind }) => kind !== 'same'), [rows]);

  const isTouch = useStore(screen, (now) => now.isTouch);
  const chosen = useStore(chosenLine, (now) => (now?.of === diff ? now.row : -1));

  if (firstChange === -1 && canRun !== undefined) return <p className="dim">{canRunText(canRun)}. What is in it did not change.</p>;
  if (firstChange === -1) return <p className="dim">{rows.length ? 'No words changed, only something you cannot see, such as line ends.' : 'This file is empty.'}</p>;

  const act = (row: Row) => onLine?.run((row.after ?? row.before!) + 1, row.after === null ? text.before[row.before!]! : text.after[row.after]!, row.kind === 'removed');
  const onClick = (event: MouseEvent) => {
    if (isTouch && onLine) {
      // A long press selects text, and that is all it does.
      const at = (event.target as Element).closest<HTMLElement>('.ln')?.dataset.row;
      if (at && getSelection()!.isCollapsed) chosenLine.set({ of: diff, row: Number(at) });
      return;
    }
    const at = (event.target as Element).closest<HTMLElement>('.no')?.dataset.row;
    const row = at && rows[Number(at)];
    if (row) act(row);
  };
  // To the line beside it, which may be out of sight.
  const move = (step: number) => {
    const next = chosen + step;
    if (!rows[next]) return;
    chosenLine.set({ of: diff, row: next });
    drawNow();
    document.querySelector('.ln.chosen')?.scrollIntoView({ block: 'nearest' });
  };
  // One stop for Tab; the arrows go from line to line.
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !(event.target as Element).matches('.no')) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>('button.no, .same-lines')];
    const next = all[all.indexOf(event.target as HTMLElement) + step];
    event.preventDefault();
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: 'nearest' });
  };

  const at = rows[chosen];
  return (
    <>
    <div className="lines" onClick={onClick} onKeyDown={onKeyDown}>
      {blocks.map(({ isFold, from, to }, index) =>
        isFold ? (
          <button key={from} type="button" className="same-lines" data-tip="Show them" onClick={() => setOpened(new Set([...opened, from]))}>
            {to - from} lines the same
          </button>
        ) : (
          <RowBlock key={from} rows={rows} from={from} to={to} chosen={chosen >= from && chosen < to ? chosen : -1} pieces={pieces} firstChange={firstChange} atOnce={index < 2} name={onLine?.name} tip={onLine?.tip} scroller={scroller} />
        ),
      )}
    </div>
    {at && onLine && (
      <div className="linebar" role="toolbar" aria-label="The chosen line">
        <span role="status">
          {at.kind === 'removed' ? 'Old line' : 'Line'} {(at.after ?? at.before!) + 1}
        </span>
        <button type="button" className="icon" aria-label="Line before" disabled={chosen === 0} onClick={() => move(-1)}>
          <Icon name="arrow_upward" />
        </button>
        <button type="button" className="icon" aria-label="Next line" disabled={chosen === rows.length - 1} onClick={() => move(1)}>
          <Icon name="arrow_downward" />
        </button>
        <button
          type="button"
          className="tonal"
          onClick={() => {
            chosenLine.set(null);
            act(at);
          }}
        >
          {onLine.bar}
        </button>
        <button type="button" className="icon" aria-label="Choose no line" onClick={() => chosenLine.set(null)}>
          <Icon name="close" />
        </button>
      </div>
    )}
    </>
  );
}

interface RowBlockProps {
  rows: Row[];
  from: number;
  to: number;
  pieces: { before: CodePiece[][]; after: CodePiece[][] };
  firstChange: number;
  atOnce: boolean;
  /** Of what a number does. Without it, it is only a number. */
  name: string | undefined;
  tip: string | undefined;
  scroller: RefObject<HTMLDivElement | null>;
  /** The row of this block that is chosen, or -1. */
  chosen: number;
}

const SIGNS = { same: '', added: '+', removed: '−' };

const RowBlock = memo(function RowBlock({ rows, from, to, pieces, firstChange, atOnce, name, tip, scroller, chosen }: RowBlockProps) {
  const block = useRef<HTMLDivElement>(null);
  const isNear = useIsNear(block, scroller, atOnce);
  if (!isNear) return <div ref={block} style={{ height: `${(to - from) * LINE}em` }} />;
  return (
    <div ref={block}>
      {rows.slice(from, to).map(({ kind, before, after }, index) => {
        const line = (after ?? before!) + 1;
        const at = from + index;
        return (
          <div key={at} className={`ln ${kind}${at === chosen ? ' chosen' : ''}`} data-row={at}>
            {name ? (
              <button type="button" className="no" data-row={at} tabIndex={at === firstChange ? 0 : -1} aria-label={`${name} ${kind === 'removed' ? 'old ' : ''}line ${line}`} data-tip={tip}>
                {line}
              </button>
            ) : (
              <span className="no">{line}</span>
            )}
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
