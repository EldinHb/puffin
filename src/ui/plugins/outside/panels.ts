import { ProblemError, type PanelEvent, type PanelMethod, type PanelParams, type PanelResult, type Plugin, type PluginAsk } from '../../../protocol/index.ts';
import { engineState, onPluginNotice } from '../../client.ts';
import { openNewChat } from '../../chat/actions.ts';
import { addFromPlugin } from '../../chat/drafts.ts';
import { tellOfPlugin } from '../../shell/notices.ts';
import { showSnack } from '../../shell/state.ts';
import { passOn, takeKeys } from '../view-keys.ts';

// The panels of plugins from outside. Like the pages of the browser they live in the app, or from another device in frames of the page; here is what they say.

export async function askPanel<M extends PanelMethod>(method: M, params: PanelParams<M>): Promise<PanelResult<M>> {
  const reply = await window.puffin.panel(method, params);
  if (reply.ok) return reply.value;
  throw new ProblemError(reply.problem.code, reply.problem.message, reply.problem.fix);
}

/** For what cannot fail in a way that the user has to know, such as when the panel is just gone. */
export const tellPanel = <M extends PanelMethod>(method: M, params: PanelParams<M>) => void askPanel(method, params).catch(() => {});

/** Where a notification of a panel leads: a tab or a category of its plugin. */
export interface PanelPlace {
  pluginId: string;
  tabId: string;
  about: string;
}

export interface Shown {
  opens: PanelPlace | null;
  /** Where it is in the window. */
  element: HTMLElement;
  ended: (event: Extract<PanelEvent, { type: 'ended' }>) => void;
}

/** The panels that are open, by the id that the app gave them. */
export const shown = new Map<string, Shown>();

/** Whether a panel in this part of the window waits for an answer. */
export const asksIn = (place: HTMLElement | null, asks: PluginAsk[]) => asks.some(({ panelId, state }) => state === 'asks' && !!place?.contains(shown.get(panelId)?.element ?? null));

export const nameOfPlugin = (pluginId: string) => engineState().plugins.find(({ id }) => id === pluginId)?.manifest.name ?? 'A plugin';

/** In the reply box of the chat, or of a new one. It never sends anything. */
function putInDraft(name: string, chatId: string | null, text: string) {
  const chat = chatId === null ? undefined : engineState().chats.get(chatId)?.chat;
  addFromPlugin(chat ? chat.id : openNewChat().id, text, name);
  showSnack(chat ? `${name} put text in your message in “${chat.title}”` : `${name} put text in a new message`);
}

/** For a browser that only lets a click in our own page write to the clipboard. */
function offerCopy(name: string, text: string) {
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => showSnack(`Copied by ${name}`),
      () => showSnack('This browser did not let Puffin copy it.'),
    );
  showSnack(`${name} wants to copy text`, { name: 'Copy', label: 'Copy', run: copy });
}

/** Once, before the panes are drawn. `placeOf` says where a notification of code without a screen leads. */
export function followPanels(placeOf: (plugin: Plugin) => PanelPlace | null) {
  onPluginNotice(({ pluginId, text }) => {
    const plugin = engineState().plugins.find(({ id }) => id === pluginId);
    if (plugin) tellOfPlugin(plugin.manifest.name, placeOf(plugin), text);
  });
  takeKeys((taken) => tellPanel('keys', { taken }));
  window.puffin.onPanel((event) => {
    const one = shown.get(event.panelId);
    switch (event.type) {
      case 'focused':
      case 'key':
        return passOn(one?.element, event);
      case 'ended':
        return one?.ended(event);
      case 'draft':
        return putInDraft(nameOfPlugin(event.pluginId), event.chatId, event.text);
      case 'notice':
        return tellOfPlugin(nameOfPlugin(event.pluginId), one?.opens ?? null, event.text);
      case 'copied':
        return showSnack(`Copied by ${nameOfPlugin(event.pluginId)}`);
      case 'to-copy':
        return offerCopy(nameOfPlugin(event.pluginId), event.text);
    }
  });
}
