import { expect, test } from '@playwright/test';
import { askSealed } from './sealed.ts';

// What a plugin asks an agent reaches nothing else of the user. It fails when a later `claude` no longer holds to an option that says so.
// It changes the environment of its own process, so these go one after another.
test.describe.configure({ mode: 'serial' });

test('the model gets no tool, and nothing of the user but the address that the answer then does not have', async () => {
  const { answered, problem, asked, started } = await askSealed('answers');
  expect({ text: answered?.text, problem, started }).toEqual({ text: 'Moss is green.', problem: null, started: [] });
  expect(asked.map(({ tools }) => tools)).toEqual([[]]); // One request: not one more for a title either.
  expect(asked[0]!.text).not.toMatch(/SECRET-/);
  expect(asked[0]!.text).not.toContain('Primary working directory');
  expect((await askSealed('says the address')).answered?.text).toBe('It is (your email address), or (your email address).');
});

test('a model that wants a tool all the same gets none, and one that hangs is stopped', async () => {
  const wants = await askSealed('wants a tool');
  expect(wants.started).toEqual([]);
  expect(wants.answered).toBeNull();
  expect(await askSealed('hangs')).toMatchObject({ answered: null, problem: 'TimeoutError' });
});
