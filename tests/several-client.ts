import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { Access, ProjectRepository } from '../src/protocol/index.ts';
import { eventually, firstOf, online, openTrusted } from './engine-client.ts';
import { gitIn, home, result, settled, write, type Begun } from './worktree-client.ts';

// A chat in several repositories. "garden" is there already; the others lie around it.

export function make(path: string) {
  const folder = join(home, path);
  mkdirSync(folder, { recursive: true });
  gitIn(folder, 'init', '-q');
  write('b.txt', `${path}\n`, folder);
  gitIn(folder, 'add', '.');
  gitIn(folder, 'commit', '-qm', 'start');
  return folder;
}

/** Starts a chat in "garden" and these, in this order. */
export async function beginIn(others: [string, Access][], text: string): Promise<Begun & { folders: string[] }> {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, join(home, 'garden'));
  const repositories: ProjectRepository[] = [{ repositoryId: firstOf(client, projectId).id, access: 'change' }];
  const folders = [join(home, 'garden')];
  for (const [name, access] of others) {
    folders.push(existsSync(join(home, name)) ? join(home, name) : make(name));
    repositories.push({ repositoryId: firstOf(client, await openTrusted(client, folders.at(-1)!)).id, access });
  }
  await client.ask('updateProject', { projectId, repositories });
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: 'high', text });
  await settled(client, chatId, 1);
  const say = async (more: string) => {
    const count = client.chat(chatId).turns.length;
    await client.ask('sendMessage', { chatId, text: more });
    await settled(client, chatId, count + 1);
  };
  return { client, chatId, say, folders };
}

const nameOf = ({ client }: Begun, id: string) => client.state.repositories.find((one) => one.id === id)!.name;
export const grouped = (begun: Begun) => Object.fromEntries(result(begun).repositories.map(({ repositoryId, files }) => [nameOf(begun, repositoryId), files.map(({ path, change }) => `${change} ${path}`)]));
export const copies = ({ client, chatId }: Begun) => client.chat(chatId).chat.repositories.map(({ worktree }) => worktree!);
export const heads = (folders: string[]) => folders.map((folder) => Number(gitIn(folder, 'rev-list', '--count', 'main')));
