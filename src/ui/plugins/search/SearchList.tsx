import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Found } from '../../../plugins/search/contract.ts';
import { visible } from '../../../protocol/index.ts';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import type { IconName } from '../../icons/icons.ts';
import { createStore, useStore } from '../../lib/store.ts';
import { plural } from '../../lib/text.ts';
import { SideScroll } from '../../shell/Sidebar.tsx';
import { folderOf, nameOf, openFile } from '../files/files.ts';
import { PlaceHead } from '../PlaceHead.tsx';
import { useWhere } from '../where.ts';
import { ask, asked, LEAST, results, shutFiles, type Asked, type FileFound } from './results.ts';

type Way = 'matchCase' | 'wholeWord' | 'isPattern';
const WAYS: [way: Way, name: string, icon: IconName][] = [
  ['matchCase', 'Match capitals', 'match_case'],
  ['wholeWord', 'Whole words', 'match_word'],
  ['isPattern', 'Regular expression', 'regular_expression'],
];

/** Counts the times that something asked for the text box. */
export const wantsFocus = createStore(0);

export function SearchList() {
  const where = useWhere();
  const { places } = where;
  const now = useStore(asked);
  const { files, count, state } = useStore(results);
  const [hasOnly, setHasOnly] = useState(now.only !== '');
  const box = useRef<HTMLInputElement>(null);
  const wanted = useStore(wantsFocus);
  const set = (change: Partial<Asked>) => asked.set((before) => ({ ...before, ...change }));

  useEffect(() => ask(places, now), [places, now]);
  useLayoutEffect(() => {
    if (!wanted) return;
    wantsFocus.set(0);
    box.current?.focus();
    box.current?.select();
  }, [wanted]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') ask(places, now, { isNow: true });
    else if (event.key === 'ArrowDown') document.querySelector<HTMLElement>('#side .hits .item')?.focus();
    else return;
    event.preventDefault();
  };

  const said =
    typeof state === 'object' ? state.wrong
    : now.text.trim().length < LEAST ? 'Type two letters or more.'
    : state === 'busy' && !count ? 'Searching…'
    : state === 'done' && !count ? 'Nothing found.'
    : count ? `${state === 'cut' ? 'The first ' : ''}${plural(count, 'line')} in ${plural(files.length, 'file')}`
    : '';

  return (
    <>
      <PlaceHead title="Search" where={where} />
      <div className="searchbox" role="search">
        <div className="find">
          <input ref={box} className="input" aria-label="Search in files" placeholder="Search in files" data-first autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" value={now.text} onChange={(event) => set({ text: event.target.value })} onKeyDown={onKeyDown} />
          {WAYS.map(([way, name, icon]) => (
            <button key={way} type="button" className="icon way" aria-label={name} data-tip={name} aria-pressed={now[way]} onClick={() => set({ [way]: !now[way] })}>
              <Icon name={icon} />
            </button>
          ))}
        </div>
        {hasOnly ? (
          <input className="input" aria-label="Only in these paths" placeholder="Only in, such as src/*.ts, !tests" autoFocus={now.only === ''} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" value={now.only} onChange={(event) => set({ only: event.target.value })} onBlur={() => now.only || setHasOnly(false)} onKeyDown={onKeyDown} />
        ) : (
          <button type="button" className="text only" onClick={() => setHasOnly(true)}>
            Only in some paths
          </button>
        )}
      </div>
      <p className="dim pad" role="status">
        {places.length ? said : 'Open a folder first.'}
      </p>
      <SideScroll category="search.search">
        <div className="hits" role="group" aria-label="What was found">
          {files.map((file) => (
            <FileHits key={file.key} file={file} hasMore={places.length > 1} />
          ))}
        </div>
      </SideScroll>
    </>
  );
}

const FileHits = memo(function FileHits({ file, hasMore }: { file: FileFound; hasMore: boolean }) {
  const { key, place, path, lines } = file;
  const isShut = useStore(shutFiles, (all) => all.has(key));
  const repository = useEngine((state) => (hasMore ? state.repositories.find(({ id }) => id === place.repositoryId)?.name : undefined));
  const toggle = () => shutFiles.set((all) => new Set(isShut ? [...all].filter((one) => one !== key) : [...all, key]));
  return (
    <>
      <button type="button" className="item dir" aria-expanded={!isShut} data-tip={visible(path)} data-tip-if-cut onClick={toggle}>
        <Icon name="chevron_right" />
        <span className="t">
          {visible(nameOf(path))} <small>{[repository, visible(folderOf(path))].filter(Boolean).join(', ')}</small>
        </span>
        <small>{lines.length}</small>
      </button>
      {!isShut && <Lines lines={lines} />}
    </>
  );
});

const BLOCK = 50;

/** Up to 5,000 lines. Those of a block are only there once it comes near, and until then it keeps their room. */
const Lines = memo(function Lines({ lines }: { lines: Found[] }) {
  if (lines.length <= BLOCK) return lines.map((one) => <Hit key={one.line} found={one} />);
  return Array.from({ length: Math.ceil(lines.length / BLOCK) }, (_, at) => {
    const part = lines.slice(at * BLOCK, (at + 1) * BLOCK);
    return (
      <Near key={at} rows={part.length}>
        {() => part.map((one) => <Hit key={one.line} found={one} />)}
      </Near>
    );
  });
});

function Near({ rows, children }: { rows: number; children: () => ReactNode }) {
  const element = useRef<HTMLDivElement>(null);
  const [isNear, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => entry!.isIntersecting && setNear(true), { root: element.current!.closest('.scroll'), rootMargin: '600px' });
    observer.observe(element.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={element} style={isNear ? undefined : { height: `calc(${rows} * var(--row))` }}>
      {isNear && children()}
    </div>
  );
}

/** What was found should be in view, also in a narrow list. */
const BEFORE = 12;
/** Cutting off less than this only makes it harder to read. */
const WORTH_CUTTING = 8;

function Hit({ found: { place, path, line, text, matches } }: { found: Found }) {
  const skipped = text.length - text.trimStart().length;
  const near = (matches[0]?.[0] ?? 0) - BEFORE;
  const start = near - skipped < WORTH_CUTTING ? skipped : near;
  const parts: ReactNode[] = start > skipped ? ['…'] : [];
  let at = start;
  for (const [from, to] of matches) {
    if (to <= at) continue;
    parts.push(text.slice(at, Math.max(at, from)), <mark key={from}>{text.slice(Math.max(at, from), to)}</mark>);
    at = to;
  }
  parts.push(text.slice(at));
  return (
    <button type="button" className="item hit" aria-label={`Line ${line}: ${text.trim()}`} data-tip={text.trim()} data-tip-if-cut onClick={() => openFile(place, path, { line, matches })}>
      <small>{line}</small>
      <code className="t">{parts}</code>
    </button>
  );
}
