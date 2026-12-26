import { chatStatus, type WorkState } from '../../protocol/index.ts';
import { isUntouched } from '../chat/actions.ts';
import { engineState, subscribe } from '../client.ts';
import { close, setBlankTest, workspace } from '../panes/workspace.ts';
import { kindOf } from '../tabs/kinds.tsx';
import { say, showSnack } from './state.ts';

/** Closes tabs of things that are gone, such as a chat that was removed. */
function closeGone() {
  const state = engineState();
  if (state.connection !== 'online') return;
  for (const { id, kind, about } of workspace.get().tabs) if (!kindOf(kind).exists(about, state)) close(id);
}

const spokenStates: WorkState[] = ['needs-you', 'done', 'failed'];
let before = new Map<string, WorkState>();

/** Reads out when an agent is done or needs you. Streamed text is not read out. */
function sayStatus() {
  const now = new Map<string, WorkState>();
  for (const [id, chat] of engineState().chats) {
    const status = chatStatus(chat);
    now.set(id, status.state);
    const old = before.get(id);
    if (old && old !== status.state && spokenStates.includes(status.state)) say(`${chat.chat.title}: ${status.text}`);
  }
  before = now;
}

/** Keeps the window in step with the engine. */
export function followEngine() {
  setBlankTest(isUntouched);
  const follow = () => {
    closeGone();
    sayStatus();
  };
  follow();
  subscribe(follow);
  window.puffin.onPanel((event) => {
    if (event.type === 'copied') showSnack(`Copied by ${engineState().plugins.find(({ id }) => id === event.pluginId)?.manifest.name ?? 'a plugin'}`);
  });
}
