import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Studio } from '../src/engine/studio.ts';
import type { Chat } from '../src/protocol/index.ts';
import { eventually, firstOf, online, type TestClient } from './engine-client.ts';
import { accept, gitIn, home, inputs, settled } from './worktree-client.ts';

// Plugin Studio with real copies and real git.

async function begin(text: string, setup: string | null = null) {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const { projectId } = await client.ask('startStudio', { name: 'Tide times', from: null });
  await eventually(() => expect(client.state.projects.some(({ id }) => id === projectId)).toBe(true));
  const { id: repositoryId, folder } = firstOf(client, projectId);
  if (setup) await client.ask('updateRepository', { repositoryId, setup });
  return { projectId, folder, ...(await chatIn(client, projectId, text)) };
}

async function chatIn(client: TestClient, projectId: string, text: string) {
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text });
  await settled(client, chatId, 1);
  return { client, chatId, say: async (more: string) => {
    const count = client.chat(chatId).turns.length;
    await client.ask('sendMessage', { chatId, text: more });
    await settled(client, chatId, count + 1);
  } };
}

test('only what belongs to the plugin is installed: not what git ignores or the setup made, and what the plugin misses of it is said', async () => {
  const setup = 'mkdir node_modules; i=0; while [ $i -lt 2100 ]; do : > node_modules/$i.js; i=$((i+1)); done; echo made > made.js; echo made > quiet.js; echo made > own.js';
  const { client, chatId } = await begin(`echo node_modules/ > .gitignore; echo secret.txt >> .gitignore; echo x > secret.txt; echo "import './made.js';" >> main.js; echo 1 > more.js; echo mine > own.js`, setup);
  const { proposal } = await client.ask('lookAtStudio', { chatId });
  // plugin.json, main.html, main.js, example.json, more.js, .gitignore itself, and own.js, of which the agent made something else.
  expect(proposal.files).toBe(7);
  expect(proposal.findings.filter(({ where }) => /made|quiet|secret|node_modules/.test(where))).toEqual([{ level: 'warning', where: 'made.js', message: expect.stringContaining('main.js names it') as string }]);
});

test('a file of the plugin that is as the setup left it is said, because Accept leaves that out', async () => {
  const { client, chatId, say } = await begin('echo 1 > more.js', 'echo "// setup" >> main.js; echo "<!-- setup -->" >> main.html');
  const found = async () => (await client.ask('lookAtStudio', { chatId })).proposal.findings.filter(({ message }) => message.includes('setup'));
  expect(await found()).toEqual([{ level: 'warning', where: 'main.html', message: 'main.html, main.js are as the setup of the project left them. Accept leaves that out.' }]);
  // What the agent changed too goes in with Accept.
  await say('echo "// agent" >> main.js');
  expect(await found()).toEqual([{ level: 'warning', where: 'main.html', message: 'main.html is as the setup of the project left it. Accept leaves that out.' }]);
});

test('without a name for git, Accept works in the project of a plugin, and nothing of the user’s own settings changes', async () => {
  const own = join(home, '.gitconfig');
  writeFileSync(own, '[init]\n\tdefaultBranch = main\n');
  const before = readFileSync(own, 'utf8');
  const { folder, projectId, ...begun } = await begin('echo 1 > more.js');
  expect(await accept(begun)).toMatchObject({ ok: true });
  const last = () => gitIn(folder, 'log', '-1', '--format=%an <%ae> %cn');
  expect(last()).toBe('Puffin <puffin@localhost> Puffin');
  expect(gitIn(folder, 'log', '-1', '--format=%s')).toBe('echo 1 > more.js');
  expect(gitIn(folder, 'show', 'main:more.js')).toBe('1');
  expect(readFileSync(own, 'utf8')).toBe(before);

  // Once the user has a name, that one counts.
  writeFileSync(own, `${before}[user]\n\tname = Ada\n\temail = ada@example.com\n`);
  expect(await accept(await chatIn(begun.client, projectId, 'echo 2 > more.js'))).toMatchObject({ ok: true });
  expect(last()).toBe('Ada <ada@example.com> Ada');
  expect(readFileSync(join(folder, '.git/config'), 'utf8')).not.toContain('puffin@localhost');
});

test('the notes speak of the tools of the Studio only to an agent that has them', async () => {
  const { projectId, client } = await begin('true');
  expect(inputs[0]!.notes).toMatch(/^This project is a plugin for Puffin[^]*studio_docs/);
  const { notes } = client.state.projects.find(({ id }) => id === projectId)!;
  expect(notes).not.toContain('studio_');

  const saved = { notes: `${inputs[0]!.notes!.replace('\n\n', ' ')} Be short.`, studio: 'tide-times' }; // As an earlier version wrote it.
  const studio = new Studio({ project: () => saved, chat: () => undefined } as never, (() => {}) as never, {} as never, '', [], {}, (() => {}) as never);
  const heard = (change: object) => studio.notesFor({ id: 'c', projectId, ...change } as Chat)!;
  expect(heard({}).match(/studio_docs/g)).toHaveLength(1);
  expect(heard({})).toContain('Be short.');
  expect(heard({ lead: { chatId: 'x' } })).not.toContain('studio_');
  expect(heard({ lead: { chatId: 'x' } })).toContain('The agent that leads your team has tools');
  expect(heard({ byItself: {} })).toBe('This project is a plugin for Puffin, the program in which you work now.  Be short.');
});
