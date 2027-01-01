import { wanted } from './asks.ts';
import { ProblemError, repositoriesOf, toProblem, type Agent, type Attachment, type Pointed, type Problem, type Source, WITH_SPECIALISTS, withSpecialistsOf, type WithSpecialists, type WorkerMode } from '../../protocol/index.ts';
import { engineState, onBack, request, subscribe } from '../client.ts';
import { drawNow, focusInside, panelElement } from '../lib/focus.ts';
import { isTextList } from '../lib/check.ts';
import { flash } from '../lib/motion.ts';
import { isOver } from '../lib/problems.ts';
import { sharedStore } from '../lib/saved.ts';
import { createStore } from '../lib/store.ts';
import { listed } from '../lib/text.ts';
import { activeTab, close, findTab, isTabInView, openQuietly, openTab, putBack, retarget, tabById, workspace, type Tab } from '../panes/workspace.ts';
import { ASKS, startsIn, type TeamMode } from '../team/plan.ts';
import { remember, removal, say, side, showSnack } from '../shell/state.ts';
import { nameFrom, PREVIEW } from '../studio/names.ts';
import { addRest } from './add-files.ts';
import { leaveMerged, whenMoved } from './branches.ts';
import { coming, filesOf, leaving, returnFiles, setFiles, whyGone } from './files.ts';
import { linksOf, returnLinks, setLinks } from './linked.ts';
import { modesFor, type ModeChoice } from './modes.ts';
import { addPoint, points, setPoint } from './pointed.ts';
import { isWorking } from './turns.ts';
import { programCount } from './programs.ts';
import { answerOf, askedIn, beginDraft } from './answers.ts';
import { carryOut, isStarting, putOnItsWay, sending, type Sending } from './sending.ts';
import { addToDraft, choices, choose, drafts, forgetDraft, lastChoice, resolve, setDraft, type Choice, type Start } from './drafts.ts';
import { chooseFolder } from '../shell/folders.ts';

/** What went wrong with the last thing the user asked for, by draft key. Shown at the message box. */
export const problems = createStore<Record<string, Problem | undefined>>({});

export const setProblem = (key: string, problem: Problem | undefined) =>
  problems.set((now) => (now[key] === problem ? now : { ...now, [key]: problem }));
const forget = (isDone: (problem: Problem | undefined) => boolean) =>
  problems.set((now) => (Object.values(now).some(isDone) ? Object.fromEntries(Object.entries(now).filter(([, problem]) => !isDone(problem))) : now));
onBack(() => forget(isOver));

/** Until the first one is found. What there is to say about that one then takes its place. */
const LOOKING = new ProblemError('agent-unavailable', 'Puffin is still looking for agents.', 'Try again in a moment.');
subscribe(() => engineState().agents.length > 0 && forget((problem) => problem === LOOKING.problem));

/** The question whether to trust the folder of this chat, when it is on screen. */
function trustCard(key: string) {
  const tab = tabById(key) ?? findTab('chat', key);
  return tab && panelElement(tab.id)?.querySelector('.trust');
}

/** Does something with the engine for one chat, and shows at its message box what went wrong. */
export async function attempt(key: string, work: () => Promise<unknown>): Promise<boolean> {
  setProblem(key, undefined);
  const wasAsked = Boolean(trustCard(key));
  try {
    await work();
    return true;
  } catch (error) {
    const problem = toProblem(error);
    const card = problem.code === 'not-trusted' && trustCard(key);
    if (card) {
      flash(card);
      card.querySelector<HTMLElement>('button')?.focus();
    }
    // A question that was there already needs no words. A new one does: the folder changed.
    if (!card || !wasAsked) setProblem(key, problem);
    return false;
  }
}

export function openChat(chatId: string) {
  const tab = openTab('chat', chatId);
  remember(`chat:${chatId}`);
  return tab;
}

/** A chat that can still become any chat. One whose first message is on its way cannot. */
const canBegin = (tab: Tab) => tab.kind === 'chat' && tab.about === null && !isStarting(tab.id);
const isNew = (tab: Tab) => canBegin(tab) && !choices.get()[tab.id]?.studio;

/** The tab that a new chat would open in, when it is there already. */
export const newTabOf = () => workspace.get().tabs.find(isNew);

export const openNewChat = () => openTab('chat', null, { isIt: isNew });

/** The start of a plugin: a new one, one like the plugin `from`, or another chat about the one in this project. */
export function openPluginStart(from: string | null = null, projectId: string | null = null) {
  const { id } = openTab('chat', null, { isIt: (tab) => canBegin(tab) && Boolean(choices.get()[tab.id]?.studio) });
  choose(id, { studio: { from }, projectId });
  setLinks(id, []);
  focusInside(id);
}

/** Opens an empty chat, or goes to the one that is open. It starts in the project of the chat in view. */
export function newChat() {
  const from = activeTab();
  const { chats, projects } = engineState();
  const inView = from.kind === 'chat' && from.about ? chats.get(from.about)?.chat.projectId : undefined;
  const projectId = projects.find(({ id, studio }) => id === inView && !studio)?.id;
  const wasOpen = newTabOf() !== undefined;
  const tab = openNewChat();
  if (projectId && !wasOpen) choose(tab.id, { projectId });
  focusInside(tab.id);
}

export const isUntouched = (tab: Tab) => tab.kind === 'chat' && tab.about === null && isEmptyDraft(tab.id);
export const isEmptyDraft = (key: string) => !drafts.get()[key] && !points.get()[key] && !filesOf(key).length && !linksOf(key).length && !isAdding(key);
const isAdding = (key: string) => coming.get().some((one) => one.key === key);

/** Closes the tab of a chat. Text in one that never started would be lost, so that can be undone. */
export function closeChat(tab: Tab) {
  if (tab.about === null && leaving.get().includes(tab.id)) {
    close(tab.id); // The draft stays for `startChat`, which still waits.
    return showSnack('Your message goes as soon as its files are added.');
  }
  const text = tab.about === null ? drafts.get()[tab.id] : undefined;
  const pointed = points.get()[tab.id];
  const files = filesOf(tab.id);
  const sources = linksOf(tab.id);
  const choice = choices.get()[tab.id];
  const adding = coming.get().filter(({ key }) => key === tab.id);
  close(tab.id);
  if (tab.about !== null) return;
  forgetDraft(tab.id);
  if (adding.length) coming.set((now) => now.filter((one) => !adding.includes(one)));
  // One that is being sent goes on, and its chat comes in the sidebar.
  if ((!text && !pointed && !files.length && !sources.length && !adding.length) || isStarting(tab.id)) return;
  showSnack('You closed a message you had not sent.', {
    name: 'Bring back the message you closed',
    run: () => {
      const { id } = putInNewChat({ text: text ?? '', pointed, files, sources }, choice);
      if (adding.length) addRest(id, adding);
      focusInside(id);
    },
  });
}

function putInNewChat({ text, pointed, files, sources }: { text: string; pointed: Pointed | null | undefined; files: Attachment[]; sources: Source[] }, choice: Partial<Choice> | null | undefined) {
  const tab = openNewChat();
  addToDraft(tab.id, text);
  addPoint(tab.id, pointed);
  returnFiles(tab.id, files);
  returnLinks(tab.id, sources);
  if (choice) choose(tab.id, choice);
  return tab;
}

/** The draft of a new chat whose tab is closed, because it was to be sent. */
export const isLost = (key: string) => !tabById(key) && !isStarting(key) && !isEmptyDraft(key);

/** Opens the tab of such a draft again, with what is known about it. Whoever types goes on typing where they are. */
export function bringBack(key: string) {
  const wasInside = panelElement(activeTab().id)?.contains(document.activeElement);
  putBack(key);
  if (wasInside && activeTab().id === key) focusInside(key);
}

/** For a message that waited, because the user can be elsewhere by now. */
export function tellNotSent(key: string) {
  const tab = tabById(key) ?? findTab('chat', key);
  if (tab && isTabInView(tab.id)) return;
  const title = engineState().chats.get(key)?.chat.title;
  showSnack(title ? `A message in “${title}” was not sent. It is still in its box.` : 'A message was not sent. It is in the tab of a new chat.');
}

/** Shows the system's folder dialog and makes the folder a project. Null when the user cancels. */
export async function openFolder(): Promise<string | null> {
  const folder = await chooseFolder();
  return folder && (await request('addProject', { folder })).projectId;
}

/** Draws attention to what is already said at the message box. */
function pointAtProblem(key: string) {
  const tab = tabById(key) ?? findTab('chat', key);
  const notice = tab && panelElement(tab.id)?.querySelector('.notice');
  if (notice) flash(notice);
}

/**
 * Without a connection a message stays in the box, where it can still be changed. On another device, where the connection comes and goes,
 * one that `canWait` goes on its way, and is sent when it is back.
 */
function needConnection(canWait = false) {
  const { connection, problem } = engineState();
  if (connection === 'online' || (canWait && window.puffin.afar)) return;
  throw new ProblemError('offline', problem?.message ?? 'There is no connection to the engine.', problem?.fix ?? 'Try again in a moment.');
}

/** What there is to know about an agent, until a chat with it was started. By agent, as one text. */
export const warned = sharedStore<string[]>('warned', [], (saved) => (isTextList(saved) ? saved : null));
export const warningOf = ({ id, warnings }: Agent) => `${id}: ${warnings.join(' ')}`;

function readWarnings(agent: Agent) {
  const text = warningOf(agent);
  if (agent.warnings.length && !warned.get().includes(text)) warned.set((now) => [...now, text]);
}

/** A video is looked at first, which can take a while. False when the user typed on, or when a file could not be added. */
async function whenAdded(key: string): Promise<boolean> {
  if (!isAdding(key)) return true;
  if (leaving.get().includes(key)) return false;
  setProblem(key, undefined);
  const text = drafts.get()[key];
  leaving.set((now) => [...now, key]);
  return new Promise((resolve) => {
    const look = () => {
      const isSame = drafts.get()[key] === text;
      if (isSame && isAdding(key)) return;
      stops.forEach((stop) => stop());
      leaving.set((now) => now.filter((one) => one !== key));
      resolve(isSame && !problems.get()[key]);
    };
    const stops = [coming.subscribe(look), drafts.subscribe(look)];
  });
}

/** The tabs whose plugin gets its project at this moment. */
const beginning = new Set<string>();

/** The project of a new plugin. A second Enter gets null, because the first is still busy. */
async function beginPlugin(tabId: string, text: string, from: string | null): Promise<string | null> {
  if (beginning.has(tabId)) return null;
  beginning.add(tabId);
  const base = engineState().plugins.find(({ id }) => id === from)?.manifest.name;
  try {
    const { projectId } = await request('startStudio', { name: nameFrom(base ? `My ${base}` : text), from });
    if (choices.get()[tabId]) choose(tabId, { projectId }); // When the chat cannot start now, it does so in here later.
    return projectId;
  } finally {
    beginning.delete(tabId);
  }
}

export async function startChat(tabId: string) {
  if (!isAdding(tabId)) return start(tabId);
  const asked = resolve(engineState(), choices.get()[tabId] ?? lastChoice.get());
  const { project, agent, model, effortId } = asked;
  // What the user sees now, whatever they choose for another chat while this one waits.
  choose(tabId, { ...(project && { projectId: project.id }), ...(agent && { agentId: agent.id }), ...(model && { modelId: model.id, effortId }) });
  const text = drafts.get()[tabId];
  if (await whenAdded(tabId)) await start(tabId, asked);
  else if (tabById(tabId) && (leaving.get().includes(tabId) || drafts.get()[tabId] !== text)) return; // A second Enter, or the user types on.
  if (isLost(tabId)) bringBack(tabId);
  if (tabById(tabId)?.about === null && !isEmptyDraft(tabId)) tellNotSent(tabId);
}

/** What a message was for and is not there any more. The user chose Send for that, so it does not go to something else unseen. */
function goneSince(asked: Start, choice: Choice, { project, agent, model }: Start): Problem | null {
  const nameOf = (one: { id: string; name: string } | null, id: string, other: string) => (one?.id === id ? one.name : other);
  const gone = (what: string, fix: string): Problem => ({ code: 'not-found', message: `This message was not sent, because it was for ${what} now.`, fix });
  if (choice.projectId && project?.id !== choice.projectId) return gone(`${nameOf(asked.project, choice.projectId, 'a folder')}, and Puffin does not have that folder`, 'Choose another one, and send it again.');
  if (choice.agentId && agent && agent.id !== choice.agentId) return gone(`${nameOf(asked.agent, choice.agentId, 'an agent')}, and Puffin does not find that agent`, 'Choose another one, or try again in a moment.');
  if (choice.modelId && model && model.id !== choice.modelId) return gone(`${nameOf(asked.model, choice.modelId, 'a model')}, and ${agent!.name} does not have that model`, 'Choose another one, and send it again.');
  return null;
}

/** What a message is about does not say what to do with it. */
function onlyLinks(key: string) {
  const all = linksOf(key);
  if (all.length) setProblem(key, { code: 'invalid', message: `Say what the agent should do with ${all.length > 1 ? 'these links' : 'this link'}.`, fix: null });
}

/** `asked` is what the message was for when the user chose Send, for one that waited. */
async function start(tabId: string, asked?: Start) {
  const text = drafts.get()[tabId]?.trim() ?? '';
  const files = filesOf(tabId);
  // A second Enter must not start another chat.
  if (isStarting(tabId)) return;
  if (!text && !files.length) return onlyLinks(tabId);
  const choice = choices.get()[tabId] ?? lastChoice.get();
  const now = resolve(engineState(), choice);
  const gone = asked && goneSince(asked, choice, now);
  if (gone) return setProblem(tabId, gone);
  const { project, agent, model, effortId, modeId, limit, withSpecialists, repositories } = now;
  // Only a team that starts by itself has this choice.
  const workersMode = (withSpecialists ?? engineState().withSpecialists) === 'itself' ? now.workersMode : undefined;
  if (project && agent?.problem) {
    // The reason is on screen for as long as it is true. The message waits in the box.
    setProblem(tabId, undefined);
    drawNow();
    return pointAtProblem(tabId);
  }
  await attempt(tabId, async () => {
    needConnection(project !== null);
    if (!project && !choice.studio) throw new ProblemError('invalid', 'Choose a folder first.', 'The agent works in that folder.');
    if (!agent) throw LOOKING;
    if (!model) throw new ProblemError('agent-unavailable', `${agent.name} has no models to choose from.`, 'Choose another agent, or start Puffin again.');
    const projectId = project?.id ?? (await beginPlugin(tabId, text || files[0]!.name.replace(/\.[^.]*$/, ''), choice.studio!.from));
    if (!projectId) return;
    await deliver(putOnItsWay(tabId, text, { projectId, agentId: agent.id, modelId: model.id, effortId, modeId, limit, withSpecialists, ...(workersMode !== undefined && { workersMode }), repositories: !project || repositories === project.repositories ? null : repositories }, { pointed: points.get()[tabId], files, sources: linksOf(tabId) }));
    readWarnings(agent);
  });
}

/** Sends the draft. The box is emptied at once, and gets its text back when the engine refuses it. False when it was not sent. */
export async function sendDraft(chatId: string): Promise<boolean> {
  const isWaiting = isAdding(chatId);
  const answers = answerOf(chatId, drafts.get()[chatId]?.trim() ?? '');
  if (!(await whenAdded(chatId))) {
    if (problems.get()[chatId]) tellNotSent(chatId);
    return false;
  }
  if (!engineState().chats.has(chatId)) return false; // Removed meanwhile. It is in the box when the chat comes back.
  const text = drafts.get()[chatId]?.trim() ?? '';
  const files = filesOf(chatId);
  if (!text && !files.length) {
    onlyLinks(chatId);
    return false;
  }
  const isSent = await attempt(chatId, async () => {
    const pointed = points.get()[chatId];
    // Files can take a while, and the question can be gone by then.
    const repliesTo = askedIn(engineState().chats.get(chatId))?.id === answers ? answers : undefined;
    needConnection(!repliesTo); // What answers a question is meant for now.
    setDraft(chatId, '');
    setPoint(chatId, null);
    const sources = linksOf(chatId);
    setFiles(chatId, []);
    setLinks(chatId, []);
    await deliver(putOnItsWay(chatId, text, null, { pointed, files, sources, repliesTo }));
  });
  if (!isSent && isWaiting && engineState().chats.has(chatId)) tellNotSent(chatId);
  return isSent;
}

/** Sends a text that the user chose with a button, apart from what they typed. */
export const sendText = (chatId: string, text: string) =>
  attempt(chatId, async () => {
    needConnection();
    await deliver(putOnItsWay(chatId, text, null));
  });

/** Sends what the user wrote below something that they keep in view, which goes away then. */
export const sendReply = (chatId: string, text: string, repliesTo: string) =>
  attempt(chatId, async () => {
    needConnection(true);
    await deliver(putOnItsWay(chatId, text, null, { repliesTo }));
  });

/** Keeps words of a message above the reply box, or with null no longer. */
export async function keepInView(chatId: string, itemId: string, text: string | null) {
  const before = engineState().chats.get(chatId)?.chat.inView?.find((one) => one.itemId === itemId)?.text ?? null;
  const set = (text: string | null) => attempt(chatId, () => request('keepInView', { chatId, itemId, text }));
  if (!(await set(text))) return;
  showSnack(text === null ? 'Not kept in view any more' : 'This stays above the reply box when you scroll on', { name: text === null ? 'Keep that message in view again' : 'Don’t keep that message in view', run: () => void set(before), chatIds: [chatId] });
}

/** Sends what the user said about something in a page, apart from what they typed in the chat. False when it is back in the box. */
export const sendPointed = (chatId: string, text: string, pointed: Pointed) =>
  attempt(chatId, async () => {
    if (engineState().connection !== 'online' && !window.puffin.afar) {
      addToDraft(chatId, text);
      addPoint(chatId, pointed);
    }
    needConnection(true);
    await deliver(putOnItsWay(chatId, text, null, { pointed }));
  });

/** The same in a new chat, beside the page. With something typed there already, the user sends it. */
export function startPointed(projectId: string, text: string, pointed: Pointed) {
  const { id } = openTab('chat', null, { isIt: isNew, isBeside: true });
  const isEmpty = isEmptyDraft(id);
  if (isEmpty) choose(id, { projectId });
  addToDraft(id, text);
  addPoint(id, pointed);
  focusInside(id);
  if (isEmpty) void startChat(id);
}

/** Waits until the engine has the message, and does what follows from that. */
async function deliver(message: Sending) {
  const { key, text, start, pointed, files, sources, repliesTo } = message;
  const isFirst = engineState().chats.size === 0;
  try {
    if (!start) {
      // Not awaited before: the box is emptied by now, so nothing typed meanwhile is lost, and a second Enter finds nothing.
      leaveMerged(key);
      await whenMoved(key);
    }
    const chatId = await carryOut(message);
    if (start) began(key, chatId, message, isFirst);
  } catch (error) {
    // It goes back to the user below, also when it never got as far as the engine, so it must not go again after a restart.
    sending.set((now) => now.filter(({ id }) => id !== message.id));
    const isMissing = toProblem(error).code === 'not-found'; // The chat, or a file.
    // The text of a new chat is still in its box. When its tab or its chat is gone, it gets a new one.
    if (start && !tabById(key)) {
      setDraft(key, text);
      setPoint(key, pointed);
      setFiles(key, files);
      setLinks(key, sources);
      choose(key, { ...start, stop: { at: start.limit } });
      bringBack(key);
      tellNotSent(key);
    } else if (!start && isMissing && !engineState().chats.has(key)) {
      putInNewChat(message, null);
      showSnack('A message could not be sent. It is in a new chat.');
    } else if (!start) {
      const isEmpty = !drafts.get()[key];
      addToDraft(key, text);
      if (isEmpty) beginDraft(key, repliesTo ?? null);
      addPoint(key, pointed);
      returnFiles(key, files);
      returnLinks(key, sources);
    }
    throw (isMissing && (await whyGone(files))) || error;
  }
}

/** The empty chat in this tab is a real one now. */
function began(tabId: string, chatId: string, { text, files, sources }: Sending, isFirst: boolean) {
  const typedSince = drafts.get()[tabId];
  const addedSince = filesOf(tabId).filter(({ id }) => !files.some((one) => one.id === id));
  const linkedSince = linksOf(tabId).filter(({ url }) => !sources.some((one) => one.url === url));
  if (tabById(tabId)) {
    retarget(tabId, chatId);
    remember(`chat:${chatId}`);
  }
  const { chats, projects } = engineState();
  if (projects.find(({ id }) => id === chats.get(chatId)?.chat.projectId)?.studio) openQuietly(PREVIEW, chatId, tabId);
  forgetDraft(tabId);
  if (typedSince && typedSince.trim() !== text) setDraft(chatId, typedSince);
  returnFiles(chatId, addedSince);
  returnLinks(chatId, linkedSince);
  coming.set((now) => (now.some(({ key }) => key === tabId) ? now.map((one) => (one.key === tabId ? { ...one, key: chatId } : one)) : now));
  if (isFirst) side.set((now) => ({ ...now, isOpen: true }));
}

/** Goes on with what was on its way when the app quit. */
export function resumeSending() {
  for (const message of sending.get()) void attempt(message.key, () => deliver(message));
}

/** The modes for the chat in this tab, which may not have started, and how to change it. Null when there are none. */
export function modeOf(tab: Tab): { all: ModeChoice[]; nowId: string | null; hasSandbox: boolean; pick: (mode: ModeChoice) => void } | null {
  const state = engineState();
  const talk = tab.about === null ? undefined : state.chats.get(tab.about);
  const chat = talk?.chat;
  const start = resolve(state, choices.get()[tab.id] ?? lastChoice.get());
  const agent = chat ? state.agents.find(({ id }) => id === chat.agentId) : start.agent;
  const modelId = chat?.modelId ?? start.model?.id;
  if (tab.kind !== 'chat' || !agent?.modes.length || !modelId || chat?.byItself) return null;
  const pick = async ({ id: modeId, name }: ModeChoice) => {
    if (!chat) choose(tab.id, { modeId });
    else if (!(await attempt(chat.id, () => request('updateChat', { chatId: chat.id, modeId })))) return;
    say(`Mode: ${name}`);
  };
  const hasSandbox = repositoriesOf(state, chat ?? start).some(({ sandbox }) => sandbox);
  return { all: modesFor(agent, modelId, talk && isWorking(talk) ? talk.chat.modeId : null), hasSandbox, nowId: chat ? chat.modeId : start.modeId, pick: (mode) => void pick(mode) };
}

/** When the agent of the chat in this tab asks specialists, and how to change it. The chat may not have started. Null where the user does not choose it. */
export function specialistsIn(tab: Tab): { now: WithSpecialists; pick: (one: WithSpecialists) => void } | null {
  const state = engineState();
  const chat = tab.about === null ? undefined : state.chats.get(tab.about)?.chat;
  if (tab.kind !== 'chat' || (tab.about !== null && !chat) || chat?.byItself || chat?.lead) return null;
  const pick = async (withSpecialists: WithSpecialists) => {
    if (withSpecialists !== 'itself') closeAskingFull(chat?.id ?? tab.id);
    // How much they ask does not come back by itself.
    if (!chat) choose(tab.id, { withSpecialists, ...(withSpecialists !== 'itself' && { workersMode: null }) });
    else if (!(await attempt(chat.id, () => request('updateChat', { chatId: chat.id, withSpecialists })))) return;
    say(`When your agent may bring in specialists: ${WITH_SPECIALISTS.find(({ id }) => id === withSpecialists)!.name}`);
  };
  return { now: chat ? withSpecialistsOf(chat) : resolve(state, choices.get()[tab.id] ?? lastChoice.get()).withSpecialists ?? state.withSpecialists, pick: (one) => void pick(one) };
}

/** Where the yes to Full access is asked for a chat or new chat, with the chip that gets the focus after it. */
export const askingFull = createStore<Record<string, HTMLElement | undefined>>({});
export const closeAskingFull = (key: string) => {
  if (askingFull.get()[key]) askingFull.set((all) => ({ ...all, [key]: undefined }));
};

/** How much a team asks that starts by itself in the chat in this tab, and how to change it. Null when it does not start by itself. */
export function workersIn(tab: Tab): { now: TeamMode; pick: (mode: TeamMode, anchor: HTMLElement) => void; agree: () => void } | null {
  const specialists = specialistsIn(tab);
  if (specialists?.now !== 'itself') return null;
  const state = engineState();
  const chat = tab.about === null ? undefined : state.chats.get(tab.about)?.chat;
  const start = resolve(state, choices.get()[tab.id] ?? lastChoice.get());
  const agent = chat ? state.agents.find(({ id }) => id === chat.agentId) : start.agent;
  const kind = agent?.modes.find(({ id }) => id === (chat ? chat.modeId : start.modeId))?.kind;
  const chosen: WorkerMode | null | undefined = chat ? chat.workersMode : start.workersMode !== undefined ? start.workersMode : state.workersMode;
  const now = chosen ?? startsIn(kind);
  const key = chat?.id ?? tab.id;
  const set = async (workersMode: TeamMode) => {
    closeAskingFull(key);
    // Chosen for this chat, so it starts by itself also when the settings change.
    if (!chat) choose(tab.id, { workersMode, withSpecialists: 'itself' });
    else if (!(await attempt(chat.id, () => request('updateChat', { chatId: chat.id, workersMode, ...(workersMode === 'full' && { agreesToFull: true }) })))) return;
    say(`How much they ask: ${ASKS[workersMode].name}`);
  };
  return {
    now,
    pick: (mode, anchor) => {
      if (mode === 'full' && now !== 'full') return askingFull.set((all) => ({ ...all, [key]: anchor }));
      void set(mode);
    },
    agree: () => void set('full'),
  };
}

/** Gives all that waits to the agent at once. That it has it already is what was wanted. */
export const sendNow = (chatId: string, messageId: string) =>
  attempt(chatId, async () => {
    try {
      await request('sendWaitingNow', { chatId, messageId });
    } catch (error) {
      if (toProblem(error).code !== 'already-delivered') throw error;
    }
  });

/** A moment too late the agent has it, and the chat shows that itself: no error. */
export async function takeBack(chatId: string, messageId: string) {
  await attempt(chatId, async () => {
    try {
      const { text, pointed, files, sources } = await request('takeBackMessage', { chatId, messageId });
      addToDraft(chatId, text);
      addPoint(chatId, pointed);
      returnFiles(chatId, files);
      returnLinks(chatId, sources);
    } catch (error) {
      if (toProblem(error).code !== 'already-delivered') throw error;
    }
  });
}

/** Another limit, at any time. When the chat waits at its limit, this is the answer, and the agent goes on. */
export function setLimit(chatId: string, limit: number | null) {
  const open = engineState().chats.get(chatId)?.items.find((item) => item.kind === 'limit' && item.state === 'open');
  return attempt(chatId, () =>
    open ? request('answerLimit', { chatId, turnId: open.turnId, itemId: open.id, limit: limit ?? 'none' }) : request('updateChat', { chatId, limit }),
  );
}

/** The turns that the user stopped but that are still ending, by id. A command or git can take a moment to end. */
export const stopping = createStore<Record<string, boolean>>({});

const SOON = 300;

export async function stopTurn(chatId: string) {
  const turn = engineState().chats.get(chatId)?.turns.at(-1);
  const set = (isStopping: boolean) => turn && stopping.set((now) => ({ ...now, [turn.id]: isStopping }));
  const timer = setTimeout(() => set(true), SOON);
  if (await attempt(chatId, () => request('stopTurn', { chatId }))) return;
  clearTimeout(timer);
  set(false);
}

/** Removes a chat at once, unless only the chat shows some of its work: then the user is asked first. */
export async function removeChat(chatId: string, leave = () => {}) {
  const chat = engineState().chats.get(chatId)?.chat;
  if (!chat) return;
  const branches = chat.repositories.flatMap(({ repositoryId, worktree }) => (worktree?.kept ?? []).map(({ name }) => ({ repositoryId, name })));
  if (branches.length) removal.set({ chatId, title: chat.title, branches, hasMore: chat.repositories.length > 1, leave });
  else await removeNow(chatId, leave);
}

/** Returns why the branches could not be kept. Then the chat stays. */
export async function keepAndRemove(chatId: string, leave: () => void): Promise<Problem | null> {
  try {
    const { kept } = await request('keepBranches', { chatId });
    removal.set(null);
    await removeNow(chatId, leave, kept.length ? `Now in your own repository: ${listed(kept.map((one) => one.as))}.` : undefined);
    return null;
  } catch (error) {
    return toProblem(error);
  }
}

/** Offers to bring it back. */
export async function removeNow(chatId: string, leave: () => void, about = 'Your files stay as they are.') {
  const chat = engineState().chats.get(chatId);
  const title = chat?.chat.title ?? '';
  const count = chat ? programCount(chat) : 0;
  const ended = [chat?.chat.team?.state === 'working' ? 'team' : chat && isWorking(chat) ? 'agent' : [], count ? (count === 1 ? 'running program' : 'running programs') : []].flat();
  const stopped = ended.length > 0 && `Its ${listed(ended)} ${ended.length > 1 || count > 1 ? 'were' : 'was'} stopped.`;
  const wasOpen = findTab('chat', chatId) !== undefined;
  try {
    await request('removeChat', { chatId });
  } catch (error) {
    showSnack(toProblem(error).message);
    return;
  }
  leave();
  const bringBack = async () => {
    try {
      await request('restoreChat', { chatId });
      if (wasOpen) openChat(chatId);
    } catch (error) {
      showSnack(toProblem(error).message);
    }
  };
  showSnack(`“${title}” is removed. ${[stopped, about].filter(Boolean).join(' ')}`, { name: `Bring back “${title}”`, run: () => void bringBack(), chatIds: [chatId] });
}

/** Answers something in a chat, and puts the focus back in the message box, because the button that had it is gone. */
export async function answer(chatId: string, work: () => Promise<unknown>) {
  if ((await attempt(chatId, work)) && activeTab().about === chatId) focusInside(activeTab().id);
}

/** The chats for which Continue or “Leave it stopped” is on its way. */
export const goingOn = createStore<string[]>([]);

async function onItsWay(chatId: string, work: () => Promise<void>) {
  if (goingOn.get().includes(chatId)) return;
  goingOn.set((all) => [...all, chatId]);
  try {
    await work();
  } finally {
    goingOn.set((all) => all.filter((id) => id !== chatId));
  }
}

/** Goes on with what was stopped or failed, or with a stopped team. `toEnd` shows what comes, as after sending. */
export const goOn = (chatId: string, toEnd: () => void) =>
  onItsWay(chatId, async () => {
    if (!(await attempt(chatId, () => request('continueChat', { chatId })))) return;
    toEnd();
    if (activeTab().about === chatId) focusInside(activeTab().id); // The button is gone.
    say('It goes on');
  });

export const leaveStopped = (chatId: string, turnId: string) =>
  onItsWay(chatId, async () => {
    if (!(await attempt(chatId, () => request('dismissContinue', { chatId, turnId })))) return;
    if (activeTab().about === chatId) focusInside(activeTab().id);
    showSnack('It stays stopped. Write to the agent if it should go on after all.');
  });

/** Goes to something in a chat, such as what waits for the user. The focus is on the card itself, so that a second Enter answers nothing. */
export function goToAsk(chatId: string, itemId: string) {
  wanted.set({ chatId, itemId });
  const tab = openChat(chatId);
  drawNow();
  // A chat that was not open yet is still on its way.
  const find = (triesLeft: number) => {
    const card = panelElement(tab.id)?.querySelector<HTMLElement>(`.scroll [data-item="${CSS.escape(itemId)}"]`);
    if (!card && triesLeft > 0) return void requestAnimationFrame(() => find(triesLeft - 1));
    wanted.set(null);
    if (!card) return;
    // Of what is taller than the view the top counts: there it says what it is.
    card.scrollIntoView({ block: card.offsetHeight > card.closest('.scroll')!.clientHeight ? 'start' : 'nearest' });
    card.querySelector('[data-reach]')?.scrollIntoView({ block: 'nearest' }); // Of a tall card its buttons, too.
    card.closest('.scroll')!.dispatchEvent(new Event('jumped'));
    flash(card);
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
  };
  find(60);
}
