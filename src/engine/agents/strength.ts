import type { AgentModel, Strength } from '../../protocol/index.ts';

/**
 * Which model of an agent is for hard work, and which for all else. The first one that the agent offers counts, so a new model goes in
 * front. When none is there, the specialist gets the agent’s own default, and Puffin works on. The names are those that the installed
 * programs gave on 28 December 2026: `supportedModels` of Claude Code 2.1.358, `model/list` of Codex 0.177.4 and `agy models`.
 *
 * `claude` keeps "opus" and "sonnet" for the newest of each. Codex says itself which one is “most capable” and which is “for coding and
 * everyday work”. `agy` says nothing of the kind, so there the price decides. "fable" is above "opus", and costs more than a specialist should by itself.
 */
const KNOWN: Record<string, Record<Strength, string[]>> = {
  claude: { strong: ['opus'], everyday: ['sonnet'] },
  codex: { strong: ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6-astra'], everyday: ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol'] },
  antigravity: { strong: ['gemini-4-carbon'], everyday: ['gemini-4-neon'] },
};

export function withStrength(agentId: string, models: AgentModel[], known: Record<Strength, string[]> | undefined = KNOWN[agentId]): AgentModel[] {
  const first = (strength: Strength) => known?.[strength].find((id) => models.some((one) => one.id === id));
  const [strong, everyday] = [first('strong'), first('everyday')];
  return models.map((one) => (one.id === strong ? { ...one, strength: 'strong' } : one.id === everyday ? { ...one, strength: 'everyday' } : one));
}
