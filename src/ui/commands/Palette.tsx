import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { ClientState, Project } from '../../protocol/index.ts';
import { openChat } from '../chat/actions.ts';
import { agentCommands, commandsKey, lookForCommands, placeOfText, promptsFor, promptsOfPlugins, writeCommand, writePluginPrompt, writePrompt } from '../chat/prompts.ts';
import { useEngine } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import type { IconName } from '../icons/icons.ts';
import { iconNamed } from '../icons/named.ts';
import { focusInside, showOver } from '../lib/focus.ts';
import { enter } from '../lib/motion.ts';
import { useStore } from '../lib/store.ts';
import { placed, placeOf } from '../lib/places.ts';
import { cx, plural } from '../lib/text.ts';
import { activeTab, openTab } from '../panes/workspace.ts';
import { pluginsOn } from '../plugins/registry.ts';
import { settingsPages } from '../settings/pages.ts';
import { categoriesOf, memory, paletteOpen, remember, showSide, undos } from '../shell/state.ts';
import { allCommands, run } from './commands.ts';
import { nameOf, prefix } from './prefix.ts';
import { pieces, search, type Findable, type Marks } from './match.ts';

// A faster way to things that already have a home. It has no features of its own: every row runs the
// same code as the button, key or sidebar item it stands for.

interface Entry extends Findable {
  icon: IconName;
  kind: string;
  /** The pane key that does the same. */
  key?: string | undefined;
  isNow?: boolean | undefined;
  run: () => void;
}

interface Row {
  found: Entry;
  marks: Marks;
  /** A heading above this row. */
  head?: string | undefined;
}

type Known = Pick<ClientState, 'chats' | 'projects' | 'repositories' | 'plugins' | 'agents' | 'prompts'>;

function entries({ chats, projects, repositories, plugins, agents, prompts }: Known): Entry[] {
  const { agentId, projectId } = placeOfText({ chats, projects, agents });
  return [
    ...allCommands().map((command) => ({
      id: `cmd:${command.id}`,
      title: command.name,
      also: command.also ?? '',
      icon: command.icon,
      key: command.key,
      onlyBy: command.onlyBy,
      cannot: command.cannot,
      isNow: command.isNow,
      kind: 'Command',
      run: () => run(command),
    })),
    ...promptsFor(prompts, projectId).map((prompt) => ({
      id: `prompt:${prompt.id}`,
      title: prompt.name,
      sub: prompt.text,
      icon: 'bookmark' as const,
      kind: 'Prompt',
      run: () => {
        remember(`prompt:${prompt.id}`);
        writePrompt(prompt);
      },
    })),
    ...promptsOfPlugins(plugins).map((prompt) => ({
      id: `prompt:${prompt.id}`,
      title: prompt.name,
      sub: prompt.text,
      icon: 'bookmark' as const,
      kind: `Prompt of ${prompt.plugin}`,
      run: () => {
        remember(`prompt:${prompt.id}`);
        writePluginPrompt(prompt);
      },
    })),
    ...(agentCommands.get()[commandsKey(agentId, projectId)] ?? []).map((command) => ({
      id: `agent:${agentId}:${command.name}`,
      title: command.text,
      sub: command.description,
      icon: 'bolt' as const,
      kind: agents.find(({ id }) => id === agentId)?.name ?? '',
      run: () => {
        remember(`agent:${agentId}:${command.name}`);
        writeCommand(command);
      },
    })),
    // The Inbox is there as a command, with its key.
    ...categoriesOf({ plugins }).filter(({ id }) => id !== 'inbox').map(({ id, name, icon }) => ({
      id: `cat:${id}`,
      title: name,
      icon,
      kind: 'Category',
      run: () => {
        remember(`cat:${id}`);
        showSide(id);
        requestAnimationFrame(() => (document.querySelector<HTMLElement>('#side [data-first]') ?? document.querySelector<HTMLElement>('#side .item, #side button'))?.focus());
      },
    })),
    ...settingsPages(plugins).map(({ id, name, icon, also }) => ({
      id: `settings:${id}`,
      title: name,
      sub: 'Settings',
      also,
      icon,
      kind: 'Setting',
      run: () => {
        remember(`settings:${id}`);
        focusInside(openTab('settings', id).id);
      },
    })),
    ...[...chats.values()]
      .filter(({ chat }) => !chat.forPull)
      .sort((a, b) => b.chat.updatedAt - a.chat.updatedAt)
      .map(({ chat }) => ({
        id: `chat:${chat.id}`,
        title: chat.title,
        sub: nameWithPlace(projects.find((project) => project.id === chat.projectId), placed(projects, repositories)),
        icon: 'forum' as const,
        kind: 'Chat',
        run: () => focusInside(openChat(chat.id).id),
      })),
  ];
}

const nameWithPlace = (project: Project | undefined, all: Parameters<typeof placeOf>[1]) => (project ? [project.name, placeOf(project, all)].filter(Boolean).join(', ') : '');

const SUGGESTED = ['cmd:chat', 'cmd:folder', 'cmd:right', 'cmd:side'];

const NOTHING = 'Nothing found.';

/** What can be done now, or else why the best match cannot. */
function rowsFor(query: string, all: Entry[], recent: string[]): { rows: Row[]; none: string } {
  const found = query.trim() ? search(query, all, recent) : suggestions(all, recent);
  return { rows: found.filter((row) => !row.found.cannot), none: found[0]?.found.cannot || NOTHING };
}

function suggestions(all: Entry[], recent: string[]): Row[] {
  const { kind, about } = activeTab();
  const pick = (ids: string[]) => ids.flatMap((id) => all.find((entry) => entry.id === id && !entry.cannot) ?? []);
  const lately = pick(recent.filter((id) => id !== `${kind}:${about}`))
    .filter(({ onlyBy }) => !onlyBy)
    .slice(0, 6);
  const more = pick(SUGGESTED).filter((entry) => !lately.includes(entry));
  const list = (found: Entry[], head: string) => found.map((one, index) => ({ found: one, marks: [], head: index ? undefined : head }));
  return [...list(lately, 'Recent'), ...list(more, 'Commands')];
}

const FIND_AFTER = 90;
const NOTHING_FOUND: Row[] = [];

/** What plugins find for these words, such as files. It comes a moment later, and stands below the rest. */
function useFound(query: string, plugins: ClientState['plugins']) {
  const text = query.trim();
  const [last, setLast] = useState<{ text: string; rows: Row[] }>({ text: '', rows: NOTHING_FOUND });
  useEffect(() => {
    if (text.length < 2) return;
    let isOld = false;
    const timer = setTimeout(async () => {
      const all = await Promise.all(pluginsOn({ plugins }).map(({ half }) => (half.find ? half.find(text).catch(() => []) : Promise.resolve([]))));
      if (!isOld) setLast({ text, rows: all.flat().sort((a, b) => Number(b.isExact ?? false) - Number(a.isExact ?? false)).map((one) => ({ found: { ...one, icon: iconNamed(one.icon) }, marks: [] })) });
    }, FIND_AFTER);
    return () => {
      isOld = true;
      clearTimeout(timer);
    };
  }, [text, plugins]);
  const isLooking = text.length >= 2 && last.text !== text;
  return useMemo(() => ({ rows: text.length < 2 || isLooking ? NOTHING_FOUND : last.rows, isLooking }), [text, isLooking, last]);
}

export function Palette() {
  const dialog = useRef<HTMLDialogElement>(null);
  const hide = useRef(() => {});
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [glides, setGlides] = useState(false);
  const [place, setPlace] = useState({ top: 0, height: 0 });

  // Work goes on behind the palette, so its list follows; the chosen row stays chosen.
  const chats = useEngine((state) => state.chats);
  const projects = useEngine((state) => state.projects);
  const repositories = useEngine((state) => state.repositories);
  const plugins = useEngine((state) => state.plugins);
  const agents = useEngine((state) => state.agents);
  const prompts = useEngine((state) => state.prompts);
  const ofAgents = useStore(agentCommands);
  const recent = useStore(memory, (now) => now.recent);
  const canUndo = useStore(undos);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the commands read what can be undone, and those of agents are in a store
  const { rows: own, none: whyNone } = useMemo(() => rowsFor(query, entries({ chats, projects, repositories, plugins, agents, prompts }), recent), [query, chats, projects, repositories, plugins, agents, prompts, ofAgents, recent, canUndo]);
  const files = useFound(query, plugins);
  // A command that cannot be done now says why, and Enter must not do something else instead.
  const isRefused = !own.length && whyNone !== NOTHING;
  const rows = useMemo(() => (isRefused ? own : [...own, ...files.rows]), [own, files, isRefused]);
  const none = files.isLooking && !isRefused ? '' : whyNone;
  // Nothing is chosen by itself when the first row is one that a quick Enter must not run.
  const chosen = Math.max(rows[0]?.found.onlyBy ? -1 : 0, rows.findIndex(({ found }) => found.id === chosenId));

  useLayoutEffect(() => {
    hide.current = showOver(dialog.current!);
    enter(dialog.current!, 'quick');
    const { agentId, projectId } = placeOfText();
    void lookForCommands(agentId, projectId);
  }, []);

  const rowId = rows[chosen]?.found.id;
  useLayoutEffect(() => {
    const row = list.current!.querySelector<HTMLElement>('[aria-selected=true]');
    if (!row) return setPlace({ top: 0, height: 0 });
    setPlace({ top: row.offsetTop, height: row.offsetHeight });
    const view = list.current!;
    if (chosen === 0) view.scrollTop = 0;
    else if (row.offsetTop < view.scrollTop) view.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > view.scrollTop + view.clientHeight) view.scrollTop = row.offsetTop + row.offsetHeight - view.clientHeight;
  }, [chosen, rowId, query]);

  const point = (index: number) => {
    setGlides(true);
    setChosenId(rows.at(index % rows.length)?.found.id ?? null);
  };
  const close = () => {
    hide.current();
    paletteOpen.set(false); // Now, and not when the dialog says so later: the next Command K can come first.
  };
  const go = (row: Row | undefined) => {
    if (!row) return;
    close();
    row.found.run();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const to = {
      ArrowDown: chosen + 1,
      ArrowUp: Math.max(chosen, 0) - 1,
      PageDown: Math.min(chosen + 8, rows.length - 1),
      PageUp: Math.max(chosen - 8, 0),
    }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      point(to);
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      go(rows[chosen]);
    } else if (event.key === 'Tab') event.preventDefault();
  };
  // The list can move under a pointer that lies still. That is not pointing.
  const onPointerMove = (event: PointerEvent, index: number) => {
    if ((event.movementX || event.movementY) && index !== chosen) point(index);
  };

  return (
    <dialog
      ref={dialog}
      className="palette finder"
      aria-label="Find anything"
      onKeyDown={onKeyDown}
      onCancel={close}
      onClose={() => paletteOpen.set(false)}
      onClick={(event) => event.target === dialog.current && close()}
    >
      <div className="pal-box">
        <Icon name="search" />
        <input
          role="combobox"
          aria-expanded="true"
          aria-controls="pal-list"
          aria-autocomplete="list"
          aria-activedescendant={chosen in rows ? `pal-${chosen}` : undefined}
          aria-label="Find a chat or command"
          placeholder="Find a chat or command"
          autoComplete="off"
          spellCheck={false}
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setChosenId(null);
            setGlides(false);
          }}
        />
        {/* On a phone it fills the screen, so there is nothing beside it to tap. */}
        <button type="button" className="text cancelfind" onClick={close}>
          Cancel
        </button>
      </div>
      <div className="pal-list" ref={list}>
        {rows.length > 0 && (
          <div className={cx('pal-pill', glides && 'glide')} aria-hidden="true" style={{ height: place.height, transform: `translateY(${place.top}px)` }} />
        )}
        <div id="pal-list" role="listbox" aria-label="Results">
          {rows.map((row, index) => (
            <PaletteRow key={row.found.id} row={row} index={index} isChosen={index === chosen} onPoint={onPointerMove} onGo={go} />
          ))}
        </div>
        {!rows.length && <p className="pal-none">{none}</p>}
      </div>
      <div className="sr" role="status">
        {rows.length ? plural(rows.length, 'result') : none}
      </div>
    </dialog>
  );
}

interface RowProps {
  row: Row;
  index: number;
  isChosen: boolean;
  onPoint: (event: PointerEvent, index: number) => void;
  onGo: (row: Row) => void;
}

function PaletteRow({ row, index, isChosen, onPoint, onGo }: RowProps) {
  const { found, marks, head } = row;
  return (
    <>
      {head && <h3 role="presentation">{head}</h3>}
      <div
        id={`pal-${index}`}
        className="pal-row"
        role="option"
        aria-selected={isChosen}
        onPointerMove={(event) => onPoint(event, index)}
        onClick={() => onGo(row)}
      >
        <Icon name={found.icon} />
        <span className="t">
          <b>{pieces(found.title, marks).map(({ text, isMarked }, at) => (isMarked ? <mark key={at}>{text}</mark> : text))}</b>
          {found.sub && <small>{found.sub}</small>}
        </span>
        <span className="end">
          {found.key ? (
            <>
              <kbd>{nameOf(prefix.get())}</kbd>
              <kbd>{found.key}</kbd>
            </>
          ) : found.isNow ? (
            <>
              Now <Icon name="check" />
            </>
          ) : (
            found.kind
          )}
        </span>
      </div>
    </>
  );
}
