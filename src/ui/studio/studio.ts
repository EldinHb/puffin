import type { z } from 'zod';
import { STUDIO, type StudioPreview, type ClientState, type Manifest, type Plugin, type Project } from '../../protocol/index.ts';
import { engineState } from '../client.ts';
import { openChat, openPluginStart } from '../chat/actions.ts';
import { createStore } from '../lib/store.ts';
import { focusInside } from '../lib/focus.ts';
import { openTab } from '../panes/workspace.ts';
import { linkTo, sharedTopic } from '../plugins/link.ts';
import { PREVIEW } from './names.ts';

// Plugin Studio: a chat in which an agent makes a plugin, with a live preview beside it. All of it is an ordinary
// chat in a project of its own; what is special is the start, the preview and "Review and install".

/** What the engine offers under this name to the window, besides what is for the app. */
interface Studio {
  calls: Record<string, never>;
  topics: { preview: { permission: null; params: z.ZodType<{ chatId: string }>; value: z.ZodType<StudioPreview> } };
}

/** What is in the copy of a chat, as far as it can be shown. Again at each saved change. */
export const previews = sharedTopic(linkTo<Studio>(STUDIO), 'preview');

/** What the plugins in the previews call themselves, by chat. An agent can change it. */
export const titles = createStore<Record<string, string>>({});

/** The project in which this chat makes a plugin. Undefined for any other chat. */
export function studioOf(chatId: string | null, { chats, projects }: Pick<ClientState, 'chats' | 'projects'> = engineState()): Project | undefined {
  const projectId = chats.get(chatId ?? '')?.chat.projectId;
  return projects.find(({ id, studio }) => id === projectId && studio);
}

/** The status of a chat in words. A plugin is not accepted but looked at, and then installed. */
export const wordsFor = (chatId: string, text: string) => (text === 'Ready to accept' && studioOf(chatId) ? 'Plugin to look at' : text);

/** The project in which this plugin was made here. */
export const madeIn = ({ id, outside }: Plugin, { projects }: Pick<ClientState, 'projects'> = engineState()) => (outside?.origin.kind === 'folder' ? projects.find(({ studio }) => studio === id) : undefined);

export const openPreview = (chatId: string) => focusInside(openTab(PREVIEW, chatId, { isBeside: true }).id);

/** To the chat about this plugin that was used last, or to a new one. */
export function openMaking(projectId: string) {
  const chats = [...engineState().chats.values()].filter(({ chat }) => chat.projectId === projectId);
  const last = chats.sort((a, b) => b.chat.updatedAt - a.chat.updatedAt)[0]?.chat;
  if (!last) return openPluginStart(null, projectId);
  const { id } = openChat(last.id);
  openTab(PREVIEW, last.id, { isBeside: true });
  focusInside(id);
}

/** One that was made here goes on in its own chat. Another becomes a copy of the user. */
export function changePlugin(plugin: Plugin) {
  const project = madeIn(plugin);
  if (project) openMaking(project.id);
  else openPluginStart(plugin.id);
}

/** Only what came from outside. A part of Puffin itself cannot be changed. */
export const canChange = ({ outside }: Plugin) => outside !== undefined && outside !== null && !outside.removed && !outside.problem;

/** Where the user finds what this plugin brings. */
export function placesOf({ categories, tabs, commands, theme, layout, replaces, blocks, agent }: Manifest): string[] {
  const names = (all: { name: string }[]) => all.map(({ name }) => `“${name}”`).join(', ');
  const inPlus = tabs.filter(({ isInPlus }) => isInPlus);
  return [
    categories.length && `At the side: ${names(categories)}`,
    inPlus.length && `In the + of each pane: ${names(inPlus)}`,
    commands.length && `With Command K: ${names(commands)}`,
    (theme ?? layout) && 'In Settings, Appearance: you choose the look there',
    replaces.length && 'Below on this page: you can put it in the place of a screen',
    blocks.length && `At ${[...new Set(blocks.flatMap(({ kinds }) => kinds))].join(', ')} blocks in answers`,
    agent?.tools.length && 'With your agents: they use it by themselves when it helps',
    agent?.skills.length && 'With your agents: they read it when it helps',
    agent?.prompts.length && `With Command K, as a prompt: ${names(agent.prompts)}`,
  ].filter((one): one is string => Boolean(one));
}

export interface PreviewScreen {
  name: string;
  file: string;
  /** In the sidebar, which is narrow. */
  isAtSide: boolean;
}

/** The panels that can be looked at. */
export function screensOf({ categories, tabs, replaces, name }: Manifest): PreviewScreen[] {
  const all = [
    ...tabs.map((one) => ({ name: one.name, file: one.panel, isAtSide: false })),
    ...categories.map((one) => ({ name: one.name, file: one.panel, isAtSide: true })),
    ...replaces.map((one) => ({ name, file: one.panel, isAtSide: one.screen !== 'start' && one.screen !== 'board' })),
  ];
  return all.flatMap(({ file, ...one }, index) => (file && all.findIndex((other) => other.file === file) === index ? [{ ...one, file }] : []));
}
