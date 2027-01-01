import { Access, WorkerMode, type Agent, type AgentModel, type ClientState, type Project, type ProjectRepository, WithSpecialists } from '../../protocol/index.ts';
import { isRecord, isTextList, isTextRecord } from '../lib/check.ts';
import { savedStore, sharedStore } from '../lib/saved.ts';
import { ownProjects } from '../lib/places.ts';
import { beginDraft } from './answers.ts';
import { setFiles } from './files.ts';
import { setLinks } from './linked.ts';
import { startingMode } from './modes.ts';
import { setPoint } from './pointed.ts';

// What the user typed but did not send, and what a new chat will start with. Kept over a restart.

/** By chat, or by tab for a chat that has not started. */
export const drafts = sharedStore<Record<string, string>>('drafts', {}, (saved) => (isTextRecord(saved) ? saved : null));

const without = <T>(all: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));

/** The names of the plugins that put text in a draft, until it is sent or emptied. */
export const draftFrom = sharedStore<Record<string, string[]>>('draft-from', {}, (saved) => (isRecord(saved) && Object.values(saved).every(isTextList) ? (saved as Record<string, string[]>) : null));

/** Text of a plugin comes after what the user typed, and is marked as such. */
export function addFromPlugin(key: string, text: string, name: string) {
  setDraft(key, [drafts.get()[key], text].filter(Boolean).join('\n\n'));
  draftFrom.set((now) => ({ ...now, [key]: [...new Set([...(now[key] ?? []), name])] }));
}

export function setDraft(key: string, text: string) {
  if (text && !drafts.get()[key]) beginDraft(key);
  if (!text && draftFrom.get()[key]) draftFrom.set((now) => without(now, key));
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
  /** Only for this one chat too. Null is what the project has. */
  repositories: ProjectRepository[] | null;
  /** Also only for this one. In dollars; `at` null is no limit. Null is what the settings say. */
  stop: { at: number | null } | null;
  /** When its agent asks specialists. Of this one too: null is what the settings say. */
  withSpecialists: WithSpecialists | null;
  /** How much the team asks, when it starts by itself. Without it: what the settings say. Null is not chosen, whatever those say. */
  workersMode?: WorkerMode | null;
  /** The chat makes a plugin, new or from this one that is there. Its project comes with the first message. */
  studio: { from: string | null } | null;
}

export const NO_CHOICE: Choice = { projectId: null, agentId: null, modelId: null, effortId: null, modeId: null, repositories: null, stop: null, withSpecialists: null, studio: null };

const isLimit = (one: unknown) => typeof one === 'number' && Number.isFinite(one) && one > 0;

/** Where new chats stop and ask, in dollars. Null is no limit. */
export const newChatLimit = savedStore<number | null>('new-chat-limit', null, (saved) => (isLimit(saved) ? (saved as number) : null));

const isInList = (one: unknown): one is ProjectRepository => isRecord(one) && typeof one.repositoryId === 'string' && Access.safeParse(one.access).success;

const readChoice = (saved: unknown): Choice | null => {
  if (!isRecord(saved)) return null;
  const read = (key: string) => (typeof saved[key] === 'string' ? saved[key] : null);
  return {
    projectId: read('projectId'),
    agentId: read('agentId'),
    modelId: read('modelId'),
    effortId: read('effortId'),
    modeId: read('modeId'),
    repositories: Array.isArray(saved.repositories) && saved.repositories.length > 0 && saved.repositories.every(isInList) ? saved.repositories : null,
    stop: isRecord(saved.stop) && (saved.stop.at === null || isLimit(saved.stop.at)) ? { at: saved.stop.at as number | null } : null,
    withSpecialists: WithSpecialists.safeParse(saved.withSpecialists).data ?? null,
    ...(saved.workersMode !== undefined && { workersMode: WorkerMode.safeParse(saved.workersMode).data ?? null }),
    studio: isRecord(saved.studio) ? { from: typeof saved.studio.from === 'string' ? saved.studio.from : null } : null,
  };
};

/** What the last new chat was given. The next one starts with the same. */
export const lastChoice = savedStore<Choice>('last-choice', NO_CHOICE, readChoice);

/** By tab. */
export const choices = sharedStore<Record<string, Choice>>('choices', {}, (saved) => {
  if (!isRecord(saved)) return null;
  return Object.fromEntries(Object.entries(saved).map(([tabId, choice]) => [tabId, readChoice(choice) ?? NO_CHOICE]));
});

export function choose(tabId: string, change: Partial<Choice>) {
  const now = choices.get()[tabId] ?? lastChoice.get();
  // Another project has repositories of its own.
  const next = { ...now, ...(change.projectId !== undefined && change.projectId !== now.projectId && { repositories: null }), ...change };
  choices.set((now) => ({ ...now, [tabId]: next }));
  // How much a team asks is of this one chat, and never of the next.
  const kept = { ...next };
  delete kept.workersMode;
  lastChoice.set((last) => ({ ...kept, projectId: next.studio ? last.projectId : next.projectId, modeId: null, repositories: null, stop: null, withSpecialists: null, studio: null }));
}

/** Forgets a tab that is gone. */
export function forgetDraft(key: string) {
  setDraft(key, '');
  setPoint(key, null);
  setFiles(key, []);
  setLinks(key, []);
  choices.set((now) => without(now, key));
}

export interface Start {
  project: Project | null;
  agent: Agent | null;
  model: AgentModel | null;
  effortId: string | null;
  /** Null when the agent has no modes. */
  modeId: string | null;
  repositories: ProjectRepository[];
  limit: number | null;
  /** Null for what the settings say. */
  withSpecialists: WithSpecialists | null;
  /** As in `Choice`. */
  workersMode?: WorkerMode | null;
}

/** Turns a choice into what a chat can really start with. */
export function resolve({ projects, agents }: Pick<ClientState, 'projects' | 'agents'>, choice: Choice): Start {
  const project = projects.find((one) => one.id === choice.projectId) ?? (choice.studio ? null : (ownProjects(projects).at(-1) ?? null));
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
    repositories: (project?.id === choice.projectId && choice.repositories) || (project?.repositories ?? []),
    limit: choice.stop ? choice.stop.at : newChatLimit.get(),
    withSpecialists: choice.withSpecialists,
    ...(choice.workersMode !== undefined && { workersMode: choice.workersMode }),
  };
}
