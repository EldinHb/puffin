import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { AgentTool } from '../src/plugin-api/index.ts';
import { LOOK_TOOL } from '../src/engine/looks.ts';
import type { LookItem } from '../src/protocol/index.ts';
import { agentThat, eventually, start, stop } from './engine-client.ts';
import { begin, copiesOf, git, read, write } from './worktree-client.ts';

// A specialist that looks at the real copy of its lead.

const ask = async (tools: AgentTool[]) => (await tools.find(({ name }) => name === LOOK_TOOL)!.call({ specialist: 'Designer', question: 'Clear?', why: 'x' } as never)) as string;

async function look(meanwhile: (folder: string) => void) {
  stop();
  let heard = '';
  const agent = agentThat(async (input) => {
    const [{ folder }] = input.repositories;
    if (input.isLook) {
      meanwhile(folder);
      await input.tools![0]!.call({ answer: `I saw ${read('a.txt', folder)}in ${folder}` } as never);
    } else {
      write('a.txt', 'not committed\n', folder);
      heard = await ask(input.tools!);
    }
  });
  await start(0, { ...agent, onlyLooks: true }, undefined, copiesOf);
  const { client, chatId, say } = await begin('Go.');
  const { chat, items } = client.chat(chatId);
  return { item: items.find((one): one is LookItem => one.kind === 'look')!, folder: chat.repositories[0]!.worktree!.folder, heard, items, client, chatId, say };
}

test('it sees the work of the lead as it is now, and leaves nothing behind', async () => {
  const { item, folder, heard, items, client, chatId } = await look(() => {});
  expect(item).toMatchObject({ state: 'done', changed: [] });
  expect(item.answer).toBe(`I saw not committed\nin ${folder}`);
  expect(heard).not.toContain('changed while');
  expect(items.filter(({ kind }) => kind === 'result')).toHaveLength(1);
  expect(client.chat(chatId).team!.workers[0]!.items.map(({ kind }) => kind)).toEqual(['text']);
  expect(git('branch', '--format=%(refname:short)').trim()).toBe('main');
});

test('what changed while it looked is named', async () => {
  const { item, heard } = await look((folder) => writeFileSync(join(folder, 'b.txt'), 'by a program of the lead\n'));
  expect(item).toMatchObject({ state: 'done', changed: ['b.txt'] });
  expect(heard).toContain('These files changed while Designer looked, so what it says about them can be old: b.txt.');
});

test('going back takes what came later away, and a look alone makes no team of the chat', async () => {
  const { client, chatId, say } = await look(() => {});
  await say('Again.');
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'look')).toHaveLength(2);
  await client.ask('rewind', { chatId, turnId: client.chat(chatId).turns[1]!.id });
  await eventually(() => expect(client.chat(chatId).turns).toHaveLength(1));
  expect(client.chat(chatId).chat.team).toBeUndefined();
  expect(client.chat(chatId).items.filter(({ kind }) => kind === 'look')).toMatchObject([{ state: 'done' }]);
  await say('Once more.');
  expect(client.chat(chatId).items.findLast(({ kind }) => kind === 'look')).toMatchObject({ state: 'done' });
});
