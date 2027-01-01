import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { toProblem, type Folders as Listed, type Problem } from '../../protocol/index.ts';
import { lastChoice } from '../chat/drafts.ts';
import { Notice } from '../chat/Notice.tsx';
import { engineState, request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { WorkingMark } from '../components/Mark.tsx';
import { showOver } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { plural } from '../lib/text.ts';

/** More than this would take too long to draw, and nobody scrolls through them. */
const MOST = 500;
/** Before the working mark, and before we say that somebody may have to answer a question there. In milliseconds. */
const SOON = 300;
const LONG = 10_000;

/** The folder above the project that was used last. Null for the home folder. */
function startingPlace(): string | null {
  const { projects, repositories } = engineState();
  const project = projects.find(({ id }) => id === lastChoice.get().projectId) ?? projects.findLast(({ studio }) => !studio);
  const folder = repositories.find(({ id }) => id === project?.repositories[0]?.repositoryId)?.folder;
  return folder ? folder.slice(0, folder.lastIndexOf('/')) || '/' : null;
}

const nameOf = (path: string) => path.split('/').at(-1) || '/';

function inWords(problem: Problem, mac: string): Problem {
  if (problem.code === 'folder-missing') return { ...problem, message: 'There is no folder at this path.', fix: null };
  if (problem.code === 'no-access') return { ...problem, message: `macOS does not let Puffin read this folder. Allow it on ${mac}, in System Settings, Privacy & Security, Files and Folders.`, fix: null };
  return problem;
}

/** Our own dialog for a folder of the computer that the engine is on. */
export function Folders({ title, done }: { title: string; done: (path: string | null) => void }) {
  const mac = window.puffin.here.mac!;
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [listed, setListed] = useState<Listed | null>(null);
  const [asked, setAsked] = useState<{ path: string | null; at: number; /** What stood in the field then. */ find: string }>(() => ({ path: startingPlace(), at: 0, find: '' }));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [waits, setWaits] = useState<'no' | 'soon' | 'long'>('no');
  const [find, setFind] = useState('');
  const [isNaming, setNaming] = useState(false);
  const [said, setSaid] = useState('');
  const coarse = useRef(matchMedia('(pointer: coarse)').matches);
  /** Of the computer, which only it knows: what is listed without a path. */
  const [home, setHome] = useState<string | null>(null);

  useEffect(() => {
    request('listFolders', { path: null }).then(({ path }) => setHome(path), () => {}); // Then "~" does nothing.
  }, []);

  useLayoutEffect(() => {
    const own = dialog.current!;
    const hide = showOver(own);
    (coarse.current ? heading : field).current!.focus(); // With a finger no keyboard opens by itself.
    enter(own, 'quick');
    return hide;
  }, []);

  useEffect(() => {
    let isOld = false;
    const soon = setTimeout(() => setWaits('soon'), SOON);
    const long = setTimeout(() => setWaits('long'), LONG);
    const over = () => {
      clearTimeout(soon);
      clearTimeout(long);
      setWaits('no');
    };
    request('listFolders', { path: asked.path }).then(
      (next) => {
        if (isOld) return;
        over();
        setListed(next);
        setProblem(null);
        setFind((now) => (now === asked.find ? '' : now)); // What was typed while the list was on its way stays.
        setSaid(`${nameOf(next.path)}, ${plural(next.folders.length, 'folder')}`);
      },
      (error: unknown) => {
        if (isOld) return;
        over();
        const problem = toProblem(error);
        setProblem(inWords(problem, mac));
        // The folder above the last project may be gone, and then home is where to begin.
        if (asked.at === 0 && asked.path !== null && problem.code === 'folder-missing') setAsked({ path: null, at: 1, find: asked.find });
      },
    );
    return () => {
      isOld = true;
      clearTimeout(soon);
      clearTimeout(long);
    };
  }, [asked, mac]);

  const go = (path: string | null) => {
    setNaming(false);
    setAsked(({ at }) => ({ path, at: at + 1, find }));
    if (!coarse.current) field.current?.focus();
  };

  const isPath = find.startsWith('/') || find.startsWith('~');
  const found = listed ? listed.folders.filter(({ name }) => isPath || name.toLowerCase().includes(find.toLowerCase())) : [];
  const shown = found.slice(0, MOST);

  const rows = () => [...dialog.current!.querySelectorAll<HTMLButtonElement>('.folderrow')];
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    const inField = event.target === field.current;
    if (inField && event.key === 'Enter') {
      event.preventDefault();
      if (isPath) {
        if (!find.startsWith('~')) return go(find);
        return home === null ? undefined : go(home + find.slice(1));
      }
      if (shown.length === 1) return go(shown[0]!.path);
      return;
    }
    if (inField && event.key === 'Backspace' && !find && listed?.parent) {
      event.preventDefault();
      return go(listed.parent);
    }
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 && !inField) return;
    const to = event.key === 'ArrowDown' ? at + 1 : event.key === 'ArrowUp' ? at - 1 : null;
    if (to === null) return;
    event.preventDefault();
    if (to < 0) field.current?.focus();
    else all[Math.min(to, all.length - 1)]?.focus();
  };

  const make = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = new FormData(event.currentTarget).get('name');
    const name = typeof typed === 'string' ? typed.trim() : '';
    if (!name || !listed) return;
    try {
      const { path } = await request('makeFolder', { path: listed.path, name });
      go(path);
    } catch (error) {
      setProblem(toProblem(error));
    }
  };

  return (
    <dialog
      ref={dialog}
      className="palette confirm folders"
      aria-labelledby="folders-title"
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        if (isNaming) setNaming(false);
        else done(null);
      }}
      onClose={() => dialog.current?.open || done(null)}
      onClick={(event) => event.target === dialog.current && done(null)}
    >
      <h2 id="folders-title" ref={heading} tabIndex={-1}>
        {title}
      </h2>
      <div className="folderpath">
        <button type="button" className="icon" aria-label="To the folder above" data-tip="To the folder above" aria-disabled={!listed?.parent || undefined} onClick={() => listed?.parent && go(listed.parent)}>
          <Icon name="arrow_upward" />
        </button>
        <code>
          <bdi dir="ltr">{listed?.path ?? ''}</bdi>
        </code>
        <button type="button" className="icon" aria-label="New folder here" data-tip="New folder here" aria-disabled={!listed || undefined} onClick={() => listed && setNaming(true)}>
          <Icon name="create_new_folder" />
        </button>
      </div>
      <div className="find">
        <input ref={field} className="input" aria-label="Find a folder here, or type a path" placeholder="Find here, or type a path" value={find} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(event) => setFind(event.target.value)} />
      </div>
      {problem && <Notice problem={problem} />}
      {waits !== 'no' && (
        <p className="pal-none" role="status">
          <WorkingMark /> {waits === 'long' ? `${mac} may be asking there whether Puffin can read this folder. Somebody has to answer it on its screen.` : 'Looking'}
        </p>
      )}
      {isNaming && (
        <form className="row newfolder" onSubmit={(event) => void make(event)}>
          <input className="input" name="name" aria-label="Name of the new folder" placeholder="Name of the new folder" autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={100} />
          <button type="submit" className="tonal">
            Make
          </button>
          <button type="button" className="text" onClick={() => setNaming(false)}>
            Cancel
          </button>
        </form>
      )}
      <ul aria-label={listed ? `Folders in ${nameOf(listed.path)}` : 'Folders'}>
        {shown.map((one) => (
          <li key={one.path}>
            <button type="button" className="folderrow" onClick={() => go(one.path)}>
              <Icon name="folder" />
              <span>{one.name}</span>
              {one.isRepository && <small>Has git</small>}
              <Icon name="chevron_right" />
            </button>
          </li>
        ))}
      </ul>
      {listed && !isPath && !shown.length && <p className="pal-none">{listed.folders.length ? 'No folder here has that in its name.' : 'No folders in here. You can still open this one.'}</p>}
      {found.length > MOST && <p className="pal-none">Only the first {MOST} are here. Type a part of the name to find another.</p>}
      <div className="sr" aria-live="polite">
        {said}
      </div>
      <div className="folderfoot">
        <button type="button" className="text" onClick={() => done(null)}>
          Cancel
        </button>
        <button type="button" className="filled" aria-disabled={!listed || undefined} onClick={() => listed && done(listed.path)}>
          {listed ? `Open “${listed.path === home ? 'Home' : nameOf(listed.path)}”` : 'Open'}
        </button>
      </div>
    </dialog>
  );
}
