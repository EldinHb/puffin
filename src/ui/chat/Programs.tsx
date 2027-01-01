import { useLayoutEffect, useMemo, useState } from 'react';
import { toProblem, type ChatState } from '../../protocol/index.ts';
import { request } from '../client.ts';
import { Icon } from '../components/Icon.tsx';
import { focusInside } from '../lib/focus.ts';
import { useHeld } from '../lib/held.ts';
import { createStore, useStore } from '../lib/store.ts';
import { OpenHere } from '../remote/OpenHere.tsx';
import { linkProps } from '../shell/links.ts';
import { say, showSnack } from '../shell/state.ts';
import { howMany, programsOf, since, type Running } from './programs.ts';

/** The chats whose list is open. */
const unfolded = createStore<ReadonlySet<string>>(new Set());

/** What the agent left running, above the message box, where it stays in view however long the chat is. Gone with the last one. */
export function Programs({ tabId, chat: { chat, programs, team } }: { tabId: string; chat: ChatState }) {
  const going = useMemo(() => programsOf({ ...(programs && { programs }), ...(team && { team }) }), [programs, team]);
  return going.length ? <Going tabId={tabId} chatId={chat.id} going={going} /> : null;
}

function Going({ tabId, chatId, going }: { tabId: string; chatId: string; going: Running[] }) {
  const { rows, hasEnded, held } = useHeld(going, going, () => focusInside(tabId));
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const isOpen = useStore(unfolded, (all) => all.has(chatId));
  const { ref } = held;
  useLayoutEffect(() => {
    const own = ref.current;
    return () => {
      if (own?.contains(document.activeElement)) queueMicrotask(() => focusInside(tabId)); // Stop was in here.
    };
  }, [ref, tabId]);

  const attempt = async (all: Running[], work: () => Promise<unknown>, said: string) => {
    const ids = all.map((one) => one.id);
    setStopping((now) => new Set([...now, ...ids]));
    try {
      await work();
      say(said);
    } catch (error) {
      const { message, fix } = toProblem(error);
      showSnack([message, fix].filter(Boolean).join(' '));
    }
    setStopping((now) => new Set([...now].filter((one) => !ids.includes(one))));
  };
  const stop = (one: Running) => attempt([one], () => request('stopProgram', { chatId: one.chatId, programId: one.id }), `${one.command} is stopped`);
  const stopAll = () => attempt(going, () => Promise.all([...new Set(going.map(({ chatId }) => chatId))].map((chatId) => request('stopPrograms', { chatId }))), 'All programs are stopped');
  const isMany = rows.length > 1;
  const isShown = !isMany || isOpen;

  return (
    <section className="programs" aria-label="Running programs" {...held}>
      {isMany && (
        <div className="programs-head">
          <button type="button" className="fold" aria-expanded={isOpen} onClick={() => unfolded.set((now) => new Set(isOpen ? [...now].filter((one) => one !== chatId) : [...now, chatId]))}>
            <Icon name="chevron_right" />
            {howMany(going.length)}
          </button>
          {!isOpen && <Ports ports={[...new Set(going.flatMap(({ ports }) => ports))]} />}
          <button type="button" className="text" aria-disabled={going.every((one) => stopping.has(one.id)) || undefined} onClick={(event) => event.currentTarget.ariaDisabled !== 'true' && void stopAll()}>
            Stop all
          </button>
        </div>
      )}
      {isShown && (
        <ul>
          {rows.map((one) => {
            const isOver = hasEnded(one);
            const isStopping = stopping.has(one.id) && !isOver;
            return (
              <li key={one.id} className={isOver ? 'over' : undefined}>
                <Icon name="terminal" />
                <code data-tip={one.command}>{one.command}</code>
                {!isOver && <Ports ports={one.ports} />}
                <small>{isOver ? 'Ended' : isStopping ? 'Stopping' : [one.by, since(one.startedAt)].filter(Boolean).join(', ')}</small>
                <button type="button" className="icon" aria-label={`Stop ${one.command}`} data-tip={isOver ? undefined : 'Stop'} aria-disabled={isOver || isStopping || undefined} onClick={() => !isOver && !isStopping && void stop(one)}>
                  <Icon name="stop" filled />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Ports({ ports }: { ports: number[] }) {
  return (
    <span className="ports">
      {ports.map((port) => (
        <span key={port}>
          <a href={`http://localhost:${port}`} data-tip={`Open http://localhost:${port}`} draggable={false} {...linkProps(`http://localhost:${port}`)}>
            localhost:{port}
          </a>
          <OpenHere address={`http://localhost:${port}`} />
        </span>
      ))}
    </span>
  );
}
