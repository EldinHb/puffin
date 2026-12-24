import type { ClientState, Project, Agent, AgentModel } from '../../protocol/index.ts';
import { isRecord } from '../lib/check.ts';
import { savedStore } from '../lib/saved.ts';
import { startingMode } from './modes.ts';

// What the user typed but did not send, and what a new chat will start with. Kept over a restart.

/** By chat, or by tab for a chat that has not started. */
export const drafts = savedStore<Record<string, string>>('drafts', {}, (saved) =>
  isRecord(saved) && Object.values(saved).every((text) => typeof text === 'string') ? (saved as Record<string, string>) : null,
);

const without = <T>(all: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));

export function setDraft(key: string, text: string) {
  drafts.set((now) => (text ? { ...now, [key]: text } : without(now, key)));
}

/** Puts text in front of what is already there. */
export const addToDraft = (key: string, text: string) =>
  setDraft(key, [text, drafts.get()[key]].filter(Boolean).join('\n\n'));

/** Any part may be null or out of date; `resolve` makes it fit what there is. */
export interface Choice {
  projectId: string | null;
  agentId: string | null;
  modelId: string | null;
  effortId: string | null;
  /** Only for this one chat. Others start in the mode from the settings. */
  modeId: string | null;
}

const NO_CHOICE: Choice = { projectId: null, agentId: null, modelId: null, effortId: null, modeId: null };

const readChoice = (saved: unknown): Choice | null => {
  if (!isRecord(saved)) return null;
  const read = (key: string) => (typeof saved[key] === 'string' ? saved[key] : null);
  return { projectId: read('projectId'), agentId: read('agentId'), modelId: read('modelId'), effortId: read('effortId'), modeId: read('modeId') };
};

/** What the last new chat was given. The next one starts with the same. */
export const lastChoice = savedStore<Choice>('last-choice', NO_CHOICE, readChoice);

/** By tab. */
export const choices = savedStore<Record<string, Choice>>('choices', {}, (saved) => {
  if (!isRecord(saved)) return null;
  return Object.fromEntries(Object.entries(saved).map(([tabId, choice]) => [tabId, readChoice(choice) ?? NO_CHOICE]));
});

export function choose(tabId: string, change: Partial<Choice>) {
  const next = { ...(choices.get()[tabId] ?? lastChoice.get()), ...change };
  choices.set((now) => ({ ...now, [tabId]: next }));
  lastChoice.set({ ...next, modeId: null });
}

/** Forgets a tab that is gone. */
export function forgetDraft(key: string) {
  setDraft(key, '');
  choices.set((now) => without(now, key));
}

export interface Start {
  project: Project | null;
  agent: Agent | null;
  model: AgentModel | null;
  effortId: string | null;
  /** Null when the agent has no modes. */
  modeId: string | null;
}

/** Turns a choice into what a chat can really start with. */
export function resolve({ projects, agents }: Pick<ClientState, 'projects' | 'agents'>, choice: Choice): Start {
  const project = projects.find((one) => one.id === choice.projectId) ?? projects.at(-1) ?? null;
  const agent = agents.find((one) => one.id === choice.agentId) ?? agents.find((one) => !one.problem) ?? agents[0] ?? null;
  const models = agent?.models ?? [];
  const model =
    models.find((one) => one.id === choice.modelId) ?? models.find((one) => one.id === agent?.defaultModelId) ?? models[0] ?? null;
  const knowsEffort = model?.efforts.some((effort) => effort.id === choice.effortId);
  return {
    project,
    agent,
    model,
    effortId: knowsEffort ? choice.effortId : (model?.defaultEffortId ?? null),
    modeId: agent && model && startingMode(agent, model.id, choice.modeId),
  };
}
