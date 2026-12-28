import { memo, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { chatStatus, isUnhurried, toProblem, visible, type Chat } from '../../protocol/index.ts';
import { BRANCH_CHANGES, branchOf } from '../changes/open.ts';
import { hasResultProblem } from '../chat/results.ts';
import { newChat, openChat, removeChat } from '../chat/actions.ts';
import { howMany, programCount } from '../chat/programs.ts';
import { withoutOldRuns } from '../chat/runs.ts';
import { BranchName } from '../chat/BranchName.tsx';
import { branchesNow, isTrouble, mainOf, mostAbout, pullsShort, shownInList, type BranchesNow, type BranchRow, type Pull } from '../chat/branch-words.ts';
import { knownBranches } from '../chat/branches.ts';
import { BRANCHES, openBranches } from '../chat/open-branches.ts';
import { request, useEngine } from '../client.ts';
import { chatCommands, projectCommands, run } from '../commands/commands.ts';
import { Icon } from '../components/Icon.tsx';
import { drawNow, focusInside } from '../lib/focus.ts';
import { ownProjects, placed, placeOf } from '../lib/places.ts';
import { useStore } from '../lib/store.ts';
import { cx, goesOnAt, plural } from '../lib/text.ts';
import { useIsPast } from '../lib/useNow.ts';
import { focusedPane } from '../panes/tree.ts';
import { activeTab, workspace } from '../panes/workspace.ts';
import { pluginsOn } from '../plugins/registry.ts';
import { openMenu, renaming, showSnack, side, toggleBranches, toggleProject } from './state.ts';
import { SideScroll } from './Sidebar.tsx';

export function ChatList() {
  const projects = ownProjects(useEngine((state) => state.projects));
  const repositories = useEngine((state) => state.repositories);
  const plugins = useEngine((state) => state.plugins);
  return (
    <>
      <div className="sidehead">
        <h2>Chats</h2>
        <button type="button" className="tonal" aria-label="New chat" onClick={newChat}>
          <Icon name="add" />
          New
        </button>
      </div>
      <SideScroll category="chats">
        {pluginsOn({ plugins }).map(({ id, half: { InChats } }) => InChats && <InChats key={id} />)}
        {projects.map((project) => (
          <ProjectChats key={project.id} id={project.id} name={project.name} place={placeOf(project, placed(projects, repositories))} />
        ))}
        {!projects.length && <p className="dim pad">Your chats show up here.</p>}
      </SideScroll>
    </>
  );
}

/** `place` tells it apart from another folder with the same name. */
function ProjectChats({ id, name, place }: { id: string; name: string; place: string | null }) {
  const chats = useEngine((state) => state.chats);
  const isOpen = useStore(side, ({ shut }) => !shut.includes(id));
  // The ids as one text, so that streaming does not draw the list again.
  const ids = useMemo(
    () =>
      withoutOldRuns([...chats.values()].filter(({ chat }) => chat.projectId === id && !chat.forPull))
        .sort((a, b) => b.chat.updatedAt - a.chat.updatedAt)
        .map(({ chat }) => chat.id),
    [chats, id],
  );
  const more = useRef<HTMLButtonElement>(null);
  const showMenu = () => {
    const [settings, remove] = projectCommands(id, () => focusInside(activeTab().id)); // The button that had the focus goes with it.
    openMenu(more.current!, `Project: ${name}`, [
      { text: 'Settings of this project', icon: settings!.icon, run: settings!.run },
      { text: 'Remove from Puffin', icon: remove!.icon, run: remove!.run },
    ]);
  };
  return (
    <section aria-label={place ? `${name}, ${place}` : name}>
      <h3
        className="projecthead"
        onContextMenu={(event) => {
          event.preventDefault();
          showMenu();
        }}
      >
        <button type="button" aria-expanded={isOpen} onClick={() => toggleProject(id)}>
          <Icon name="chevron_right" />
          <span>{name}</span>
          {place && <small>{place}</small>}
        </button>
        <button ref={more} type="button" className="icon" aria-label={`More for ${place ? `${name}, ${place}` : name}`} aria-haspopup="menu" onClick={showMenu}>
          <Icon name="more_horiz" />
        </button>
      </h3>
      {isOpen && ids.map((chatId) => <ChatRow key={chatId} chatId={chatId} />)}
      {isOpen && !ids.length && <p className="dim pad">No chats yet</p>}
    </section>
  );
}

/** Whether the focused pane shows this chat, its branches or what changed on one of them. */
const useIsOfFocused = (chatId: string) =>
  useStore(workspace, ({ layout, tabs }) => {
    const { kind, about } = tabs.find((tab) => tab.id === focusedPane(layout).active) ?? {};
    return ((kind === 'chat' || kind === BRANCHES) && about === chatId) || (kind === BRANCH_CHANGES && branchOf(about ?? null).chatId === chatId);
  });

export const ChatRow = memo(function ChatRow({ chatId }: { chatId: string }) {
  const chat = useEngine((state) => state.chats.get(chatId)?.chat);
  const status = useEngine((state) => {
    const now = state.chats.get(chatId);
    if (!now) return undefined;
    const { text, state: how, icon } = chatStatus(now);
    const open = how === 'working' ? now.items.filter(isUnhurried).length : 0;
    const { goesOn } = now.chat;
    if (how === 'stopped' && icon === 'limit' && goesOn) return goesOn.with ? `Waits for ${state.agents.find(({ id }) => id === goesOn.with!.agentId)?.name ?? 'another agent'}` : goesOnAt(goesOn.at, 'Goes');
    return open ? `${text} · ${plural(open, 'question')}` : text;
  });
  const until = useEngine((state) => {
    const now = state.chats.get(chatId);
    return now && !now.chat.goesOn && chatStatus(now).icon === 'limit' ? now.turns.at(-1)?.problem?.until : undefined;
  });
  const canGoOn = useIsPast(until);
  const state = useEngine((state) => {
    const now = state.chats.get(chatId);
    return now && chatStatus(now).state;
  });
  const hasProblem = useEngine((state) => hasResultProblem(state.chats.get(chatId)));
  const running = useEngine((state) => {
    const now = state.chats.get(chatId);
    return now ? programCount(now) : 0;
  });
  const isShown = useIsOfFocused(chatId);
  // Only what the open chat asked for its message box anyway. The list itself asks nobody.
  const places = useStore(knownBranches, (all) => (isShown ? all[chatId] : null));
  const branches = useMemo(() => (chat ? branchesNow(chat, places) : NO_BRANCHES), [chat, places]);
  const hidesBranches = useStore(side, ({ hidesBranches = false }) => hidesBranches);
  const isRenaming = useStore(renaming, (id) => id === chatId);
  const more = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLButtonElement>(null);
  if (!chat) return null;
  if (isRenaming) return <Rename chat={chat} />;

  const showMenu = () =>
    openMenu(
      more.current!,
      `Chat: ${chat.title}`,
      chatCommands(chatId).map((command) => ({ text: command.name.replace(' this chat', ''), icon: command.icon, run: () => (command.leaves ? command.run() : run(command)) })),
    );
  // With one branch, the line of the chat says it all.
  const canFold = isShown && branches.rows.length + (branches.separateFrom ? 1 : 0) > 1;
  const isUnfolded = canFold && !hidesBranches;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'F2') renaming.set(chatId);
    if (canFold && event.key === (hidesBranches ? 'ArrowRight' : 'ArrowLeft')) toggleBranches();
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const rows = [...row.current!.closest('section')!.querySelectorAll('.chatrow')];
      const at = rows.indexOf(row.current!.parentElement!);
      const next = (rows[at + 1] ?? rows[at - 1])?.querySelector('button');
      void removeChat(chatId, () => next?.focus());
    }
  };
  // Done says nothing, and what exactly it needs is in the Inbox.
  const isQuiet = state === 'done' || state === 'new';

  const about = [hasProblem && status, running > 0 && howMany(running)].filter(Boolean).join('. ') || undefined;

  return (
    <>
      <div
        className={cx('chatrow', canFold && 'folds')}
        onContextMenu={(event) => {
          event.preventDefault();
          showMenu();
        }}
      >
        <button ref={row} type="button" data-chat={chatId} data-tip={about} aria-description={about} className={cx('item', branches.rows.length > 0 && 'lined', isShown && 'cur')} aria-current={isShown || undefined} aria-expanded={canFold ? isUnfolded : undefined} onClick={() => openChat(chatId)} onKeyDown={onKeyDown}>
          <span className="first">
            <span className="t">{chat.title}</span>
            {running > 0 && <Icon name="terminal" className="running" />}
            {hasProblem && <Icon name="error" className="problem" />}
            {!isQuiet && <small className={cx(state === 'working' && 'working', state === 'needs-you' && 'needed')}>{state === 'needs-you' ? 'Needs you' : canGoOn ? 'Can go on again' : status}</small>}
          </span>
          {branches.rows.length > 0 && !isUnfolded && <BranchLine rows={branches.rows} />}
        </button>
        {canFold && (
          <button type="button" className="icon fold" aria-label={`${isUnfolded ? 'Hide' : 'Show'} the branches of ${chat.title}`} onClick={toggleBranches}>
            <Icon name={isUnfolded ? 'keyboard_arrow_down' : 'chevron_right'} />
          </button>
        )}
        <button ref={more} type="button" className="icon dots" aria-label={`More for ${chat.title}`} aria-haspopup="menu" onClick={showMenu}>
          <Icon name="more_horiz" />
        </button>
      </div>
      {isUnfolded && <BranchesBelow chatId={chatId} title={chat.title} branches={branches} />}
    </>
  );
});

const NO_BRANCHES: BranchesNow = { rows: [], separateFrom: null };

const Pulls = ({ pulls }: { pulls: (Pull | undefined)[] }) => {
  const text = pullsShort(pulls);
  return (
    text && (
      <span className="pl">
        <Icon name="merge" />
        {text}
      </span>
    )
  );
};

/** All that a chat has, in one line. */
const BranchLine = ({ rows }: { rows: BranchRow[] }) => (
  <span className="line">
    {rows.some((row) => isTrouble(mainOf(row))) ? <Icon name="error" className="trouble" /> : <Icon name="call_split" />}
    {rows.length > 1 ? <span className="many">{rows.length} branches</span> : <BranchName name={rows[0]!.name} />}
    <Pulls pulls={rows.flatMap(({ all }) => all.map(({ pull }) => pull))} />
  </span>
);

/** Of the open chat, each branch. A click only shows it in the panel. */
function BranchesBelow({ chatId, title, branches: { rows, separateFrom } }: { chatId: string; title: string; branches: BranchesNow }) {
  const { shown, more, isAllFinished } = shownInList(rows);
  return (
    <div className="branchesof" role="group" aria-label={`Branches of ${title}`}>
      {separateFrom && (
        <button type="button" className="item sub is-now" onClick={() => openBranches(chatId)}>
          <Icon name="check_circle" filled className="nowmark" />
          <span className="t">
            <span className="many">New branch, from {separateFrom}</span>
            <span className="line">
              <em>Goes on here</em>
            </span>
          </span>
        </button>
      )}
      {shown.map((row) => (
        <BranchItem key={row.name} row={row} onOpen={() => openBranches(chatId, row.name)} />
      ))}
      {more > 0 && (
        <button type="button" className="item sub rest" onClick={() => openBranches(chatId)}>
          {more} more{isAllFinished && ', finished'}
        </button>
      )}
    </div>
  );
}

function BranchItem({ row: { name, all, isCurrent, isFinished }, row, onOpen }: { row: BranchRow; onOpen: () => void }) {
  const main = mainOf(row);
  const isWrong = isTrouble(main);
  const pulls = all.map(({ pull }) => pull);
  // What its pull request became says enough, and is shorter.
  const said = isFinished && main.pull ? null : mostAbout(main);
  return (
    <button type="button" className={cx('item sub', isCurrent && 'is-now')} aria-label={[visible(name), isCurrent && 'goes on here', said ?? pullsShort(pulls)].filter(Boolean).join(', ')} onClick={onOpen}>
      <Icon name={isWrong ? 'error' : isCurrent ? 'check_circle' : 'call_split'} filled={isCurrent && !isWrong} className={isWrong ? 'trouble' : isCurrent ? 'nowmark' : undefined} />
      <span className="t">
        <BranchName name={name} />
        <span className="line">
          {isCurrent && !said && <em>Goes on here</em>}
          {said ? <span className="many">{said}</span> : <Pulls pulls={pulls} />}
        </span>
      </span>
    </button>
  );
}

/** The title as a text box. Enter or leaving it saves, Escape does not. After a key, the focus is on the chat again. */
function Rename({ chat }: { chat: Chat }) {
  const [title, setTitle] = useState(chat.title);
  const isDone = useRef(false);

  const finish = async (isSaved: boolean, isByKey = true) => {
    if (isDone.current) return;
    isDone.current = true;
    renaming.set(null);
    if (isByKey) {
      drawNow();
      document.querySelector<HTMLElement>(`#side [data-chat="${chat.id}"]`)?.focus();
    }
    if (!isSaved || !title.trim() || title.trim() === chat.title) return;
    try {
      await request('updateChat', { chatId: chat.id, title });
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void finish(true);
  };

  return (
    <form onSubmit={submit}>
      <input
        className="input rename"
        aria-label="Title of this chat"
        autoFocus
        value={title}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={() => void finish(true, false)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          void finish(false);
        }}
      />
    </form>
  );
}
