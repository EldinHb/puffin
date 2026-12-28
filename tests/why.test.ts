import { expect, test } from 'vitest';
import { whoAndWhy } from '../src/ui/chat/why.ts';

test('a question says who asks, and why', () => {
  expect(whoAndWhy('Puffin', { reason: 'It pushes to a remote. After a yes it goes out under your name.' })).toBe('Puffin asks this, because it pushes to a remote. After a yes it goes out under your name.');
  expect(whoAndWhy('Puffin', { reason: 'Puffin cannot read this command with certainty.' })).toBe('Puffin asks this. Puffin cannot read this command with certainty.');
  expect(whoAndWhy('Puffin', { reason: null })).toBe('Puffin asks this, because this chat asks first in its mode.');
  // Who works in a team has the mode of that, and not of the chat in which the card stands.
  expect(whoAndWhy('Puffin', { reason: null }, true)).toBe('Puffin asks this, because this team asks first in its mode.');
  expect(whoAndWhy('Claude Code', { reason: null, byAgent: true })).toBe('Claude Code asks this before it goes on.');
  // Its words stay its own.
  expect(whoAndWhy('Claude Code', { reason: 'It may delete files.', byAgent: true })).toBe('Claude Code asks this. It may delete files.');
});
