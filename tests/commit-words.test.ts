import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { EnginePlugin, Host } from '../src/plugin-api/index.ts';
import { Manifest, type Source } from '../src/protocol/index.ts';
import { agentThat, eventually, start, stop } from './engine-client.ts';
import { accept, begin, copiesOf, git, home, result, settled, startReal, type Begun } from './worktree-client.ts';

// When the agent proposes no commit message, it is made of what the user wrote, and never of what others or Puffin did.

let host: Host;
const plugin: EnginePlugin = {
  manifest: Manifest.parse({ id: 'test', name: 'Test', description: '', version: '1', api: 1, permissions: [] }),
  contract: { calls: {}, topics: {} },
  start(given) {
    host = given;
    return { calls: {}, topics: {}, stop() {} };
  },
};
const source: Source = { kind: 'pull-request', url: 'https://github.com/a/b/pull/1', repository: 'a/b', number: 1, title: 'Theirs' };
const message = (begun: Begun) => result(begun).repositories[0]!.message;

test('a commit has the words of the user, also after a turn of a plugin or about the comments of others', async () => {
  stop();
  await startReal([plugin]);
  const begun = await begin('echo mine > mine.txt');
  await accept(begun);
  expect(git('log', '-1', '--format=%s')).toBe('echo mine > mine.txt');
  // Words of others, which the agent gets after the instructions of Puffin.
  host.chats.goOn(begun.chatId, { text: 'noor: my secret comment', source, instructions: 'echo theirs > theirs.txt' });
  await settled(begun.client, begun.chatId, 2);
  expect(message(begun)).toBe('echo mine > mine.txt');
  await accept(begun);
  // What Puffin asks for the user with a button.
  host.chats.ask(begun.chatId, 'echo asked > asked.txt');
  await settled(begun.client, begun.chatId, 3);
  expect(message(begun)).toBe('echo mine > mine.txt');
  await accept(begun);
  expect(git('log', '--format=%B')).not.toMatch(/secret|theirs|asked/);

  await begun.say('echo last > last.txt');
  expect(message(begun)).toBe('echo last > last.txt');
});

test('a scheduled run has the text of the schedule, which the user wrote', async () => {
  stop();
  await startReal([plugin]);
  const { client } = await begin('true');
  const [project] = client.state.projects;
  const chatId = await host.chats.start({ projectId: project!.id, agentId: 'fake', modelId: 'fake-large', effortId: 'high', limit: null, text: 'echo run > run.txt' }, { title: 'Packages, Monday', schedule: { id: 's', name: 'Packages' } });
  await eventually(() => expect(client.state.chats.get(chatId)).toBeDefined());
  await settled(client, chatId, 1);
  expect(message({ client, chatId, say: () => Promise.resolve() })).toBe('echo run > run.txt');
});

test('a message with only a file does not put its name in a commit', async () => {
  let count = 0;
  stop();
  await start(0, agentThat((input, events) => {
    events.session('talk');
    writeFileSync(join(input.repositories[0].folder, 'made.txt'), String(++count));
    return Promise.resolve();
  }), undefined, (store, queue) => copiesOf(store, queue));
  const given = ['Salary of Kim 2027.txt', 'Other.txt'].map((name) => join(home, name));
  for (const path of given) writeFileSync(path, 'Hello');
  const one = await begin('', {}, undefined, given.slice(0, 1));
  expect(one.client.chat(one.chatId).chat.title).toBe('Salary of Kim 2027.txt');
  expect(message(one)).toBe('Work on the added file');
  expect(message(await begin('', {}, undefined, given))).toBe('Work on the added files');
  // The words of the user come first, and so does a title that they gave.
  await one.client.ask('updateChat', { chatId: one.chatId, title: 'Pay round' });
  await accept(one);
  const { file } = await one.client.ask('addFile', { file: { from: given[1]! } });
  await one.client.ask('sendMessage', { chatId: one.chatId, text: '', files: [file.id] });
  await settled(one.client, one.chatId, 2);
  expect(message(one)).toBe('Pay round');
  await accept(one);
  await one.say('Correct the sums');
  expect(message(one)).toBe('Correct the sums');
});
