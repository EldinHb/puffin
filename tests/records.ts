import { Chat, needsOf, Project, Repository, Turn, type ClientState } from '../src/protocol/index.ts';

// Records with everything in them. A test gives what it is about.

export const aRepository = (id: string, more: Partial<Repository> = {}): Repository => Repository.parse({ id, name: id, folder: `/${id}`, trustedAt: 1, ...more });

/** With one repository, of the same name. */
export const aProject = (id: string, more: Partial<Project> = {}): Project => Project.parse({ id, name: id, createdAt: 1, repositories: [{ repositoryId: id, access: 'change' }], ...more });

export const aChat = (id: string, projectId: string, more: Partial<Chat> = {}): Chat =>
  Chat.parse({
    id, projectId, title: id, agentId: 'fake', modelId: 'fake-large', effortId: null, createdAt: 1, updatedAt: 1,
    repositories: [{ repositoryId: projectId, access: 'change', worktree: null }], worksInFolder: true, ...more,
  });

export const aTurn = (id: string, chatId: string, more: Partial<Turn> = {}): Turn =>
  Turn.parse({ id, chatId, number: 1, state: 'done', stoppedBy: null, problem: null, startedAt: 1, endedAt: 2, checkpointId: null, ...more });

/** What all chats ask the user, oldest first. */
export const needsYou = ({ chats }: Pick<ClientState, 'chats'>) =>
  [...chats.values()].flatMap((chat) => needsOf(chat).map((item) => ({ chat: chat.chat, item }))).sort((a, b) => a.item.createdAt - b.item.createdAt);
