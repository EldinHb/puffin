import { chatStatus, type WorkState } from '../../protocol/index.ts';
import { isUntouched } from '../chat/actions.ts';
import { engineState, subscribe } from '../client.ts';
import { close, setBlankTest, workspace } from '../panes/workspace.ts';
import { shown } from '../plugins/outside/panels.ts';
import { wordsFor } from '../studio/studio.ts';
import { kindOf } from '../tabs/kinds.tsx';
import { say } from './state.ts';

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
    if (old && old !== status.state && spokenStates.includes(status.state)) say(`${chat.chat.title}: ${wordsFor(id, status.text)}`);
  }
  before = now;
}

let asked = new Set<string>();

/** Reads out that a panel of this window waits for an answer, also when nothing of it is in view. One of another device is answered there. */
function sayAsks() {
  const open = engineState().pluginAsks.filter(({ panelId, state }) => state === 'asks' && shown.has(panelId));
  for (const { id, pluginName, agentName } of open) if (!asked.has(id)) say(`The plugin ${pluginName} asks to use ${agentName}. Answer it in its panel.`);
  asked = new Set(open.map(({ id }) => id));
}

/** Keeps the window in step with the engine. */
export function followEngine() {
  setBlankTest(isUntouched);
  const follow = () => {
    closeGone();
    sayStatus();
    sayAsks();
  };
  follow();
  subscribe(follow);
}
