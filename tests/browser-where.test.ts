import { rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { browserPlugin } from '../src/plugins/browser/engine.ts';
import { begin, copy, git, project, startReal, write } from './worktree-client.ts';

test('a source is a file of the copy of the chat, or of the folder of the user, and only one that is there', async () => {
  await startReal([browserPlugin]);
  write('src/App.tsx', '1');
  write('src/Gone.tsx', '1');
  git('add', '.');
  git('commit', '-qm', 'app');
  write('src/Mine é.tsx', '1');
  write('.gitignore', 'dist\n');
  write('dist/src/Built.tsx', '1');
  symlinkSync('/etc/hosts', join(project, 'src/hosts'));
  const chat = await begin('mkdir -p src; echo 1 > src/New.tsx');
  const { projectId } = chat.client.chat(chat.chatId).chat;
  const find = async (file: string, chatId: string | null) => ((await chat.client.ask('callPlugin', { pluginId: 'browser', name: 'whereIs', params: { projectId, chatId, file } })).value as { found: { path: string } | null }).found?.path ?? null;
  rmSync(join(project, 'src/Gone.tsx'));
  rmSync(join(copy(chat).folder, 'src/App.tsx'));

  expect(await find('/src/App.tsx', null)).toBe('src/App.tsx');
  expect(await find('/src/App.tsx', chat.chatId)).toBeNull();
  expect(await find('/src/New.tsx', null)).toBeNull();
  expect(await find('/src/New.tsx', chat.chatId)).toBe('src/New.tsx');
  expect(await find('/src/Mine é.tsx', null)).toBe('src/Mine é.tsx');
  for (const file of ['/src/Gone.tsx', '/src/Built.tsx', '/src/hosts', '/etc/hosts', '../../etc/hosts']) expect([file, await find(file, null)]).toEqual([file, null]);
});
