import { beforeAll, expect, test, vi } from 'vitest';
import { ChangedRepository, type ResultItem } from '../../src/protocol/index.ts';

let messages: typeof import('../../src/ui/chat/messages.ts');
beforeAll(async () => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('addEventListener', () => {});
  messages = await import('../../src/ui/chat/messages.ts');
});

const one = (repositoryId: string, message: string, isAccepted = false) =>
  ChangedRepository.parse({ repositoryId, files: [], tests: null, gaps: [], message, accepted: isAccepted ? { commit: 'c', branch: 'main' } : null });
const result = (...repositories: ChangedRepository[]) => ({ chatId: 'c', repositories }) as ResultItem;
const shape = (item: ResultItem) => messages.messageGroups(item).map((group) => group.map(({ repositoryId }) => repositoryId));

test('one message for all that get the same, and one each when they differ', () => {
  expect(shape(result(one('web', 'a'), one('api', 'a')))).toEqual([['web', 'api']]);
  expect(shape(result(one('web', 'a'), one('api', 'b')))).toEqual([['web'], ['api']]);
  expect(shape(result(one('web', 'a', true), one('api', 'b')))).toEqual([['api']]);
});

test('only what the user changed goes along, until the agent proposes something else', () => {
  const { changedMessages, forgetMessages, writeMessage } = messages;
  const item = result(one('web', 'a'), one('api', 'b'));
  expect(changedMessages(item)).toEqual([]);
  writeMessage('c', [item.repositories[1]!], 'mine');
  expect(changedMessages(item)).toEqual([{ repositoryId: 'api', message: 'mine' }]);
  expect(changedMessages(result(one('web', 'a'), one('api', 'new')))).toEqual([]);
  writeMessage('c', [item.repositories[1]!], 'b');
  expect(changedMessages(item)).toEqual([]);
  writeMessage('c', item.repositories, '');
  expect(changedMessages(item)).toHaveLength(2);
  forgetMessages('c');
  expect(changedMessages(item)).toEqual([]);
});
