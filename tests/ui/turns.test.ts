import { expect, test } from 'vitest';
import type { Turn, Usage } from '../../src/protocol/index.ts';
import { totalUse } from '../../src/ui/chat/turns.ts';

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
