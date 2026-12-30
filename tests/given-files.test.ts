import { expect, test } from 'vitest';
import { whatItDoes } from '../src/engine/agents/codex-commands.ts';
import { refusesCommand, refusesFile } from '../src/engine/agents/given-files.ts';

const files = { all: '/data/puffin-files', folder: '/data/puffin-files/chat-1' };
const own = `${files.folder}/a/logo.png`;

test.each([
  [`cat ${own}`, false], [`ls '${files.folder}'`, false], [`cp ${own} ./logo.png`, false], [`cd ${files.folder}/a && file logo.png`, false], [`unzip -l ${files.folder}/b/x.zip`, false],
  [`ls ${files.all}`, true], [`cat ${files.all}/*/a/logo.png`, true], [`cat ${files.all}/chat-2/a/x`, true], [`cat ${files.folder}2/a/x`, true], [`grep -r x ${files.all}/`, true],
  [`echo x > ${own}`, true], [`rm -r ${files.folder}`, true], [`mv ${own} .`, true], [`cd ${files.folder}/a && rm logo.png`, true], [`touch ${files.folder}/a/new`, true],
  [`ls ${files.all}-other/x`, false],
  // A Mac's disk does not tell capitals apart.
  [`cat ${files.all.toUpperCase()}/chat-2/a/x`, true], [`ls /Data/Puffin-Files`, true], [`cat ${files.folder.toUpperCase()}/a/logo.png`, false],
])('%s', (command, isRefused) => {
  expect(refusesCommand(files, command, '/work') !== null).toBe(isRefused);
  expect(refusesCommand(undefined, command, '/work')).toBeNull();
});

test('its own files can be read and not changed, and those of others neither', () => {
  expect([refusesFile(files, own, false), refusesFile(files, own, true), refusesFile(files, `${files.all}/chat-2/x`, false), refusesFile(files, `${files.folder}/../chat-2/x`, false), refusesFile(files, '/work/x', true)]).toEqual([
    null, expect.stringContaining('only to read'), expect.stringContaining('other chats'), expect.stringContaining('other chats'), null,
  ]);
});

test('copying one into the project is a change of the project', () => {
  const does = (command: string) => whatItDoes(command, '/work', ['/work'], [], files.folder);
  expect([`cp '${own}' logo.png`, `cp ${own} ${own} img`, `cp ${own} /elsewhere`, 'cp /etc/hosts x', `cp ${files.all}/chat-2/x y`, `mv ${own} x`].map(does)).toEqual(['edits', 'edits', 'other', 'other', 'other', 'other']);
});
