import type { Chosen } from '../../../plugins/git/contract.ts';
import { agentItems, Chip, effortItems, modelItems } from '../../chat/Composer.tsx';
import { effortName } from '../../chat/models.ts';
import { shortName } from '../../lib/text.ts';
import { engineState, useEngine } from '../../client.ts';
import { openMenu, type MenuItem } from '../../shell/state.ts';
import { watches } from './github.ts';

/** Which agent works on pull requests, or null for `without`. One that cannot do that says why. */
export function AgentChips({ label, without, now, onChange }: { label: string; without: string; now: Chosen | null; onChange: (chosen: Chosen | null) => void }) {
  const agents = useEngine((state) => state.agents);
  const notWith = watches.use({}).value?.notWith ?? [];
  const agent = agents.find(({ id }) => id === now?.agentId);
  const model = agent?.models.find(({ id }) => id === now?.modelId);
  const pick = (agentId: string) => {
    const next = engineState().agents.find(({ id }) => id === agentId);
    const first = next?.models.find(({ id }) => id === next.defaultModelId) ?? next?.models[0];
    if (next && first) onChange({ agentId, modelId: first.id, effortId: first.defaultEffortId });
  };
  const items = (): MenuItem[] => [
    { text: without, checked: !now, run: () => onChange(null) },
    ...agentItems(now?.agentId ?? '', pick)().map((item) => {
      if (!('id' in item)) return item;
      const one = engineState().agents.find(({ id }) => id === item.id);
      return { ...item, cannot: notWith.find(({ agentId }) => agentId === item.id)?.reason ?? one?.problem?.message ?? null };
    }),
  ];
  const name = agent?.name ?? now?.agentId ?? without;
  return (
    <div className="chips">
      <Chip label={`${label}: ${name}`} onOpen={(anchor) => openMenu(anchor, label, items)}>
        {name}
      </Chip>
      {now && agent && (
        <Chip label={`Model: ${model?.name ?? now.modelId}`} onOpen={(anchor) => openMenu(anchor, 'Model', modelItems(anchor, agent, now.modelId, (modelId) => onChange({ agentId: agent.id, modelId, effortId: agent.models.find(({ id }) => id === modelId)?.defaultEffortId ?? null })))}>
          {shortName(model?.name ?? now.modelId)}
        </Chip>
      )}
      {now && agent && model && model.efforts.length > 0 && (
        <Chip label={`Effort: ${effortName(agent, model.id, now.effortId)}`} onOpen={(anchor) => openMenu(anchor, 'Effort', effortItems(agent, model.id, now.effortId, (effortId) => onChange({ ...now, effortId })))}>
          {effortName(agent, model.id, now.effortId)}
        </Chip>
      )}
    </div>
  );
}
