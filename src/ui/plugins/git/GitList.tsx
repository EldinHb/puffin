import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { LOCAL, useAway, Waits } from '../../components/Waits.tsx';
import type { GitFile, GitState, PushPlan } from '../../../plugins/git/contract.ts';
import { toProblem, visible } from '../../../protocol/index.ts';
import { Saved } from '../../chat/Saved.tsx';
import { useEngine } from '../../client.ts';
import { Icon } from '../../components/Icon.tsx';
import { Words } from '../../components/Words.tsx';
import { drawNow, focusInside } from '../../lib/focus.ts';
import { markSeen, useEntrance } from '../../lib/motion.ts';
import { useStore } from '../../lib/store.ts';
import { cx, listed, plural, when } from '../../lib/text.ts';
import { Confirm } from '../../shell/Confirm.tsx';
import { SideScroll, useIsShown } from '../../shell/Sidebar.tsx';
import { openMenu, showSnack, type MenuItem } from '../../shell/state.ts';
import { folderOf, nameOf, openFile } from '../files/files.ts';
import { ProjectHead } from '../PlaceHead.tsx';
import { Refused, Slow } from '../Refused.tsx';
import { pluginsOn } from '../registry.ts';
import { newTerminal } from '../terminal/terminals.ts';
import { useWhere } from '../where.ts';
import { openAllPulls, PULLS } from './all-pulls.ts';
import { AllCommits } from './AllCommits.tsx';
import { Fold } from './Fold.tsx';
import { GitHubLists } from './GitHubLists.tsx';
import { CHANGES, FROM } from './names.ts';
import { askPush, bringBack, branchesOf, branchName, change, commit, discard, forgetSaved, giveUp, lookForNew, messages, nextCommit, openDiff, pull, push, removeBranch, states, switchTo, tick, ticked, useDoing, write } from './repository.ts';
import { theComputer } from '../../lib/here.ts';

/** The user's own changes. What agents change is in their chats, until it is accepted. */
export function GitList() {
  const { project } = useWhere();
  const all = project?.repositories ?? [];
  return (
    <>
      <ProjectHead title="Git" project={project} />
      <SideScroll category="git.git">
        {project && <PullsRow />}
        {all.map(({ repositoryId }, at) => (
          <Repository key={repositoryId} repositoryId={repositoryId} hasMore={all.length > 1} isLast={at === all.length - 1} />
        ))}
        {!project && <p className="dim pad">Your changes show up here once you have opened a folder.</p>}
      </SideScroll>
    </>
  );
}

/** They are of all projects, so they are above the one in view. */
function PullsRow() {
  const isShown = useIsShown(PULLS, 'all');
  return (
    <button type="button" className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={openAllPulls}>
      <Icon name="merge" />
      <span className="t">Pull requests</span>
      <small>all projects</small>
    </button>
  );
}

const isOn = (pluginId: string) => pluginsOn().some(({ id }) => id === pluginId);

function Repository({ repositoryId, hasMore, isLast }: { repositoryId: string; hasMore: boolean; isLast: boolean }) {
  const name = useEngine((all) => all.repositories.find(({ id }) => id === repositoryId)?.name ?? '');
  const { value, state } = states.use({ repositoryId });
  const { plan } = useDoing(repositoryId);
  // A question about a push is of the moment.
  useEffect(() => () => change(repositoryId, { plan: null }), [repositoryId]);
  return (
    <div className="repo" role="group" aria-label={name}>
      {hasMore && (
        <h3 className="repo-name">
          <Icon name="folder" />
          <span>{name}</span>
        </h3>
      )}
      {state?.is === 'refused' ? <Refused problem={state.problem} /> : value ? <Shown repositoryId={repositoryId} state={value} isLast={isLast} /> : <Slow text="Looking at the repository…" />}
      {plan && <AskPush repositoryId={repositoryId} plan={plan} />}
    </div>
  );
}

function Shown({ repositoryId, state, isLast }: { repositoryId: string; state: GitState; isLast: boolean }) {
  return (
    <>
      <Branch repositoryId={repositoryId} state={state} />
      <Trouble repositoryId={repositoryId} />
      <Discarded repositoryId={repositoryId} state={state} />
      <NotInPlace repositoryId={repositoryId} state={state} />
      {state.busyWith && <Unfinished repositoryId={repositoryId} what={state.busyWith} />}
      <Changes repositoryId={repositoryId} state={state} />
      <Commits repositoryId={repositoryId} state={state} />
      <GitHubLists repositoryId={repositoryId} />
      <Fold id={`${repositoryId}/commits`} name="All commits">
        <AllCommits key={state.branch} repositoryId={repositoryId} branch={state.branch} head={state.head} isLast={isLast} />
      </Fold>
    </>
  );
}

// ---- The branch ----

const MOST_IN_MENU = 25;

async function chooseBranch(anchor: HTMLElement, repositoryId: string, now: string | null) {
  try {
    const all = await branchesOf(repositoryId);
    const old = all.filter(({ name, isHere, isMerged }) => isHere && isMerged && name !== now);
    const remove = () => openMenu(anchor, 'Remove a branch', [{ head: 'All of it is in this branch too' }, ...old.slice(0, MOST_IN_MENU).map(({ name }): MenuItem => ({ text: visible(name), icon: 'delete', run: () => void removeBranch(repositoryId, name) }))]);
    openMenu(anchor, 'Branch', [
      { text: 'New branch', icon: 'add', run: () => change(repositoryId, { isNamingBranch: true }) },
      ...(old.length ? [{ text: 'Remove a branch', icon: 'delete', run: remove } as const] : []),
      { head: all.length > MOST_IN_MENU ? 'The newest. Command K finds the others' : 'Branches' },
      ...all.slice(0, MOST_IN_MENU).map(({ name, isHere }): MenuItem => ({ text: visible(name), sub: isHere ? null : `Not on ${theComputer()} yet`, checked: name === now, run: () => void (name !== now && switchTo(repositoryId, name)) })),
    ]);
  } catch (error) {
    showSnack(toProblem(error).message);
  }
}

function Branch({ repositoryId, state }: { repositoryId: string; state: GitState }) {
  const { work, isNamingBranch } = useDoing(repositoryId);
  const button = useRef<HTMLButtonElement>(null);
  const name = branchName(state);
  const { upstream } = state;
  const looked = upstream?.fetchedAt ? ` Last time: ${when(upstream.fetchedAt).toLowerCase()}` : '';
  const close = () => {
    change(repositoryId, { isNamingBranch: false });
    drawNow();
    button.current?.focus();
  };
  return (
    <>
      <Waits className="branch">
        <button ref={button} type="button" className="place" aria-haspopup="menu" aria-label={`Branch: ${name}`} data-tip={name} data-tip-if-cut onClick={(event) => void chooseBranch(event.currentTarget, repositoryId, state.branch)}>
          <Icon name="call_split" />
          <span>{name}</span>
          <Icon name="keyboard_arrow_down" />
        </button>
        <button type="button" className={cx('icon', work === 'fetch' && 'turning')} aria-label="Look for new commits" data-tip={`Look for new commits.${looked}`} aria-disabled={work === 'fetch' || undefined} onClick={() => void lookForNew(repositoryId)}>
          <Icon name="sync" />
        </button>
      </Waits>
      {isNamingBranch && <NewBranch repositoryId={repositoryId} onClose={close} />}
    </>
  );
}

function NewBranch({ repositoryId, onClose }: { repositoryId: string; onClose: () => void }) {
  const [name, setName] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const next = name.trim().replace(/\s+/g, '-');
    if (next && (await switchTo(repositoryId, next, true))) onClose();
  };
  return (
    <form className="new-branch" onSubmit={(event) => void submit(event)}>
      <input
        className="input rename"
        aria-label="Name of the new branch"
        placeholder="Name of the new branch"
        autoFocus
        autoCapitalize="none" autoCorrect="off" spellCheck={false}
        autoComplete="off"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => name.trim() || change(repositoryId, { isNamingBranch: false })}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          onClose();
        }}
      />
    </form>
  );
}

// ---- What needs attention ----

function Trouble({ repositoryId }: { repositoryId: string }) {
  const { trouble } = useDoing(repositoryId);
  if (!trouble) return null;
  const { problem, way } = trouble;
  // What a hook said is more than one line, and is shown as it was.
  const [first, ...rest] = problem.message.trim().split('\n');
  const said = rest.join('\n').trim();
  return (
    <div className="gitask" role="alert">
      <p>
        <Words text={[first, !said && problem.fix].filter(Boolean).join(' ')} />
      </p>
      {said && (
        <pre tabIndex={0} aria-label="What it said">
          {said}
        </pre>
      )}
      {said && problem.fix && (
        <p>
          <Words text={problem.fix} />
        </p>
      )}
      <Waits className="row">
        {way === 'bring-together' && (
          <>
            <button type="button" className="tonal" data-tip="Keeps both as they are, with a commit that joins them" onClick={() => void pull(repositoryId, 'merge')}>
              Merge
            </button>
            <button type="button" className="tonal" data-tip="Puts your commits after the new ones" onClick={() => void pull(repositoryId, 'rebase')}>
              Rebase
            </button>
          </>
        )}
        {way === 'pull' && (
          <button type="button" className="tonal" onClick={() => void pull(repositoryId)}>
            Pull
          </button>
        )}
        {way === 'push' && (
          <button type="button" className="tonal" onClick={() => void askPush(repositoryId)}>
            Look again
          </button>
        )}
        {way !== null && typeof way === 'object' && (
          <button type="button" className="tonal" onClick={() => void push(repositoryId, way.push, true)}>
            Push it as it is
          </button>
        )}
        <button type="button" className="text" onClick={() => change(repositoryId, { trouble: null })}>
          {way === 'bring-together' ? 'Not now' : 'Close'}
        </button>
      </Waits>
    </div>
  );
}

/** Puffin was cut off during it, so nobody could offer this at the time. */
function Discarded({ repositoryId, state }: { repositoryId: string; state: GitState }) {
  if (!state.discarded) return null;
  const { undo, files } = state.discarded;
  return (
    <div className="gitask" role="status">
      <p>Puffin stopped while it discarded your changes in {listed(files.length > 3 ? [...files.slice(0, 3), plural(files.length - 3, 'more file')] : files)}, and finished that later.</p>
      <Waits className="row">
        <button type="button" className="tonal" onClick={() => void bringBack(repositoryId, undo)}>
          Bring them back
        </button>
        <button type="button" className="text" onClick={() => void forgetSaved(repositoryId)}>
          Close
        </button>
      </Waits>
    </div>
  );
}

function NotInPlace({ repositoryId, state }: { repositoryId: string; state: GitState }) {
  const { saved } = useDoing(repositoryId);
  const files = [...saved, ...state.saved.filter(({ place }) => !saved.some((one) => one.place === place))];
  if (!files.length) return null;
  return (
    <div className="gitask">
      <Saved files={files} what={(path) => <>{path} was saved while its changes were replaced. That version is not in its place,</>} />
      <Waits className="row">
        <button type="button" className="text" onClick={() => void forgetSaved(repositoryId)}>
          Close
        </button>
      </Waits>
    </div>
  );
}

function Unfinished({ repositoryId, what }: { repositoryId: string; what: NonNullable<GitState['busyWith']> }) {
  const [isAsked, setAsked] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <div className="gitask" role="status">
      <p>{what === 'clash' ? 'Two versions clash here. Solve that and tick it, or go back. A stash stays in git’s list until you drop it.' : `A ${what} is not finished. Solve what clashes, tick it, and finish it in a terminal.`}</p>
      <div className="row">
        {isOn('terminal') && (
          <button type="button" className="tonal" onClick={() => void newTerminal({ kind: 'own', repositoryId })}>
            Open a terminal
          </button>
        )}
        {what !== 'bisect' && (
          <button type="button" className="text" onClick={() => setAsked(true)}>
            Go back to before it
          </button>
        )}
      </div>
      {isAsked && (
        <Confirm
          title={`Go back to before this ${what}?`}
          safe={cancel}
          onClose={() => setAsked(false)}
          buttons={
            <>
              <button {...LOCAL} ref={cancel} type="button" className="text" onClick={() => setAsked(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="filled"
                onClick={() => {
                  setAsked(false);
                  void giveUp(repositoryId);
                }}
              >
                Go back
              </button>
            </>
          }
        >
          <p>What you solved so far leaves your folder. Puffin keeps your files as they are now for 14 days that you use it, under Settings, Kept files.</p>
        </Confirm>
      )}
    </div>
  );
}

// ---- Changes and the next commit ----

function Changes({ repositoryId, state }: { repositoryId: string; state: GitState }) {
  const { ticks } = useDoing(repositoryId);
  const more = useRef<HTMLButtonElement>(null);
  const files = ticked(state.files, ticks);
  const count = files.filter(({ staged }) => staged !== 'no').length;
  const isAll = files.length > 0 && files.every(({ staged }) => staged === 'yes');
  const showMenu = () => openMenu(more.current!, 'All your changes', [{ text: 'Show all changes', icon: 'difference', run: () => focusInside(openDiff(repositoryId).id) }, { text: 'Discard all changes', icon: 'undo', run: () => void discard(repositoryId, state.files) }]);
  return (
    <section aria-label="Your changes">
      <h3 className="ticks">
        {files.length > 0 && <Tick isOn={isAll} isPart={count > 0 && !isAll} label="All files in the next commit" onChange={(next) => void tick(repositoryId, files, next)} />}
        <span>Your changes</span>
        {files.length > 0 && (
          <button ref={more} type="button" className="icon" aria-label="More for all your changes" aria-haspopup="menu" onClick={showMenu}>
            <Icon name="more_horiz" />
          </button>
        )}
      </h3>
      {files.map((file) => (
        <FileRow key={file.path} repositoryId={repositoryId} file={file} />
      ))}
      {!files.length && <p className="dim pad">Nothing to commit. Work by agents arrives here when you accept it in its chat.</p>}
      {files.length > 0 && !state.busyWith && <CommitBox repositoryId={repositoryId} files={files} />}
    </section>
  );
}

/** The third state is a file of which only some lines go in the next commit, as chosen in a terminal. */
function Tick({ isOn, isPart, label, onChange }: { isOn: boolean; isPart: boolean; label: string; onChange: (next: boolean) => void }) {
  const box = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    box.current!.indeterminate = isPart;
  }, [isPart]);
  return (
    <label className="tick" data-tip={isPart ? 'Some of it' : undefined}>
      <input ref={box} type="checkbox" aria-label={label} checked={isOn} onChange={() => onChange(!isOn)} />
    </label>
  );
}

function FileRow({ repositoryId, file }: { repositoryId: string; file: GitFile }) {
  const { path, from, staged } = file;
  const shown = visible(path);
  const more = useRef<HTMLButtonElement>(null);
  const place = { kind: 'own', repositoryId } as const;
  const showMenu = () =>
    openMenu(more.current!, `File: ${shown}`, [
      ...(file.change !== 'deleted' && isOn('files') ? [{ text: 'Open the file', icon: 'draft', run: () => focusInside(openFile(place, path).id) } as const] : []),
      { text: 'Discard the changes', icon: 'undo', run: () => void discard(repositoryId, [file]) },
    ]);
  const flip = () => void tick(repositoryId, [file], staged !== 'yes');
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === ' ') flip();
    else if (event.key === 'Delete' || event.key === 'Backspace') void discard(repositoryId, [file]);
    else return;
    event.preventDefault();
  };
  return (
    <div
      className="chatrow gitfile"
      onContextMenu={(event) => {
        event.preventDefault();
        showMenu();
      }}
    >
      <Tick isOn={staged === 'yes'} isPart={staged === 'part'} label={`In the next commit: ${shown}`} onChange={flip} />
      <button type="button" className="item" data-tip={from ? `${shown}. ${FROM} ${visible(from)}` : shown} onClick={() => openDiff(repositoryId, path)} onKeyDown={onKeyDown}>
        <span className="t">
          {nameOf(shown)} <small>{folderOf(shown)}</small>
        </span>
        <small className={cx(file.change === 'conflict' && 'problem')}>{CHANGES[file.change]}</small>
      </button>
      <button ref={more} type="button" className="icon" aria-label={`More for ${shown}`} aria-haspopup="menu" onClick={showMenu}>
        <Icon name="more_horiz" />
      </button>
    </div>
  );
}

function CommitBox({ repositoryId, files }: { repositoryId: string; files: GitFile[] }) {
  const text = useStore(messages, (all) => all[repositoryId] ?? '');
  const { work } = useDoing(repositoryId);
  const next = nextCommit(files);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void commit(repositoryId);
  };
  return (
    <Waits className="commit" note="You can commit as soon as the connection is back.">
      <textarea className="input" data-commit={repositoryId} rows={1} aria-label="What did you change?" placeholder="What did you change?" readOnly={work === 'commit'} value={text} onChange={(event) => write(repositoryId, event.target.value)} onKeyDown={onKeyDown} />
      <button type="button" className="filled" aria-disabled={work === 'commit' || undefined} onClick={() => void commit(repositoryId)}>
        {work === 'commit' ? 'Committing…' : `Commit ${next.isAll && next.files.length > 1 ? 'all ' : ''}${plural(next.files.length, 'file')}`}
      </button>
    </Waits>
  );
}

// ---- The other side ----

const known = new Set<string>();

function Commits({ repositoryId, state: { branch, upstream, unpushed } }: { repositoryId: string; state: GitState }) {
  const { work } = useDoing(repositoryId);
  // Those that were there already do not enter.
  if (!known.has(repositoryId)) {
    known.add(repositoryId);
    markSeen(unpushed.map(({ id }) => `commit:${id}`));
  }
  const behind = upstream?.behind ?? 0;
  const ahead = upstream ? upstream.ahead : unpushed.length;
  const canPublish = branch !== null && !upstream;
  if (!behind && !ahead && !canPublish) return null;
  return (
    <section aria-label="Commits">
      <h3>{ahead ? 'Not pushed yet' : behind ? 'New commits' : 'Commits'}</h3>
      <Waits className="row pad" note="You can pull and push as soon as the connection is back.">
        {behind > 0 && (
          <button type="button" className="tonal" aria-disabled={work === 'pull' || undefined} onClick={() => void pull(repositoryId)}>
            <Icon name="arrow_downward" />
            {work === 'pull' ? 'Pulling…' : `Pull ${plural(behind, 'commit')}`}
          </button>
        )}
        {(ahead > 0 || canPublish) && (
          <button type="button" className="tonal" aria-disabled={work === 'push' || undefined} onClick={() => void askPush(repositoryId)}>
            <Icon name="arrow_upward" />
            {work === 'push' ? 'Pushing…' : upstream ? `Push ${plural(ahead, 'commit')}` : 'Push this branch'}
          </button>
        )}
      </Waits>
      <ul className="log">
        {unpushed.map((one) => (
          <Commit key={one.id} commit={one} />
        ))}
      </ul>
      {ahead > unpushed.length && <p className="dim pad">And {ahead - unpushed.length} more</p>}
    </section>
  );
}

function Commit({ commit: { id, title, at } }: { commit: GitState['unpushed'][number] }) {
  const element = useRef<HTMLLIElement>(null);
  useEntrance(element, 'rise', `commit:${id}`);
  return (
    <li ref={element}>
      <span className="dot" />
      <span>
        <b>{title}</b>
        <small>
          {id.slice(0, 7)} · {when(at)}
        </small>
      </span>
    </li>
  );
}

/** Says exactly what goes where. Nothing was sent yet. */
function AskPush({ repositoryId, plan }: { repositoryId: string; plan: PushPlan }) {
  const away = useAway();
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { address, isNewBranch, commits, more } = plan;
  const branch = visible(plan.branch);
  const close = () => change(repositoryId, { plan: null });
  const count = commits.length + more;
  return (
    <Confirm
      title={count ? `Push ${plural(count, 'commit')} to ${branch}?` : `Push ${branch}?`}
      safe={cancel}
      onClose={close}
      buttons={
        <>
          <button {...LOCAL} ref={cancel} type="button" className="text" onClick={close}>
            Cancel
          </button>
          <button type="button" className="filled" aria-disabled={away || undefined} onClick={() => !away && void push(repositoryId, plan)}>
            Push
          </button>
        </>
      }
    >
      <p id={id}>
        To <code>{address}</code>
        {isNewBranch && '. The branch is new there'}
      </p>
      {count > 0 && (
        <ul className="log pushed" tabIndex={0} aria-labelledby={id}>
          {commits.map(({ id, title }) => (
            <li key={id}>
              <span className="dot" />
              <span>{title}</span>
            </li>
          ))}
          {more > 0 && <li className="dim">And {more} more</li>}
        </ul>
      )}
    </Confirm>
  );
}
