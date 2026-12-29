import type { Agent, AgentModel } from '../../protocol/index.ts';

/** "Opus 5.6" is version 5.6 of Opus. A name without a number has no older versions. */
function read(name: string) {
  const found = /^(.*?)\s*(\d+(?:\.\d+)*)(.*)$/.exec(name);
  return found && { family: found[1]! + found[3]!, version: found[2]!.split('.').map(Number) };
}

function isNewer(a: number[], b: number[]) {
  const at = a.findIndex((part, index) => part !== (b[index] ?? 0));
  return at !== -1 && a[at]! > (b[at] ?? 0);
}

/** Of each family the newest version is current. Both lists keep the order of the agent. */
export function splitModels(models: AgentModel[]): { current: AgentModel[]; older: AgentModel[] } {
  const newest = new Map<string, number[]>();
  for (const { name } of models) {
    const own = read(name);
    if (own && isNewer(own.version, newest.get(own.family) ?? [-1])) newest.set(own.family, own.version);
  }
  const isOlder = ({ name }: AgentModel) => {
    const own = read(name);
    return own !== null && isNewer(newest.get(own.family)!, own.version);
  };
  return { current: models.filter((model) => !isOlder(model)), older: models.filter(isOlder) };
}

export const DEFAULT_EFFORT = 'Default effort';
export const effortName = (agent: Agent, modelId: string, effortId: string | null) =>
  agent.models.find((model) => model.id === modelId)?.efforts.find((effort) => effort.id === effortId)?.name ?? DEFAULT_EFFORT;
