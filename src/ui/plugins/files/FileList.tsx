import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { Entry } from '../../../plugins/files/contract.ts';
import type { Place, Problem } from '../../../protocol/index.ts';
import { openNewChat } from '../../chat/actions.ts';
import { choose } from '../../chat/drafts.ts';
import { Notice } from '../../chat/Notice.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { focusInside } from '../../lib/focus.ts';
import { useStore } from '../../lib/store.ts';
import { cx } from '../../lib/text.ts';
import { SideScroll, useIsShown } from '../../shell/Sidebar.tsx';
import { openMenu, type MenuItem } from '../../shell/state.ts';
import { PlaceHead } from '../PlaceHead.tsx';
import { placeKey, useWhere, whereNow } from '../where.ts';
import { aboutFile, FILE, finishNaming, focusRow, folderOf, folders, inFolder, nameOf, naming, openFile, openFolders, remove, startNaming, toggleFolder, type Naming } from './files.ts';

const NEW: [what: 'file' | 'folder', text: string, icon: 'draft' | 'folder'][] = [
  ['file', 'New file', 'draft'],
  ['folder', 'New folder', 'folder'],
];
const newIn = (place: Place, path: string): MenuItem[] => NEW.map(([what, text, icon]) => ({ text, icon, run: () => startNaming({ place, path, what }) }));

export function FileList() {
  const where = useWhere();
  const { places, chat } = where;
  const first = places[0];
  return (
    <>
      <PlaceHead title="Files" where={where}>
        {first && !chat && places.length === 1 && (
          <button type="button" className="icon" aria-label="New file or folder" data-tip="New file or folder" aria-haspopup="menu" onClick={(event) => openMenu(event.currentTarget, 'New file or folder', newIn(first, ''))}>
            <Icon name="add" />
          </button>
        )}
      </PlaceHead>
      <SideScroll category="files.files">
        {/* What is open and how far you scrolled belongs to the place. */}
        <div className="tree" role="group" aria-label="Files">
          {places.length === 1 ? <Folder key={placeKey(first!)} place={first!} path="" depth={0} /> : places.map((place) => <Top key={placeKey(place)} place={place} />)}
        </div>
        {!places.length && <p className="dim pad">Your files show up here once you have opened a folder.</p>}
      </SideScroll>
    </>
  );
}

/** With several repositories, each is a folder at the top. */
function Top({ place }: { place: Place }) {
  const name = useEngine((state) => state.repositories.find(({ id }) => id === place.repositoryId)?.name ?? '');
  const key = aboutFile(place, '');
  const isOpen = useStore(openFolders, ({ shut }) => !shut.includes(key));
  return (
    <>
      <Row place={place} path="" name={name} depth={0} isTop isOpen={isOpen} />
      {isOpen && <Folder place={place} path="" depth={1} />}
    </>
  );
}

const TELL_AFTER = 700;

/** What is in one folder. Each open one is followed by itself, so a large project costs only what is shown. */
function Folder({ place, path, depth }: { place: Place; path: string; depth: number }) {
  const { value, state } = folders.use({ place, path });
  const asked = useStore(naming, (now) => (now && now.what !== 'rename' && now.path === path && placeKey(now.place) === placeKey(place) ? now : null));
  const isEmpty = value?.entries.length === 0;
  return (
    <>
      {asked && <NameBox now={asked} depth={depth} />}
      {state?.is === 'refused' && <Refused problem={state.problem} />}
      {!value && !state && <Slow isCopy={place.kind === 'copy'} />}
      {isEmpty && !asked && (
        <p className="dim empty-folder" style={{ '--d': depth }}>
          Nothing in here
        </p>
      )}
      {state?.is !== 'refused' && value?.entries.map((entry) => <EntryRow key={entry.name} place={place} path={inFolder(path, entry.name)} entry={entry} depth={depth} />)}
    </>
  );
}

/** Only when it takes a while. A copy that was put away is made again first. */
function Slow({ isCopy }: { isCopy: boolean }) {
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), TELL_AFTER);
    return () => clearTimeout(timer);
  }, []);
  return isLate && <p className="dim pad" role="status">{isCopy ? 'Getting the copy ready…' : 'Reading the folder…'}</p>;
}

function Refused({ problem }: { problem: Problem }) {
  const trust = () => {
    const tab = openNewChat();
    choose(tab.id, { projectId: whereNow().project?.id ?? null });
    focusInside(tab.id);
  };
  return (
    <div className="refused">
      <Notice problem={problem} />
      {problem.code === 'not-trusted' && (
        <button type="button" className="tonal" onClick={trust}>
          Look at the folder
        </button>
      )}
    </div>
  );
}

function EntryRow({ place, path, entry, depth }: { place: Place; path: string; entry: Entry; depth: number }) {
  const key = aboutFile(place, path);
  const isOpen = useStore(openFolders, ({ open }) => entry.kind === 'folder' && open.includes(key));
  const isNaming = useStore(naming, (now) => now?.what === 'rename' && aboutFile(now.place, now.path) === key);
  if (isNaming) return <NameBox now={{ place, path, what: 'rename' }} depth={depth} />;
  return (
    <>
      <Row place={place} path={path} name={entry.name} depth={depth} entry={entry} isOpen={isOpen} />
      {isOpen && <Folder place={place} path={path} depth={depth + 1} />}
    </>
  );
}

const CHANGES = { added: 'New', changed: 'Edited', deleted: 'Removed' };

interface RowProps {
  place: Place;
  path: string;
  name: string;
  depth: number;
  /** Not for a repository at the top. */
  entry?: Entry;
  isTop?: boolean;
  isOpen: boolean;
}

function Row({ place, path, name, depth, entry, isTop = false, isOpen }: RowProps) {
  const row = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const isShown = useIsShown(FILE, aboutFile(place, path));
  const isFolder = isTop || entry?.kind === 'folder';
  const canChange = place.kind === 'own';
  const change = entry?.change ?? null;

  const toggle = () => toggleFolder(aboutFile(place, path), isTop);
  const removeThis = () => {
    const rows = [...document.querySelectorAll<HTMLElement>('#side .tree .item')];
    const next = rows[rows.indexOf(row.current!) + 1] ?? rows[rows.indexOf(row.current!) - 1];
    void remove(place, path).then((isGone) => isGone && document.activeElement === document.body && next?.focus());
  };
  const showMenu = () =>
    openMenu(more.current!, isTop ? `Folder: ${name}` : `${isFolder ? 'Folder' : 'File'}: ${name}`, [
      ...(isFolder ? newIn(place, path) : []),
      ...(isTop
        ? []
        : ([
            { text: 'Rename', icon: 'edit', run: () => startNaming({ place, path, what: 'rename' }) },
            { text: 'Remove', icon: 'delete', run: removeThis },
          ] satisfies MenuItem[])),
    ]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (isFolder && ((event.key === 'ArrowRight' && !isOpen) || (event.key === 'ArrowLeft' && isOpen))) toggle();
    else if (event.key === 'ArrowLeft' && path) focusRow(place, folderOf(path));
    else if (canChange && !isTop && event.key === 'F2') startNaming({ place, path, what: 'rename' });
    else if (canChange && !isTop && (event.key === 'Delete' || event.key === 'Backspace')) removeThis();
    else return;
    event.preventDefault();
  };

  return (
    <div
      className="chatrow"
      onContextMenu={(event) => {
        event.preventDefault();
        if (canChange) showMenu();
      }}
    >
      <button
        ref={row}
        type="button"
        data-file={aboutFile(place, path)}
        className={cx('item', isFolder && 'dir', isShown && 'cur', entry?.isIgnored && 'ignored')}
        style={{ '--d': depth }}
        aria-expanded={isFolder ? isOpen : undefined}
        aria-current={isShown || undefined}
        aria-description={isFolder && change ? 'Has changes' : undefined}
        data-tip={name}
        data-tip-if-cut
        onClick={() => (isFolder ? toggle() : openFile(place, path))}
        onKeyDown={onKeyDown}
      >
        {isFolder && <Icon name="chevron_right" />}
        <span className="t">{name}</span>
        {change && (isFolder ? <span className="dot" /> : <small>{CHANGES[change]}</small>)}
      </button>
      {canChange && (
        <button ref={more} type="button" className="icon" aria-label={`More for ${name}`} aria-haspopup="menu" onClick={showMenu}>
          <Icon name="more_horiz" />
        </button>
      )}
    </div>
  );
}

/** Enter or going elsewhere gives the name, and Escape does not. */
function NameBox({ now, depth }: { now: Naming; depth: number }) {
  const old = now.what === 'rename' ? nameOf(now.path) : '';
  const [name, setName] = useState(old);
  const isDone = useRef(false);

  const finish = async (counts: boolean) => {
    if (isDone.current) return;
    isDone.current = true;
    const next = name.trim();
    const isChanged = counts && next !== '' && next !== old;
    const works = isChanged && (await finishNaming(now, next));
    // The list can have the new name already, and then the box is gone.
    const hadFocus = document.activeElement === document.body || document.activeElement?.closest('.namebox') !== null;
    naming.set((one) => (one === now || (one && one.what === now.what && one.path === now.path) ? null : one));
    if (hadFocus && now.what !== 'file') focusRow(now.place, works && now.what === 'rename' ? inFolder(folderOf(now.path), next) : now.path);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void finish(true);
  };

  return (
    <form className="namebox" style={{ '--d': depth }} onSubmit={submit}>
      <input
        className="input rename"
        aria-label={now.what === 'rename' ? `New name of ${old}` : `Name of the new ${now.what}`}
        placeholder={now.what === 'rename' ? undefined : `Name of the ${now.what}`}
        spellCheck={false}
        autoComplete="off"
        autoFocus
        value={name}
        onFocus={(event) => event.target.setSelectionRange(0, old.lastIndexOf('.') > 0 ? old.lastIndexOf('.') : old.length)}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => void finish(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          void finish(false);
        }}
      />
    </form>
  );
}
