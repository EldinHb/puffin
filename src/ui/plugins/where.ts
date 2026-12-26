import { useMemo } from 'react';
import type { Chat, ClientState, Place, Project } from '../../protocol/index.ts';
import { lastChoice } from '../chat/drafts.ts';
import { engineState, useEngine } from '../client.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { useStore } from '../lib/store.ts';

// Which files the lists in the sidebar show: of which project, and of the user's own folder or of the
// copy of one chat. Only the user changes it. Opening a chat never does.

interface Choice {
  /** Null for the last project that was used. */
  projectId: string | null;
  /** The chat whose copy is shown. Null for the user's own folder. */
  chatId: string | null;
}

const text = (one: unknown) => (typeof one === 'string' ? one : null);

const choice = savedStore<Choice>('where', { projectId: null, chatId: null }, (saved) => (isRecord(saved) ? { projectId: text(saved.projectId), chatId: text(saved.chatId) } : null));

export const lookAtProject = (projectId: string) => choice.set({ projectId, chatId: null });
export const lookAtCopy = (chatId: string | null) => choice.set((now) => ({ projectId: whereNow().project?.id ?? now.projectId, chatId }));

/** Null for a chat that has none: before its first turn, and when it works in the folder itself. */
export const copiesOf = (chat: Chat | undefined): Place[] =>
  !chat || chat.worksInFolder ? [] : chat.repositories.flatMap(({ repositoryId, worktree }) => (worktree ? [{ kind: 'copy', chatId: chat.id, repositoryId }] : []));

export interface Where {
  project: Project | null;
  /** Set when its copy is shown. */
  chat: Chat | null;
  places: Place[];
}

function whereOf({ projects, chats }: Pick<ClientState, 'projects' | 'chats'>, { projectId, chatId }: Choice, last: string | null): Where {
  const project = projects.find(({ id }) => id === projectId) ?? projects.find(({ id }) => id === last) ?? projects.findLast(({ studio }) => !studio) ?? null;
  const chat = chats.get(chatId ?? '')?.chat;
  const copies = chat?.projectId === project?.id ? copiesOf(chat) : [];
  if (chat && copies.length) return { project, chat, places: copies };
  return { project, chat: null, places: (project?.repositories ?? []).map(({ repositoryId }) => ({ kind: 'own', repositoryId })) };
}

/** Hears each time that it can be another one, except for what the engine says. */
export function followWhere(listener: () => void) {
  choice.subscribe(listener);
  lastChoice.subscribe(listener);
}

export const whereNow = () => whereOf(engineState(), choice.get(), lastChoice.get().projectId);

export function useWhere(): Where {
  const projects = useEngine((state) => state.projects);
  const now = useStore(choice);
  const last = useStore(lastChoice, ({ projectId }) => projectId);
  // Not all chats, or this would draw again for each word that an agent writes.
  const chat = useEngine((state) => state.chats.get(now.chatId ?? '')?.chat);
  return useMemo(() => whereOf({ projects, chats: new Map(chat && [[chat.id, { chat, loaded: false, turns: [], items: [] }]]) }, now, last), [projects, now, last, chat]);
}

export const placeName = (place: Place, state: Pick<ClientState, 'chats'> = engineState()) =>
  place.kind === 'own' ? 'Your folder' : `Copy of “${state.chats.get(place.chatId)?.chat.title ?? 'a chat that is gone'}”`;

export const samePlace = (one: Place, other: Place) => one.kind === other.kind && one.repositoryId === other.repositoryId && (one.kind === 'own' || one.chatId === (other as typeof one).chatId);

/** As one text, for tabs and keys. */
export const placeKey = (place: Place) => (place.kind === 'own' ? `own/${place.repositoryId}` : `copy/${place.chatId}/${place.repositoryId}`);

/** The place and the rest of a text that begins with a place key. */
export function readPlace(about: string): { place: Place; path: string } | null {
  const [kind, first, ...rest] = about.split('/');
  if (kind === 'own' && first) return { place: { kind, repositoryId: first }, path: rest.join('/') };
  const [repositoryId, ...path] = rest;
  return kind === 'copy' && first && repositoryId ? { place: { kind, chatId: first, repositoryId }, path: path.join('/') } : null;
}

/** False when the chat or the repository is not there any more. */
export const isPlaceThere = (place: Place, { repositories, chats }: Pick<ClientState, 'repositories' | 'chats'> = engineState()) =>
  repositories.some(({ id }) => id === place.repositoryId) && (place.kind === 'own' || chats.has(place.chatId));
