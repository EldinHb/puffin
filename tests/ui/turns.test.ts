import { expect, test } from 'vitest';
import type { Item, Turn, Usage } from '../../src/protocol/index.ts';
import { otherModels, totalUse } from '../../src/ui/chat/turns.ts';

const turns = (...all: (Partial<Usage> | null)[]) =>
  all.map((usage) => ({ usage: usage && { inputTokens: 0, cachedTokens: 0, outputTokens: 0, dollars: null, ...usage } }) as Turn);

test('the use of a chat is the sum of its turns, each counted once', () => {
  expect(totalUse(turns())).toBeNull();
  expect(totalUse(turns(null))).toBeNull();
  const sum = totalUse(turns({ inputTokens: 10, outputTokens: 1, dollars: 0.02 }, null, { inputTokens: 5, cachedTokens: 3, dollars: 0.03 }, { inputTokens: 1 }));
  expect(sum).toMatchObject({ inputTokens: 16, cachedTokens: 3, outputTokens: 1 });
  expect(sum!.dollars).toBeCloseTo(0.05);
  expect(totalUse(turns({ inputTokens: 1 }))!.dollars).toBeNull();
});

test('a sum says that it is not complete when a finished turn has tokens but no price', () => {
  const [known, unknown] = turns({ inputTokens: 1, dollars: 0.02 }, { inputTokens: 1 }) as [Turn, Turn];
  const isPartial = (...all: Turn[]) => totalUse(all)!.isPartial;
  expect(isPartial(known, known)).toBe(false);
  expect(isPartial(known, unknown)).toBe(true);
  expect(isPartial(unknown, known)).toBe(true);
  expect(isPartial(known, { ...unknown, state: 'working' })).toBe(false); // Its price comes at the end.
  expect(isPartial(known, { ...known, usage: null })).toBe(false); // It used nothing.
});

test('only models that were not chosen are named', () => {
  const plan = [{ kind: 'plan' }] as Item[];
  const say = (chosenModel: string | null, models: string[], items: Item[] = []) => otherModels({ chosenModel, models } as Turn, items);
  expect(say('Haiku', ['Haiku'], plan)).toBeNull();
  expect(say('Haiku', [])).toBeNull();
  expect(say(null, ['Haiku'])).toBeNull(); // From before it was kept.
  expect(say('Haiku', ['Sonnet'], plan)).toBe('Planned with Sonnet');
  expect(say('Haiku', ['Sonnet', 'Haiku'], plan)).toBe('Planned with Sonnet');
  expect(say('Haiku', ['Sonnet'])).toBe('Used Sonnet');
  expect(say('Opus', ['Opus', 'Sonnet'], plan)).toBe('Also used Sonnet'); // A helper agent.
  expect(say('Opus', ['Opus', 'Sonnet', 'Haiku'])).toBe('Also used Sonnet and Haiku');
});
