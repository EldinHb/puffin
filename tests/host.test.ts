import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Queue } from '../src/engine/queue.ts';
import { Worktrees } from '../src/engine/worktrees.ts';
import type { Store } from '../src/engine/store.ts';
import type { EnginePlugin, Host } from '../src/plugin-api/index.ts';
import { Manifest } from '../src/protocol/index.ts';
import { eventually, firstOf, naming, stop } from './engine-client.ts';
import { begin, changesNothing, copiesRoot, git, gitIn, home, keptHome, project, read, result, setCopies, startReal, write } from './worktree-client.ts';

// What the engine gives to a plugin, with real repositories and copies.

let host: Host;
const plugin: EnginePlugin = {
  manifest: Manifest.parse({ id: 'test', name: 'Test', description: '', version: '1', api: 1, permissions: [] }),
  contract: { calls: {}, topics: {} },
  start(given) {
    host = given;
    return { calls: {}, topics: {}, stop() {} };
  },
};

const refusal = (work: Promise<unknown>) => work.then(() => 'It worked.', (error: Error) => error.message);
const deferred = () => {
  let go!: () => void;
  const done = new Promise<void>((resolve) => (go = resolve));
  return { go, done };
};

/** With this plugin, and a way to put the copies of a chat away as after two weeks. */
async function startWithHost() {
  stop();
  let store!: Store;
  let copies!: Worktrees;
  setCopies((given, queue) => ((store = given), (copies = new Worktrees(given, copiesRoot, keptHome, queue))));
  await startReal([plugin]);
  return { park: (chatId: string) => copies.park(store.chat(chatId)!) };
}

test('a queue lets one after another change a repository, also from another worktree or folder of it, and never waits for itself', async () => {
  git('worktree', 'add', '-q', join(home, 'beside'), '-b', 'beside');
  const other = join(home, 'other');
  write('x.txt', 'x', other);
  const queue = new Queue();
  const did: string[] = [];
  const first = deferred();
  const work = (name: string, wait?: Promise<void>) => async () => {
    did.push(`${name} begins`);
    await wait;
    did.push(`${name} ends`);
  };
  const one = queue.run([project], work('one', first.done));
  await eventually(() => expect(did).toEqual(['one begins']));
  const both = queue.run([other, join(home, 'beside')], work('both'));
  const crossed = queue.run([project, other], () => Promise.reject(new Error('went wrong')));
  const last = queue.run([other], work('last'));
  first.go();
  expect(await refusal(crossed)).toBe('went wrong');
  await Promise.all([one, both, last]);
  // Which of the last two is first depends on whose repository git finds first. They never run together.
  const pairs = [0, 2, 4].map((at) => did.slice(at, at + 2));
  expect(pairs[0]).toEqual(['one begins', 'one ends']);
  expect(pairs.slice(1).sort()).toEqual([['both begins', 'both ends'], ['last begins', 'last ends']]);
});

test('a place is the folder of the user or the copy of a chat, and never another one instead', async () => {
  await startWithHost();
  const { client, chatId } = await begin('echo agent > a.txt');
  const repositoryId = firstOf(client).id;
  const copy = { kind: 'copy', chatId, repositoryId } as const;
  expect(await host.folderOf({ kind: 'own', repositoryId })).toEqual({ folder: project, canWrite: true });
  const { folder, canWrite } = await host.folderOf(copy);
  expect([read('a.txt', folder), canWrite]).toEqual(['agent\n', false]);

  expect(await refusal(host.folderOf({ ...copy, repositoryId: 'other' }))).toContain('does not know');
  expect(await refusal(host.folderOf({ ...copy, chatId: 'other' }))).toContain('does not exist');
  const untrusted = join(home, 'untrusted');
  write('x.txt', 'x', untrusted);
  const { projectId } = await client.ask('addProject', { folder: untrusted });
  expect(await refusal(host.folderOf({ kind: 'own', repositoryId: firstOf(client, projectId).id }))).toContain('trust');
  // A folder without git has no copies, so its chat works in the folder itself.
  const { id, brings } = firstOf(client, projectId);
  await client.ask('trustRepository', { repositoryId: id, brings });
  const { chatId: inFolder } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text: 'true' });
  expect(await refusal(host.folderOf({ kind: 'copy', chatId: inFolder, repositoryId: id }))).toContain('works in your own folder');
  await eventually(() => expect(client.chat(inFolder).turns.at(-1)!.state).toBe('done'));
});

test('a copy that was put away comes back for who looks at it, with its setup and the work; two looks and a message share it', async () => {
  const { park } = await startWithHost();
  const { client, chatId } = await begin('echo agent > a.txt; echo new > new.txt', { setup: 'mkdir -p node_modules && echo made >> node_modules/made' });
  const place = { kind: 'copy', chatId, repositoryId: firstOf(client).id } as const;
  const before = (await host.folderOf(place)).folder;
  await park(chatId);
  expect(existsSync(before)).toBe(false);

  await changesNothing(async () => {
    const looks = [host.folderOf(place), host.folderOf(place)];
    await client.ask('sendMessage', { chatId, text: 'cat a.txt new.txt node_modules/made' });
    for (const { folder } of await Promise.all(looks)) expect([read('a.txt', folder), read('new.txt', folder), read('node_modules/made', folder)]).toEqual(['agent\n', 'new\n', 'made\n']);
    await eventually(() => expect(client.chat(chatId).turns.at(-1)).toMatchObject({ number: 2, state: 'done' }));
  });
  expect(client.chat(chatId).items.at(-1)).toMatchObject({ kind: 'text', text: 'agent\nnew\nmade\n' });
  expect(gitIn((await host.folderOf(place)).folder, 'status', '--short')).toBe(' M a.txt\n?? new.txt');
});

test('a copy that cannot come back says why, and the next look tries again', async () => {
  const { park } = await startWithHost();
  const { client, chatId } = await begin('echo agent > a.txt', { setup: `test ! -e '${join(home, 'broken')}'` });
  const place = { kind: 'copy', chatId, repositoryId: firstOf(client).id } as const;
  await park(chatId);
  write('broken', '', home);
  expect(await refusal(host.folderOf(place))).toContain('setup command');
  rmSync(join(home, 'broken'));
  expect(read('a.txt', (await host.folderOf(place)).folder)).toBe('agent\n');
});

test('an Accept waits for what a plugin changes in the same repository', async () => {
  stop();
  const asked = deferred();
  let hasBegun = false;
  setCopies((store, queue) => {
    const watched = { run: (folders: string[], work: () => Promise<unknown>) => (asked.go(), queue!.run(folders, () => ((hasBegun = true), work()))) };
    return new Worktrees(store, copiesRoot, keptHome, watched as Queue);
  });
  await startReal([plugin]);
  const begun = await begin('echo agent > a.txt');
  const busy = deferred();
  const isBusy = deferred();
  const change = host.inTurn(firstOf(begun.client).id, () => (isBusy.go(), busy.done));
  await isBusy.done;
  const accept = begun.client.ask('acceptResult', naming(result(begun)));
  await asked.done;
  await new Promise((resolve) => setTimeout(resolve, 1000)); // It asks git once where it is, and would begin then.
  expect([hasBegun, read('a.txt')]).toEqual([false, 'one\ntwo\nthree\nfour\nfive\n']);
  busy.go();
  await Promise.all([change, accept]);
  expect([hasBegun, read('a.txt')]).toEqual([true, 'agent\n']);
});

test('a plugin hears which program listens on a port, and whose code it runs', async () => {
  await startWithHost();
  const { chatId } = await begin('write a.txt a');
  const chat = host.chats.get(chatId)!;
  const [{ repositoryId, worktree }] = chat.repositories as [(typeof chat.repositories)[0]];
  const serveIn = async (cwd: string) => {
    const child = spawn(process.execPath, ['-e', `const s = require('net').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port))`], { cwd });
    return { child, port: Number(String((await once(child.stdout, 'data'))[0])) };
  };
  const all = await Promise.all([worktree!.folder, project, home].map(serveIn));
  try {
    const found = await Promise.all(all.map(({ port }) => host.listener(port)));
    expect(found.map((one) => one?.place)).toEqual([{ kind: 'copy', chatId, repositoryId }, { kind: 'own', repositoryId }, null]);
    expect(found[0]!.program).toBe('node');
  } finally {
    for (const { child } of all) child.kill();
  }
  expect(await host.listener(1)).toBeNull();
});
