import { expect, test } from 'vitest';
import type { Chat, Item, Turn, Usage } from '../../src/protocol/index.ts';
import { otherModels, totalUse } from '../../src/ui/chat/turns.ts';

const turns = (...all: (Partial<Usage> | null)[]) =>
  all.map((use) => ({ usage: use && usage(use) }) as Turn);

const usage = (use: Partial<Usage>): Usage => ({ inputTokens: 0, cachedTokens: 0, outputTokens: 0, dollars: null, ...use });
const chat = (used: Partial<Usage> | null, ...all: Turn[]) => ({ chat: { used: used && usage(used) } as Chat, turns: all });

test('the use of a chat is what the engine counted, with the turn that is going on', () => {
  const [turn] = turns({ inputTokens: 5, dollars: 0.03 }) as [Turn];
  expect(totalUse(chat(null))).toBeNull();
  expect(totalUse(chat({ inputTokens: 10, dollars: 0.02 }, { ...turn, state: 'done' }))).toMatchObject({ inputTokens: 10, dollars: 0.02 });
  const sum = totalUse(chat({ inputTokens: 10, dollars: 0.02 }, { ...turn, state: 'working' }))!;
  expect(sum.inputTokens).toBe(15);
  expect(sum.dollars).toBeCloseTo(0.05);
});

test('a sum says that it is not complete when a finished turn has tokens but no price', () => {
  const [known, unknown] = turns({ inputTokens: 1, dollars: 0.02 }, { inputTokens: 1 }) as [Turn, Turn];
  const isPartial = (...all: Turn[]) => totalUse(chat({ dollars: 0.02 }, ...all))!.isPartial;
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
