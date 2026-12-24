import type { Agent, AgentMode } from '../../protocol/index.ts';
import type { IconName } from '../icons/icons.ts';
import type { MenuItem } from '../shell/state.ts';

// How much the agent asks. Names and descriptions come from the agent; here is what the window adds.

export const MODE_ICONS: Record<AgentMode['kind'], IconName> = {
  ask: 'front_hand',
  edits: 'edit',
  plan: 'checklist',
  auto: 'bolt',
  full: 'lock_open',
};

export interface ModeChoice extends AgentMode {
  /** Why it cannot be chosen with this model. */
  cannot: string | null;
}

export function modesFor(agent: Agent, modelId: string): ModeChoice[] {
  const without = agent.models.find(({ id }) => id === modelId)?.withoutModes ?? [];
  return agent.modes.map((mode) => ({ ...mode, cannot: without.find(({ modeId }) => modeId === mode.id)?.reason ?? null }));
}

/** The mode a new chat gets: the chosen one, or else the user's own default, or the freest one below that. */
export function startingMode(agent: Agent, modelId: string, chosenId: string | null): string | null {
  const all = modesFor(agent, modelId);
  const can = (id: string | null) => all.find((mode) => mode.id === id && !mode.cannot)?.id;
  const below = all.slice(0, all.findIndex(({ id }) => id === agent.defaultModeId)).filter(({ kind, cannot }) => kind !== 'plan' && !cannot);
  return can(chosenId) ?? can(agent.defaultModeId) ?? below.at(-1)?.id ?? all.find(({ cannot }) => !cannot)?.id ?? null;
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

export const modeItems = (all: ModeChoice[], nowId: string | null, pick: (mode: ModeChoice) => void): MenuItem[] =>
  all.map((mode) => ({
    text: mode.name,
    sub: mode.description,
    icon: MODE_ICONS[mode.kind],
    checked: mode.id === nowId,
    cannot: mode.cannot,
    run: () => pick(mode),
  }));
