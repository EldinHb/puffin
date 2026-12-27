import { memo, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { chatStatus, needsYou, resultStatus, toProblem, type Chat, type NeedsYouItem } from '../../protocol/index.ts';
import { hasResultProblem } from '../chat/results.ts';
import { goToAsk, newChat, openChat, removeChat } from '../chat/actions.ts';
import { howMany, programCount } from '../chat/programs.ts';
import { withoutOldRuns } from '../chat/runs.ts';
import { request, useEngine } from '../client.ts';
import { chatCommands, projectCommands, run } from '../commands/commands.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { drawNow, focusInside } from '../lib/focus.ts';
import { ownProjects, placed, placeOf } from '../lib/places.ts';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { activeTab } from '../panes/workspace.ts';
import { pluginsOn } from '../plugins/registry.ts';
import { wordsFor } from '../studio/studio.ts';
import { openMenu, renaming, showSnack, side, sideHeld, toggleProject } from './state.ts';
import { SideScroll, useIsShown } from './Sidebar.tsx';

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
        <NeedsYou />
        {pluginsOn({ plugins }).map(({ id, half: { InChats } }) => InChats && <InChats key={id} />)}
        {projects.map((project) => (
          <ProjectChats key={project.id} id={project.id} name={project.name} place={placeOf(project, placed(projects, repositories))} />
        ))}
        {!projects.length && <p className="dim pad">Your chats show up here.</p>}
      </SideScroll>
    </>
  );
}

const ASK_ICONS: Record<Exclude<NeedsYouItem['kind'], 'result'>, IconName> = { question: 'help', approval: 'shield', plan: 'checklist', limit: 'pause_circle', repository: 'folder', 'pull-request': 'arrow_upward', review: 'checklist', watch: 'error', team: 'checklist' };
const iconOf = (item: NeedsYouItem) => (item.kind !== 'result' ? ASK_ICONS[item.kind] : resultStatus(item).icon === 'problem' ? 'error' : 'check_circle');

/** Everything that waits for you. Answers are given in the chat; a row only takes you there. */
function NeedsYou() {
  const chats = useEngine((state) => state.chats);
  const now = useMemo(() => needsYou({ chats }), [chats]);
  const isHeld = useStore(sideHeld);
  const [waiting, setWaiting] = useState(now);
  if (!isHeld && waiting !== now) setWaiting(now);
  if (!waiting.length) return null;
  return (
    <section className="needs" aria-label="Needs you">
      <h3>Needs you</h3>
      {waiting.map(({ chat, item }) => (
        <button key={item.id} type="button" className="item" onClick={() => goToAsk(chat.id, item.id)}>
          <Icon name={iconOf(item)} />
          <span className="t">
            <b>{wordsFor(chat.id, nameOf(item))}</b>
            <small>{chat.title}</small>
          </span>
        </button>
      ))}
    </section>
  );
}

function nameOf(item: NeedsYouItem): string {
  if (item.kind === 'limit') return 'Stopped at its limit';
  if (item.kind === 'result') return resultStatus(item).text;
  if (item.kind === 'repository') return 'Asks for a repository';
  if (item.kind === 'team') return item.isMore ? 'Asks for more workers' : 'Proposes a team';
  if (item.kind === 'plan') return 'A plan is ready';
  if (item.kind === 'pull-request') return 'Pull request to open';
  if (item.kind === 'review') return 'Review to post';
  if (item.kind === 'watch') return item.why === 'stranger' ? 'A comment to look at' : 'Stopped watching';
  return item.kind === 'question' ? item.question : `Approve: ${item.title}`;
}

/** `place` tells it apart from another folder with the same name. */
function ProjectChats({ id, name, place }: { id: string; name: string; place: string | null }) {
  const chats = useEngine((state) => state.chats);
  const isOpen = useStore(side, ({ shut }) => !shut.includes(id));
  // The ids as one text, so that streaming does not draw the list again.
  const ids = useMemo(
    () =>
      withoutOldRuns([...chats.values()].filter(({ chat }) => chat.projectId === id))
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

export const ChatRow = memo(function ChatRow({ chatId }: { chatId: string }) {
  const chat = useEngine((state) => state.chats.get(chatId)?.chat);
  const status = useEngine((state) => {
    const now = state.chats.get(chatId);
    return now && chatStatus(now).text;
  });
  const state = useEngine((state) => {
    const now = state.chats.get(chatId);
    return now && chatStatus(now).state;
  });
  const hasProblem = useEngine((state) => hasResultProblem(state.chats.get(chatId)));
  const running = useEngine((state) => {
    const now = state.chats.get(chatId);
    return now ? programCount(now) : 0;
  });
  const isShown = useIsShown('chat', chatId);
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
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'F2') renaming.set(chatId);
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const next = (row.current!.parentElement!.nextElementSibling ?? row.current!.parentElement!.previousElementSibling)?.querySelector('button');
      void removeChat(chatId, () => next?.focus());
    }
  };
  // Done says nothing, and what needs you is at the top of the list already. A team that got stuck asks nothing there.
  const isStuck = chat.team?.state === 'stopped' && chat.team.problem !== null;
  const isQuiet = state === 'done' || state === 'new' || (state === 'needs-you' && !isStuck);

  const about = [hasProblem && status, running > 0 && howMany(running)].filter(Boolean).join('. ') || undefined;

  return (
    <div
      className="chatrow"
      onContextMenu={(event) => {
        event.preventDefault();
        showMenu();
      }}
    >
      <button ref={row} type="button" data-chat={chatId} data-tip={about} aria-description={about} className={cx('item', isShown && 'cur')} aria-current={isShown || undefined} onClick={() => openChat(chatId)} onKeyDown={onKeyDown}>
        <span className="t">{chat.title}</span>
        {running > 0 && <Icon name="terminal" className="running" />}
        {hasProblem && <Icon name="error" className="problem" />}
        {!isQuiet && <small className={cx(state === 'working' && 'working')}>{status}</small>}
      </button>
      <button ref={more} type="button" className="icon" aria-label={`More for ${chat.title}`} aria-haspopup="menu" onClick={showMenu}>
        <Icon name="more_horiz" />
      </button>
    </div>
  );
});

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
