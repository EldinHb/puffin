import { expect, test } from 'vitest';
import type { Item } from '../src/protocol/index.ts';
import { isSameAnswer } from '../src/ui/lib/same-answer.ts';

// An answer whose reply got lost, against how the question ended.

const item = (parts: Record<string, unknown>) => ({ id: 'i', state: 'answered', ...parts }) as unknown as Item;
const ids = { chatId: 'c', turnId: 't', itemId: 'i' };

test('a denial did not count when another device allowed it, nor a wider answer than was given', () => {
  const allowed = item({ kind: 'approval', allowed: true, forProject: false });
  expect(isSameAnswer('answerApproval', { ...ids, allowed: false }, allowed)).toBe(false);
  expect(isSameAnswer('answerApproval', { ...ids, allowed: true }, allowed)).toBe(true);
  expect(isSameAnswer('answerApproval', { ...ids, allowed: true, forProject: true }, allowed)).toBe(false);
  expect(isSameAnswer('answerApproval', { ...ids, allowed: true, forChat: true }, allowed)).toBe(false);
  expect(isSameAnswer('answerApproval', { ...ids, allowed: true, forChat: true }, item({ kind: 'approval', allowed: true, forProject: false, wasForChat: true }))).toBe(true);
});

test('what ended without an answer was not answered', () => {
  expect(isSameAnswer('answerApproval', { ...ids, allowed: false }, { ...item({ kind: 'approval', allowed: false, forProject: false }), state: 'expired' } as unknown as Item)).toBe(false);
});

test('a question has the same choices and text', () => {
  const answered = item({ kind: 'question', answer: { choices: ['a', 'b'], text: null } });
  const given = (choices: string[], text: string | null = null) => isSameAnswer('answerQuestion', { ...ids, choices, text }, answered);
  expect(given(['b', 'a'])).toBe(true);
  expect(given(['a'])).toBe(false);
  expect(given(['a', 'b'], 'more')).toBe(false);
});
