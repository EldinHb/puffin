import { useEffect, useRef, useState } from 'react';
import { loadChat, useEngine } from '../client.ts';
import { Words } from '../components/Words.tsx';
import { useStore } from '../lib/store.ts';
import { cx } from '../lib/text.ts';
import type { Tab } from '../panes/workspace.ts';
import { memory } from '../shell/state.ts';
import { attempt } from './actions.ts';
import { Composer, ComposerNews, useStart } from './Composer.tsx';
import { Conversation, type ConversationHandle } from './Conversation.tsx';

/** A chat. When a new one starts, this same element goes on as the running chat, message box and all. */
export function ChatTab({ tab }: { tab: Tab }) {
  const chat = useEngine((state) => (tab.about ? state.chats.get(tab.about) : undefined));
  const conversation = useRef<ConversationHandle>(null);
  const isNew = tab.about === null;
  const [beganHere] = useState(isNew);

  const needsLoading = chat !== undefined && !chat.loaded;
  useEffect(() => {
    if (tab.about && needsLoading) void attempt(tab.about, () => loadChat(tab.about!));
  }, [tab.about, needsLoading]);

  return (
    <div className={cx('chat', isNew && 'new')}>
      {isNew ? (
        <h1 key="top">What should we work on?</h1>
      ) : chat?.loaded ? (
        <Conversation key={tab.about} chat={chat} isAllNew={beganHere} ref={conversation} />
      ) : (
        <div key="top" className="scroll" />
      )}
      <div key="foot" className="foot">
        {!isNew && <ComposerNews key="news" tabId={tab.id} chat={chat} />}
        <Composer key="composer" tabId={tab.id} chat={chat} onSend={() => conversation.current?.toEnd()} />
        {isNew && <ComposerNews key="news" tabId={tab.id} chat={undefined} />}
      </div>
      {isNew && <Hint tabId={tab.id} />}
    </div>
  );
}

/** One quiet line below a new chat. */
function Hint({ tabId }: { tabId: string }) {
  const { project, agent, modeId } = useStart(tabId);
  const mode = agent?.modes.find(({ id }) => id === modeId);
  const isFirst = useEngine((state) => state.chats.size === 0);
  const usedPalette = useStore(memory, ({ usedPalette }) => usedPalette);
  const repositories = useEngine((state) => state.repositories);
  const first = repositories.find(({ id }) => id === project?.repositories[0]!.repositoryId);
  if (first?.trustedAt === null) return null; // The question about the folder is enough to read.
  const noCheckpoints = first?.noCheckpoints;
  const hint = noCheckpoints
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
