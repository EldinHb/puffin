import { expect, test, vi } from 'vitest';
import { accept, begin, copy, read, result } from './worktree-client.ts';

vi.mock('../src/engine/setup-notes.ts', () => ({ withWorkOfSetup: () => Promise.reject(new Error('no')) }));

test('a note that cannot be made does not hold up the end of a turn: the card is there, says so, and can be accepted', async () => {
  const begun = await begin('echo agent >> a.txt', { setup: 'echo setup >> a.txt' });
  expect(result(begun)).toMatchObject({ state: 'open', problem: null, repositories: [{ files: [{ path: 'a.txt' }], notes: ['Puffin could not look at everything here, so other files can have what the setup changed too.'] }] });
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('a.txt')).toBe(read('a.txt', copy(begun).folder));
});
