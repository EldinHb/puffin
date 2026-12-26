import type { ClientState, Plugin, Prompt, Result } from '../../protocol/index.ts';
import { engineState, request } from '../client.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { createStore } from '../lib/store.ts';
import { activeTab, type Tab } from '../panes/workspace.ts';
import { newTabOf, openNewChat } from './actions.ts';
import { addFromPlugin, choices, drafts, lastChoice, resolve, setDraft } from './drafts.ts';

// Texts to use again: prompts of the user, and what an agent can do by name. They go in the reply box,
// and the user sends them.

export type AgentCommand = Result<'agentCommands'>['commands'][number];

/** The agent and the project of the chat that a text goes to: the one in view, or else a new one. */
export function placeOfText(state: Pick<ClientState, 'chats' | 'projects' | 'agents'> = engineState()): { agentId: string | null; projectId: string | null } {
  const tab = activeTab();
  const chat = tab.kind === 'chat' && tab.about !== null ? state.chats.get(tab.about)?.chat : undefined;
  if (chat) return chat;
  const newTab = tab.kind === 'chat' ? tab : newTabOf();
  const { agent, project } = resolve(state, (newTab && choices.get()[newTab.id]) ?? lastChoice.get());
  return { agentId: agent?.id ?? null, projectId: project?.id ?? null };
}

export const promptsFor = (prompts: Prompt[], projectId: string | null) => prompts.filter((one) => one.projectId === null || one.projectId === projectId);

export interface PluginPrompt {
  id: string;
  name: string;
  text: string;
  plugin: string;
}

/** Those that plugins bring. The user cannot change them, only the message that comes of them. */
export const promptsOfPlugins = (plugins: Plugin[]): PluginPrompt[] =>
  plugins.flatMap(({ id, isOn, outside, manifest: { name: plugin, agent } }) => (isOn && !outside?.problem ? (agent?.prompts ?? []).map((one) => ({ ...one, id: `${id}.${one.id}`, plugin })) : []));

/** Goes to the reply box of this tab, with the cursor at the end. */
export function writeOn(tab: Tab) {
  drawNow();
  focusInside(tab.id);
  const box = panelElement(tab.id)?.querySelector('textarea');
  box?.setSelectionRange(box.value.length, box.value.length);
  if (box) box.scrollTop = box.scrollHeight;
}

const replyTab = () => (activeTab().kind === 'chat' ? activeTab() : openNewChat());

/** After what is there already. */
export function writePrompt({ text }: Pick<Prompt, 'text'>) {
  const tab = replyTab();
  const key = tab.about ?? tab.id;
  const draft = drafts.get()[key]?.trimEnd();
  setDraft(key, draft ? `${draft}\n\n${text}` : text);
  writeOn(tab);
}

/** The same, and the message says that this part is not of the user. */
export function writePluginPrompt({ text, plugin }: PluginPrompt) {
  const tab = replyTab();
  addFromPlugin(tab.about ?? tab.id, text, plugin);
  writeOn(tab);
}

/** In front of what is there already, because an agent only knows it at the start of a message. */
export function writeCommand({ text }: AgentCommand) {
  const tab = replyTab();
  const key = tab.about ?? tab.id;
  setDraft(key, `${text} ${drafts.get()[key]?.trimStart() ?? ''}`);
  writeOn(tab);
}

const LOOK_AGAIN_AFTER = 60_000;
const lookedAt = new Map<string, number>();

/** What agents can do by name, by `commandsKey`. */
export const agentCommands = createStore<Record<string, AgentCommand[]>>({});

export const commandsKey = (agentId: string | null, projectId: string | null) => `${agentId}/${projectId}`;

/** Asks the agent, which starts a program for it, so not each time. */
export async function lookForCommands(agentId: string | null, projectId: string | null) {
  const key = commandsKey(agentId, projectId);
  if (!agentId || !projectId || Date.now() - (lookedAt.get(key) ?? 0) < LOOK_AGAIN_AFTER) return;
  lookedAt.set(key, Date.now());
  try {
    const { commands } = await request('agentCommands', { agentId, projectId });
    agentCommands.set((now) => ({ ...now, [key]: commands }));
  } catch {
    lookedAt.delete(key); // The palette has the rest. The next time that it opens, this is asked again.
  }
}
