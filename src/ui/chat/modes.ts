import type { Agent, AgentMode } from '../../protocol/index.ts';
import { openSafeguards } from '../settings/open.ts';
import { ASKS, type TeamMode } from '../team/plan.ts';
import type { IconName } from '../icons/icons.ts';
import type { MenuItem } from '../shell/state.ts';

// How much the agent asks. Names and descriptions come from the agent; here is what the window adds.

export const MODE_ICONS: Record<AgentMode['kind'], IconName> = {
  ask: 'front_hand',
  edits: 'edit',
  plan: 'checklist',
  auto: 'bolt',
  guarded: 'shield',
  full: 'lock_open',
};

export interface ModeChoice extends AgentMode {
  /** Why it cannot be chosen now, or with this model. */
  cannot: string | null;
}

/** `duringTurnIn` is the mode of a chat whose turn goes on, also while that waits for the user. */
export function modesFor(agent: Agent, modelId: string, duringTurnIn: string | null = null): ModeChoice[] {
  const without = agent.models.find(({ id }) => id === modelId)?.withoutModes ?? [];
  const isTooEarly = ({ id, onlyBetweenTurns }: AgentMode) => onlyBetweenTurns && duringTurnIn !== null && id !== duringTurnIn;
  // Puffin’s safeguards are only there for who has no Auto of their own, so elsewhere they are not offered at all.
  const offered = agent.modes.filter(({ id, kind }) => kind !== 'guarded' || !without.some(({ modeId }) => modeId === id));
  const instead = offered.find(({ kind }) => kind === 'guarded');
  return offered.map((mode) => {
    const why = without.find(({ modeId }) => modeId === mode.id)?.reason;
    return {
      ...mode,
      cannot: (why && mode.kind === 'auto' && instead ? `${why} “${instead.name}” is there instead.` : why) ?? (isTooEarly(mode) ? 'Only between two turns. Stop it or wait until it is done.' : null),
    };
  });
}

/** The mode a new chat gets: the chosen one, or the user's own default. When the model does not have it, the most careful one. */
export function startingMode(agent: Agent, modelId: string, chosenId: string | null): string | null {
  const all = modesFor(agent, modelId);
  const can = all.filter(({ cannot }) => !cannot);
  return (can.find(({ id }) => id === (chosenId ?? agent.defaultModeId)) ?? can[0])?.id ?? null;
}

/** For the key that goes round the modes. It never lands on full access: that is chosen by name. */
export function nextMode(all: ModeChoice[], nowId: string | null): ModeChoice | undefined {
  const round = all.filter(({ id, kind, cannot }) => id === nowId || (kind !== 'full' && !cannot));
  return round[(round.findIndex(({ id }) => id === nowId) + 1) % round.length];
}

/** The modes to carry a plan out in, and the one to propose: the user's default, but not full access. */
export function modesAfterPlan(agent: Agent, modelId: string) {
  const all = modesFor(agent, modelId).filter(({ kind, cannot }) => kind !== 'plan' && !cannot);
  const careful = all.filter(({ kind }) => kind !== 'full');
  return { all, proposed: careful.find(({ id }) => id === agent.defaultModeId) ?? careful.find(({ kind }) => kind === 'edits') ?? careful[0] };
}

/** The way to the page Safeguards, from wherever their mode is offered. */
const SAFEGUARDS_ITEM: MenuItem = { text: 'Safeguards…', sub: 'Choose what asks you in Auto with Puffin’s safeguards.', icon: 'settings', run: openSafeguards };

export const modeItems = (all: ModeChoice[], nowId: string | null, pick: (mode: ModeChoice) => void): MenuItem[] => [
  ...all.map((mode) => ({
    text: mode.name,
    sub: mode.description,
    icon: MODE_ICONS[mode.kind],
    checked: mode.id === nowId,
    cannot: mode.cannot,
    run: () => pick(mode),
  })),
  ...(all.some(({ kind, cannot }) => kind === 'guarded' && !cannot) ? [SAFEGUARDS_ITEM] : []),
];

/** How much a team asks, with the icons of the modes. `cannot` says why one is grey. */
export const askItems = (now: TeamMode, pick: (mode: TeamMode) => void, cannot: (mode: TeamMode) => string | null): MenuItem[] => [
  ...(Object.keys(ASKS) as TeamMode[]).map((mode) => ({ text: ASKS[mode].name, sub: ASKS[mode].description, icon: MODE_ICONS[mode], checked: mode === now, cannot: cannot(mode), run: () => pick(mode) })),
  ...(cannot('guarded') ? [] : [SAFEGUARDS_ITEM]),
];
