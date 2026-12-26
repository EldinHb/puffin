import { expect, test } from 'vitest';
import { nameFrom } from '../../src/ui/studio/names.ts';

test('a new plugin is called after the first words of the user, as long as the engine takes', () => {
  expect(nameFrom('Tide times')).toBe('Tide times');
  expect(nameFrom('  A panel, with the\nlargest files')).toBe('A panel');
  expect(nameFrom('Show how large each build of this app got since last week')).toBe('Show how large each build of this app');
  expect(nameFrom('x'.repeat(90))).toHaveLength(40);
  expect(nameFrom('…')).toBe('…');
  expect(nameFrom(' ?! ')).toBe('New plugin');
  for (const text of ['Show how large each build of this app got since', 'a '.repeat(60), '🐧'.repeat(50)]) expect([...nameFrom(text)].length).toBeLessThanOrEqual(40);
});
