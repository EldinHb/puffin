import { expect, test } from 'vitest';
import type { Item } from '../src/protocol/index.ts';
import { saidIn } from '../src/ui/chat/turns.ts';

const item = (id: string, kind: Item['kind'], allowed: boolean | null = null) => ({ id, kind, allowed }) as Item;

test('what the user allowed in a row is one list, and what was refused or waits stays on its own', () => {
  const items = [item('1', 'approval', true), item('2', 'step'), item('3', 'approval', true), item('4', 'approval', false), item('5', 'approval', true), item('6', 'text'), item('7', 'approval', true), item('8', 'approval')];
  expect(saidIn(items).map((one) => (Array.isArray(one) ? one.map(({ id }) => id) : one.id))).toEqual([['1', '3'], '4', ['5'], '6', ['7'], '8']);
});
