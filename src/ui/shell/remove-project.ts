import { KEEP_WITH_PROJECT, toProblem } from '../../protocol/index.ts';
import { openChat } from '../chat/actions.ts';
import { awayUntil } from '../chat/kept-files.ts';
import { engineState, request } from '../client.ts';
import { findTab } from '../panes/workspace.ts';
import { leavingProject, showSnack } from './state.ts';

/** Takes a project out of Puffin at once, unless something in it still goes on: then the user is asked first. `leave` moves the focus once it goes. */
export async function removeProject(projectId: string, leave = () => {}) {
  const project = engineState().projects.find(({ id }) => id === projectId);
  if (!project) return;
  try {
    const { goesOn, stops } = await request('lookAtProject', { projectId });
    if (goesOn.length) leavingProject.set({ projectId, name: project.name, goesOn, stops, leave });
    else await removeProjectNow(projectId, leave);
  } catch (error) {
    showSnack(toProblem(error).message);
  }
}

/** Offers to bring it back, with the chats that were open. */
export async function removeProjectNow(projectId: string, leave: () => void) {
  const { projects, chats } = engineState();
  const name = projects.find(({ id }) => id === projectId)?.name ?? '';
  const chatIds = [...chats.values()].flatMap(({ chat }) => (chat.projectId === projectId ? [chat.id] : []));
  const open = chatIds.filter((chatId) => findTab('chat', chatId));
  try {
    await request('removeProject', { projectId });
  } catch (error) {
    showSnack(toProblem(error).message);
    return;
  }
  const until = Date.now() + KEEP_WITH_PROJECT;
  awayUntil.set((now) => ({ ...now, ...Object.fromEntries(chatIds.map((chatId) => [chatId, until])) }));
  leave();
  const bringBack = async () => {
    try {
      await request('restoreProject', { projectId });
      open.forEach((chatId) => openChat(chatId));
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  showSnack(`${name} is removed. Its folder stays`, { name: `Bring back ${name}`, run: () => void bringBack(), chatIds, projectId });
}
