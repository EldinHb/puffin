import { expect, test } from 'vitest';
import { wordsToKeep } from '../src/ui/chat/keep.ts';

test('of a message that is kept in view the first question shows, or what the user selected', () => {
  const said = 'The page asks for all readings at once. That is about 2 MB.\nIs that fine on a phone, or should I load one day at a time? Tell me later.\nAnd what of v1.2?';
  expect(wordsToKeep(said, '')).toBe('Is that fine on a phone, or should I load one day at a time?');
  expect(wordsToKeep(said, '  about 2 MB ')).toBe('about 2 MB');
  expect(wordsToKeep('Done. All tests pass.', '')).toBe('Done.');
  expect(wordsToKeep('', '')).toBe('This message');
  expect(wordsToKeep('x'.repeat(900), '')).toHaveLength(500);
});
