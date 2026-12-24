import { expect, test } from 'vitest';
import type { Agent, AgentMode } from '../../src/protocol/index.ts';
import { modesAfterPlan, modesFor, nextMode, startingMode } from '../../src/ui/chat/modes.ts';

const modes = (['ask', 'edits', 'plan', 'auto', 'full'] as const).map((kind): AgentMode => ({ id: kind, kind, name: kind, description: '' }));
const agent = (defaultModeId: string): Agent => ({
  id: 'one',
  name: 'One',
  models: [
    { id: 'all', name: 'All', efforts: [], defaultEffortId: null, hasPrice: true, withoutModes: [] },
    { id: 'few', name: 'Few', efforts: [], defaultEffortId: null, hasPrice: true, withoutModes: [{ modeId: 'auto', reason: 'It cannot judge.' }] },
  ],
  defaultModelId: 'all',
  modes,
  defaultModeId,
  problem: null, warnings: [], takesMessages: true,
});

test('a mode the model does not have stays in the list, with the reason', () => {
  expect(modesFor(agent('edits'), 'few').map(({ id, cannot }) => [id, cannot])).toContainEqual(['auto', 'It cannot judge.']);
  expect(modesFor(agent('edits'), 'all').every(({ cannot }) => cannot === null)).toBe(true);
});

test('a mode for between two turns waits for the end of a turn, unless the chat is in it', () => {
  const one = { ...agent('edits'), modes: modes.map((mode) => ({ ...mode, onlyBetweenTurns: mode.id === 'auto' })) };
  const cannot = (duringTurnIn: string | null) => modesFor(one, 'all', duringTurnIn).filter(({ cannot }) => cannot).map(({ id }) => id);
  expect([null, 'edits', 'auto'].map(cannot)).toEqual([[], ['auto'], []]);
  expect(nextMode(modesFor(one, 'all', 'plan'), 'plan')?.id).toBe('ask');
  expect(modesAfterPlan(one, 'all').all.map(({ id }) => id)).toContain('auto');
});

test('a new chat starts in the chosen mode, or else the default, and the most careful one when the model does not have it', () => {
  expect(startingMode(agent('edits'), 'all', 'plan')).toBe('plan');
  expect(startingMode(agent('full'), 'all', null)).toBe('full');
  expect(startingMode(agent('auto'), 'few', null)).toBe('ask');
  expect(startingMode(agent('full'), 'few', 'auto')).toBe('ask');
});

test('going round never lands on full access or on what the model lacks, and leads out of full access', () => {
  const round = (modelId: string, from: string) => {
    const seen = [from];
    for (let at = 0; at < 5; at++) seen.push(nextMode(modesFor(agent('edits'), modelId), seen.at(-1)!)!.id);
    return seen;
  };
  expect(round('all', 'ask')).toEqual(['ask', 'edits', 'plan', 'auto', 'ask', 'edits']);
  expect(round('few', 'full')).toEqual(['full', 'ask', 'edits', 'plan', 'ask', 'edits']);
});

test('after a plan the default is proposed, but never full access', () => {
  const after = (defaultModeId: string, modelId = 'all') => modesAfterPlan(agent(defaultModeId), modelId);
  expect(after('ask').proposed?.id).toBe('ask');
  expect(after('full').proposed?.id).toBe('edits');
  expect(after('plan').proposed?.id).toBe('edits');
  expect(after('auto', 'few').proposed?.id).toBe('edits');
  expect(after('edits', 'few').all.map(({ id }) => id)).toEqual(['ask', 'edits', 'full']);
});
