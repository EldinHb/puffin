import type { Waiting } from '../../protocol/index.ts';
import { goToAsk, openChat } from '../chat/actions.ts';
import { engineState } from '../client.ts';
import { focusInside } from '../lib/focus.ts';
import { openTab } from '../panes/workspace.ts';
import { nameIn } from '../plugins/registry.ts';

/** The tab of a plugin that this is about. */
const tabOf = ({ wait }: Waiting) => engineState().plugins.find(({ id }) => id === wait?.pluginId)?.manifest.tabs.find(({ id }) => id === wait?.opens?.tabId);

/** What the button to the place itself says. Null when it has no place in Puffin. */
export function placeButton(one: Waiting): string | null {
  if (one.chatId) return engineState().chats.has(one.chatId) ? 'Open the chat' : null;
  const tab = tabOf(one);
  return tab ? `Open the ${tab.name.toLowerCase()}` : null;
}

export function openPlace({ chatId, item, wait }: Waiting) {
  if (chatId && item && item.kind !== 'result') goToAsk(chatId, item.id);
  else if (chatId) focusInside(openChat(chatId).id);
  else if (wait?.opens) focusInside(openTab(nameIn(wait.pluginId, wait.opens.tabId), wait.opens.about).id);
}
