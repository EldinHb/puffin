import { useEffect, useRef, useState } from 'react';
import { loadChat, useEngine } from '../client.ts';
import { Words } from '../components/Words.tsx';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import { WatchFoot } from '../plugins/git/WatchPanel.tsx';
import { useStandIn } from '../plugins/outside/stand-ins.ts';
import { StandInPanel } from '../plugins/outside/StandInPanel.tsx';
import { isTabInView, workspace, type Tab } from '../panes/workspace.ts';
import { memory } from '../shell/state.ts';
import { Examples } from '../studio/Examples.tsx';
import { Asks } from './Asks.tsx';
import { BranchList } from './BranchList.tsx';
import { choices } from './drafts.ts';
import { Stands } from './Stands.tsx';
import { attempt, warned, warningOf } from './actions.ts';
import { Composer, ComposerNews, useStart } from './Composer.tsx';
import { DropPlace, useFileDrop } from './Files.tsx';
import { Conversation, type ConversationHandle } from './Conversation.tsx';

/** A chat. When a new one starts, this same element goes on as the running chat, message box and all. */
export function ChatTab({ tab }: { tab: Tab }) {
  const chat = useEngine((state) => (tab.about ? state.chats.get(tab.about) : undefined));
  const conversation = useRef<ConversationHandle>(null);
  const isNew = tab.about === null;
  const [beganHere] = useState(isNew);
  const studio = useStore(choices, (all) => (isNew ? all[tab.id]?.studio : null)) ?? null;

  const needsLoading = chat !== undefined && !chat.loaded;
  const isOnline = useEngine(({ connection }) => connection === 'online');
  // Again when the connection is back, for a chat that was opened without one.
  useEffect(() => {
    if (tab.about && needsLoading) void attempt(tab.about, () => loadChat(tab.about!));
  }, [tab.about, needsLoading, isOnline]);

  const [toEnd] = useState(() => () => conversation.current?.toEnd());

  const drop = useFileDrop(tab.id, tab.about ?? tab.id, !chat?.chat.byItself);

  return (
    <div className={cx('chat', isNew && 'new')} {...drop.target}>
      {drop.isOver && <DropPlace key="drop" />}
      {isNew ? (
        <StartTop key="start" tabId={tab.id} isPlugin={studio !== null} />
      ) : chat?.loaded ? (
        <Conversation key={tab.about} chat={chat} isAllNew={beganHere} ref={conversation} />
      ) : (
        <div key="top" className="scroll" />
      )}
      <div key="foot" className="foot">
        {!isNew && <ComposerNews key="news" tabId={tab.id} chat={chat} />}
        {chat?.loaded && !chat.chat.byItself && <Asks key="asks" tabId={tab.id} chat={chat} />}
        {chat?.loaded && !chat.chat.byItself && <Stands key="stands" tabId={tab.id} chatId={chat.chat.id} toEnd={toEnd} />}
        {chat?.chat.byItself ? <WatchFoot key="watch" chatId={chat.chat.id} /> : <Composer key="composer" tabId={tab.id} chat={chat} onSend={toEnd} />}
        {chat?.loaded && !chat.chat.byItself && <BranchList key="branches" tabId={tab.id} chat={chat} />}
        {isNew && <ComposerNews key="news" tabId={tab.id} chat={undefined} />}
      </div>
      {studio && <Examples tabId={tab.id} />}
      {isNew && <Hint tabId={tab.id} />}
    </div>
  );
}

/** Above the message box of a new chat. A plugin can have this place; the box itself is always Puffin's. */
function StartTop({ tabId, isPlugin }: { tabId: string; isPlugin: boolean }) {
  const standIn = useStandIn('start');
  const isInView = useStore(workspace, () => isTabInView(tabId));
  const { project } = useStart(tabId);
  if (isPlugin) return <h1>{project ? 'What should be different?' : 'What should the plugin do?'}</h1>;
  if (!standIn) return <h1>What should we work on?</h1>;
  return (
    <div className="startpanel">
      <StandInPanel standIn={standIn} origin={{ projectId: project?.id ?? null, chatId: null }} isInView={isInView} isBeside />
    </div>
  );
}

/** One quiet line below a new chat. */
function Hint({ tabId }: { tabId: string }) {
  const isPlugin = useStore(choices, (all) => Boolean(all[tabId]?.studio));
  const { project, agent, modeId, repositories: own } = useStart(tabId);
  const mode = agent?.modes.find(({ id }) => id === modeId);
  const isFirst = useEngine((state) => state.chats.size === 0);
  const usedPalette = useStore(memory, ({ usedPalette }) => usedPalette);
  const repositories = useEngine((state) => state.repositories);
  const isRead = useStore(warned, (all) => !agent?.warnings.length || all.includes(warningOf(agent)));
  const first = repositories.find(({ id }) => id === own[0]?.repositoryId);
  if (repositories.some(({ id, trustedAt }) => trustedAt === null && own.some(({ repositoryId }) => repositoryId === id))) return null; // The question about the folder is enough to read.
  const noCheckpoints = first?.noCheckpoints;
  const hint = agent && !isRead
    ? agent.warnings.join(' ')
    : isPlugin
    ? 'You see it take shape next to the chat. It is not installed until you say so.'
    : noCheckpoints
    ? [noCheckpoints.message, noCheckpoints.fix].filter(Boolean).join(' ')
    : !project
      ? 'Choose the folder you want to work in.'
      : mode && (isFirst || mode.kind === 'full')
        ? `${mode.name}: ${mode.description}`
        : usedPalette
          ? ''
          : 'Command K finds chats and commands.';
  return <p className="dim"><Words text={hint} /></p>;
}
