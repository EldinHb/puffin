import { expect, test } from 'vitest';
import type { ChatState, Program } from '../../src/protocol/index.ts';
import { howMany, programCount, programsOf, since } from '../../src/ui/chat/programs.ts';
import { aChat } from '../records.ts';

const program = (id: string, chatId: string, startedAt: number): Program => ({ id, chatId, command: id, startedAt, ports: [] });
const state = (id: string, title: string, programs?: Program[]): ChatState => ({ chat: aChat(id, 'p', { title }), loaded: true, turns: [], items: [], ...(programs && { programs }) });

test('a chat shows what its whole team left running, oldest first and with who started it', () => {
  const alone = state('lead', 'Lead', [program('web', 'lead', 2)]);
  expect(programsOf(alone).map(({ id, by }) => [id, by])).toEqual([['web', null]]);
  const lead: ChatState = { ...alone, team: { workers: [state('a', 'Backend', [program('api', 'a', 1), program('job', 'a', 3)]), state('b', 'Tests')], tasks: [], messages: null } };
  expect(programsOf(lead).map(({ id, chatId, by }) => [id, chatId, by])).toEqual([['api', 'a', 'Backend'], ['web', 'lead', null], ['job', 'a', 'Backend']]);
  expect([programCount(lead), programCount(alone), programCount(state('c', 'C'))]).toEqual([3, 1, 0]);
  expect([1, 3].map(howMany)).toEqual(['A program is running', '3 programs are running']);
});

test('since when: the time, and the day when that was another one', () => {
  const today = new Date();
  today.setHours(9, 5, 0, 0);
  expect(since(today.getTime())).toBe('since 09:05');
  expect(since(new Date(2020, 0, 31, 9, 5).getTime())).toBe('since 31 Jan, 09:05');
});
