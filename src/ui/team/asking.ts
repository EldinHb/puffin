import { TEAM_FULL_ACCESS, whyNotWorkerMode, type Agent, type ChatState, type TeamItem, type WorkerMode } from '../../protocol/index.ts';
import { attempt } from '../chat/actions.ts';
import { askItems, MODE_ICONS } from '../chat/modes.ts';
import { engineState, request } from '../client.ts';
import { createStore } from '../lib/store.ts';
import { listed, plural } from '../lib/text.ts';
import { openTab } from '../panes/workspace.ts';
import { forgetUndo, openMenu, say, showSnack } from '../shell/state.ts';
import { workersOf } from './members.ts';
import { ASKS, fullWords, laterWords, otherSentences, whyNotMode, type Choice, type Later, type TeamMode } from './plan.ts';

// How much a team at work asks: what it is now, and how the user changes it, in both directions.

type Builder = Choice & { chatId: string; kind: WorkerMode | undefined; turnId: string | undefined; isWorking: boolean };

/** Those who change files. Who reviews only reads, whatever is chosen. */
function buildersOf(lead: ChatState, agents: Agent[]): Builder[] {
  return workersOf(lead)
    .filter(({ chat }) => !chat.lead!.isReviewer)
    .map(({ chat, turns }) => ({
      chatId: chat.id,
      name: chat.title,
      specialistId: chat.lead!.specialistId,
      agentId: chat.agentId,
      modelId: chat.modelId,
      effortId: chat.effortId,
      kind: agents.find(({ id }) => id === chat.agentId)?.modes.find(({ id }) => id === chat.modeId)?.kind as WorkerMode | undefined,
      turnId: turns.at(-1)?.id,
      isWorking: turns.at(-1)?.state === 'working',
    }));
}

/** From most to least. */
const WIDEST: WorkerMode[] = ['full', 'auto', 'guarded', 'edits', 'ask'];

export function howTheyAsk(lead: ChatState, agents: Agent[]) {
  const card = lead.items.find((item): item is TeamItem => item.kind === 'team' && item.id === lead.chat.team?.itemId);
  const builders = buildersOf(lead, agents);
  /** What they really have. More than one when they differ. */
  const kinds = WIDEST.filter((mode) => builders.some(({ kind }) => kind === mode));
  const chosen = card?.modeNow ?? card?.answer?.mode;
  // Only who cannot have it: the others that differ are named by what they have.
  const others = chosen
    ? otherSentences(chosen, builders.flatMap(({ name, agentId, modelId, kind }) => {
        const agent = agents.find(({ id }) => id === agentId);
        const why = kind && kind !== chosen && agent ? whyNotWorkerMode(agent, modelId, chosen) : null;
        return why ? [{ name, mode: kind!, why }] : [];
      }))
    : [];
  return { builders, kinds, others, before: card?.beforeLetAsk };
}

/** Where the yes to Full access is asked: on the card of the team, or above the reply box. */
export const askingTeamFull = createStore<Record<string, { at: 'card' | 'reply'; isUndo: boolean; /** Where the focus was, and where it goes after a yes, when that goes away. */ back: HTMLElement | null; after: HTMLElement | null } | undefined>>({});
export const closeAskingTeamFull = (chatId: string) => {
  if (askingTeamFull.get()[chatId]) askingTeamFull.set((all) => ({ ...all, [chatId]: undefined }));
};

/** For whom the last change only counts from their next turn, with the turn that each was in. */
export const laterFor = createStore<Record<string, Later | undefined>>({});

/** The Undo of each chat in the message at the bottom. */
const undos = new Map<string, Parameters<typeof forgetUndo>[0]>();
const forgetUndoOf = (chatId: string) => {
  const one = undos.get(chatId);
  if (one) forgetUndo(one);
  undos.delete(chatId);
};

const isAtWork = (chatId: string) => engineState().chats.get(chatId)?.chat.team?.state === 'working';

/** Those at work, with the turn that they are in. Asked before a change: that is the turn that a later one waits out. */
function atWork(chatId: string): Builder[] {
  const lead = engineState().chats.get(chatId);
  return lead ? buildersOf(lead, engineState().agents).filter((one) => one.isWorking) : [];
}

function noteLater(chatId: string, names: string[], mode: WorkerMode | null, then: Builder[]) {
  // Who only began during the change is in the turn of now.
  const now = atWork(chatId);
  const turns = names.flatMap((name) => {
    const one = then.find((builder) => builder.name === name) ?? now.find((builder) => builder.name === name);
    return one?.turnId ? [{ chatId: one.chatId, name, turnId: one.turnId }] : [];
  });
  laterFor.set((all) => ({ ...all, [chatId]: turns.length ? { mode, turns } : undefined }));
  return turns.length ? (laterWords({ mode, turns }, turns.map((one) => ({ ...one, isWorking: true }))) ?? '') : '';
}

async function setMode(chatId: string, mode: WorkerMode, agreesToFull = false) {
  closeAskingTeamFull(chatId);
  const then = atWork(chatId);
  await attempt(chatId, async () => {
    const { later, others } = await request('setTeamMode', { chatId, mode, ...(agreesToFull && { agreesToFull: true }) });
    forgetUndoOf(chatId); // The newer choice counts.
    const when = isAtWork(chatId) ? '' : 'It counts when you continue.';
    say([`How much they ask: ${ASKS[mode].name}.`, ...otherSentences(mode, others), noteLater(chatId, later, mode, then), when].filter(Boolean).join(' '));
  });
}

/** Never Full access by this alone: that takes the yes. */
export function pickTeamModes(chatId: string, anchor: HTMLElement, at: 'card' | 'reply') {
  const { agents, chats } = engineState();
  const lead = chats.get(chatId);
  if (!lead) return;
  const { builders, kinds } = howTheyAsk(lead, agents);
  // None is checked while they differ, so that any can be chosen for all.
  const now = (kinds.length === 1 ? kinds[0]! : null) as TeamMode;
  const pick = (mode: TeamMode) => {
    closeAskingTeamFull(chatId);
    if (mode === now) return;
    if (mode === 'full') return askingTeamFull.set((all) => ({ ...all, [chatId]: { at, isUndo: false, back: anchor, after: anchor } }));
    void setMode(chatId, mode);
  };
  openMenu(anchor, 'How much they ask', [{ head: 'For everyone in this team who changes files.' }, ...askItems(now, pick, (mode) => whyNotMode(agents, builders, mode))]);
}

export const teamModeIcon = (kinds: WorkerMode[]) => MODE_ICONS[kinds[0] ?? 'edits'];

async function undoNow(chatId: string, agreesToFull: boolean) {
  closeAskingTeamFull(chatId);
  const before = engineState().chats.get(chatId);
  const had = before && howTheyAsk(before, engineState().agents).before;
  const then = atWork(chatId);
  await attempt(chatId, async () => {
    const { later, others, changed } = await request('undoLetTeamAsk', { chatId, ...(agreesToFull && { agreesToFull: true }) });
    forgetUndoOf(chatId);
    const { builders } = howTheyAsk(engineState().chats.get(chatId)!, engineState().agents);
    const wanted = (name: string) => had?.workers.find((one) => one.chatId === builders.find((builder) => builder.name === name)?.chatId)?.mode;
    const words = [
      'Each has again what it had.',
      changed.length ? `But ${listed(changed)} ${changed.length === 1 ? 'was' : 'were'} changed since, and ${changed.length === 1 ? 'stays' : 'stay'} as ${changed.length === 1 ? 'it is' : 'they are'}.` : '',
      ...others.flatMap((one) => otherSentences(wanted(one.name) ?? one.mode, [one])),
      noteLater(chatId, later, null, then),
    ];
    showSnack(words.filter(Boolean).join(' '));
  });
}

/** Back to what “Let them ask” took away. To Full access only after the same yes. */
export function undoLetAsk(chatId: string, at: 'card' | 'reply', back: HTMLElement | null, hadFull: boolean, after = back) {
  if (!hadFull) return void undoNow(chatId, false);
  askingTeamFull.set((all) => ({ ...all, [chatId]: { at, isUndo: true, back, after } }));
}

export async function letAsk(chatId: string, wider: number): Promise<boolean> {
  closeAskingTeamFull(chatId);
  const then = atWork(chatId);
  return attempt(chatId, async () => {
    const { later, before } = await request('letTeamAsk', { chatId });
    noteLater(chatId, later, 'edits', then);
    if (!before.length) return;
    const hadFull = before.some(({ mode }) => mode === 'full');
    const undo = {
      name: 'Undo “Let them ask”',
      run: () => {
        // The yes is asked in this chat, so it has to be in view.
        if (hadFull) openTab('chat', chatId);
        undoLetAsk(chatId, 'reply', null, hadFull);
      },
    };
    undos.set(chatId, undo);
    showSnack(askedWords(Math.max(wider, before.length), later, isAtWork(chatId)), undo);
  });
}

/** `later` are those for whom it counts only after the turn that runs now. */
function askedWords(wider: number, later: string[], isWorking: boolean): string {
  if (!isWorking) return 'When they go on, they work in Accept edits.';
  if (!later.length) return 'From the next step on they work in Accept edits.';
  const [work, their] = later.length === 1 ? ['works', 'its'] : ['work', 'their'];
  if (later.length < wider) return `From the next step on they work in Accept edits, but ${listed(later)} only from ${their} next turn.`;
  return `${listed(later)} ${work} in Accept edits from ${their} next turn. Until then ${their} commands still run unasked.`;
}

/** What the yes to Full access says, for those who would get it. */
export function teamFullWords(chatId: string, isUndo: boolean): string {
  const lead = engineState().chats.get(chatId);
  if (!lead) return TEAM_FULL_ACCESS;
  const { builders, before } = howTheyAsk(lead, engineState().agents);
  const who = isUndo ? builders.filter((one) => before?.workers.some(({ chatId, mode }) => chatId === one.chatId && mode === 'full')) : builders;
  return fullWords(who.length === 1 ? { builder: who[0]!.name } : null);
}

export const agreeToTeamFull = (chatId: string, isUndo: boolean) => (isUndo ? undoNow(chatId, true) : setMode(chatId, 'full', true));

/** “Backend had Full access. 4 agents had Auto.” for the line above Undo. */
export function hadWords(builders: Builder[], workers: { chatId: string; mode: WorkerMode }[]): string {
  return WIDEST.flatMap((mode) => {
    const names = builders.filter((one) => workers.some((had) => had.chatId === one.chatId && had.mode === mode)).map(({ name }) => name);
    if (!names.length) return [];
    return `${names.length > 3 ? plural(names.length, 'agent') : listed(names)} had ${ASKS[mode].name}.`;
  }).join(' ');
}
