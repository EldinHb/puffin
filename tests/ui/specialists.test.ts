import { expect, test } from 'vitest';
import type { Agent, Specialist } from '../../src/protocol/index.ts';
import { aboutOf, EMPTY, effortsFor, lookOfSpecialist, modelName, withAgentOf } from '../../src/ui/team/specialists.ts';

const efforts = (...names: string[]) => names.map((name) => ({ id: name.toLowerCase(), name }));
const model = (name: string, strength: 'strong' | 'everyday' | undefined, own = efforts('Low', 'High')) => ({ id: name, name, efforts: own, defaultEffortId: null, hasPrice: true, withoutModes: [], ...(strength && { strength }) });
const agent = (id: string, name: string, models: ReturnType<typeof model>[]) => ({ id, name, problem: null, models }) as unknown as Agent;
const AGENTS = [agent('a', 'Ada', [model('Big', 'strong'), model('Small', 'everyday', []), model('Old', undefined, efforts('Max'))]), agent('b', 'Bo', [model('Only', undefined, efforts('Medium'))])];
const one = (change: Partial<Specialist> = {}): Specialist => ({ ...EMPTY, id: 'own', name: 'Maps', isOn: true, from: 'user', isChanged: false, ...change });

test('a specialist says who does it, with which model, and whether it may change files', () => {
  expect(aboutOf(AGENTS, one({ model: 'strong', effortId: 'high', mayChange: true }))).toBe('Uses the same agent as your chat · strongest model, high effort · can change files');
  expect(aboutOf(AGENTS, one({ agent: 'another', effortId: null }))).toBe('Uses a different agent than the one that wrote the code · everyday model, default effort · cannot change files');
  expect(aboutOf(AGENTS, one({ agent: 'a', model: 'Old', effortId: 'max' }))).toBe('Uses Ada · Old, max effort · cannot change files');
  // The agent and its model are gone, and so is the name of the effort.
  expect(aboutOf([], one({ agent: 'c', model: 'New', effortId: 'high' }))).toBe('Uses an agent that is not there · New, high effort · cannot change files');
});

test('the efforts are those of the model it would get', () => {
  const names = (change: Partial<Specialist>) => effortsFor(AGENTS, one(change)).map(({ name }) => name);
  expect(names({ model: 'strong' })).toEqual(['Low', 'High']);
  expect(names({ model: 'everyday' })).toEqual([]);
  expect(names({ agent: 'a', model: 'Old' })).toEqual(['Max']);
  expect(names({ agent: 'b', model: 'strong' })).toEqual(['Medium']); // It has no strong one, so its own.
});

test('another agent does not keep a model that it does not have', () => {
  expect(withAgentOf(one({ agent: 'a', model: 'Old' }), 'b')).toMatchObject({ agent: 'b', model: 'strong' });
  expect(withAgentOf(one({ agent: 'a', model: 'Old' }), 'a')).toMatchObject({ model: 'Old' });
  expect(withAgentOf(one({ model: 'everyday' }), 'b')).toMatchObject({ model: 'everyday' });
  expect(modelName(AGENTS, one({ agent: 'a', model: 'Old' }))).toBe('Old');
});

test('the picture belongs to the specialist, whatever it is called now', () => {
  expect(lookOfSpecialist('designer', 'UX')).toEqual({ shape: 'b', icon: 'palette' });
  expect(lookOfSpecialist('plants/names', 'Plant names')).toEqual({ shape: 'd', icon: 'description' });
  expect(lookOfSpecialist('own-1', 'Our screens').shape).toBe(lookOfSpecialist('own-1', 'Maps').shape);
  expect(lookOfSpecialist('own-1', 'Our screens').icon).toBe('web');
});
