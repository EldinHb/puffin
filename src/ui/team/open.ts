import { chatOf, type ClientState } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { openTab } from '../panes/workspace.ts';

// Tabs about a team: what its agents write to each other ("agents", about a chat), and one task
// ("task", about "<chat>/<task>").

export const openAgents = (chatId: string) => focusInside(openTab('agents', chatId, { isBeside: true }).id);
export const openTask = (chatId: string, taskId: string) => focusInside(openTab('task', `${chatId}/${taskId}`, { isBeside: true }).id);

export function taskOf(about: string | null, state: ClientState = engineState()) {
  const [chatId, taskId] = (about ?? '').split('/') as [string, string | undefined];
  const lead = state.chats.get(chatId);
  const task = lead?.team?.tasks.find(({ id }) => id === taskId);
  return lead && task ? { lead, task, worker: chatOf(state, task.workerId) } : undefined;
}
