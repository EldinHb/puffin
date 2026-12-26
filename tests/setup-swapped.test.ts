import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, expect, test } from 'vitest';
import { eventually, naming } from './engine-client.ts';
import { accept, begin, copiesRoot, copy, filesIn, git, project, read, result, write, type Begun } from './worktree-client.ts';

// The setup makes a file of a folder of the project, or a folder of a file. A tree cannot have both, so what the
// agent does there cannot go into a result without that.

beforeEach(() => {
  write('d/x.txt', 'x\n');
  write('d/y.txt', 'y\n');
  git('add', '.');
  git('commit', '-qm', 'a folder');
});

const TO_FILE = 'rm -r d; echo setup > d';
const TO_FOLDER = 'rm a.txt; mkdir a.txt; echo setup > a.txt/x';
const looks = (begun: Begun) => [filesIn(begun)?.sort(), result(begun).repositories.flatMap((one) => one.notes ?? [])];
const inProject = (path: string) => git('show', `main:${path}`);
const withSetup = (paths: string) => `With what the setup did there, because the agent worked in the same place: ${paths}.`;
const made = (path: string) => `Made from a file that only the setup had made: ${path}.`;

test.each([
  { name: 'goes on in the file', setup: TO_FILE, does: 'echo agent >> d', files: ['added d', 'deleted d/x.txt', 'deleted d/y.txt'], notes: [made('d'), withSetup('d/x.txt, d/y.txt')], is: { d: 'setup\nagent' } },
  { name: 'goes on in the file and makes another', setup: TO_FILE, does: 'echo agent >> d; echo other > other.txt', files: ['added d', 'added other.txt', 'deleted d/x.txt', 'deleted d/y.txt'], notes: [made('d'), withSetup('d/x.txt, d/y.txt')], is: { d: 'setup\nagent', 'other.txt': 'other' } },
  { name: 'writes the file anew', setup: TO_FILE, does: 'echo all of the agent > d', files: ['added d', 'deleted d/x.txt', 'deleted d/y.txt'], notes: [made('d'), withSetup('d/x.txt, d/y.txt')], is: { d: 'all of the agent' } },
  { name: 'goes on in a file of the folder', setup: TO_FOLDER, does: 'echo agent >> a.txt/x', files: ['added a.txt/x', 'deleted a.txt'], notes: [made('a.txt/x'), withSetup('a.txt')], is: { 'a.txt/x': 'setup\nagent' } },
  { name: 'makes a file in the folder', setup: TO_FOLDER, does: 'echo agent > a.txt/y', files: ['added a.txt/x', 'added a.txt/y', 'deleted a.txt'], notes: [withSetup('a.txt, a.txt/x')], is: { 'a.txt/x': 'setup', 'a.txt/y': 'agent' } },
  { name: 'makes a file where the setup took a folder away', setup: 'rm -r d', does: 'echo agent > d', files: ['added d', 'deleted d/x.txt', 'deleted d/y.txt'], notes: [withSetup('d/x.txt, d/y.txt')], is: { d: 'agent' } },
  { name: 'makes a folder where the setup took a file away', setup: 'rm a.txt', does: 'mkdir a.txt; echo agent > a.txt/y', files: ['added a.txt/y', 'deleted a.txt'], notes: [withSetup('a.txt')], is: { 'a.txt/y': 'agent' } },
])('the agent $name: that is on the card with what the setup did there, and Accept brings it', async ({ setup, does, files, notes, is }) => {
  const begun = await begin(does, { setup });
  expect(looks(begun)).toEqual([files, notes]);
  // Also in a copy that is made again.
  rmSync(copiesRoot, { recursive: true, force: true });
  await begun.say('echo second > second.txt');
  expect(looks(begun)).toEqual([[...files, 'added second.txt'].sort(), notes]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  for (const [path, text] of Object.entries(is)) expect([inProject(path), read(path)]).toEqual([text, `${text}\n`]);
  await begun.say('echo third > third.txt');
  expect(looks(begun)).toEqual([['added third.txt'], []]);
});

test.each([
  [TO_FILE, 'd/x.txt, d/y.txt', 'them', 'd', 'setup\n'],
  [TO_FOLDER, 'a.txt', 'it', 'a.txt/x', 'setup\n'],
])('what the agent did not touch is left out: %s', async (setup, left, them, path, text) => {
  const begun = await begin('echo 1 > n.txt', { setup });
  expect(looks(begun)).toEqual([['added n.txt'], [`Left out, because only the setup changed ${them}: ${left}.`]]);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect([inProject('d/x.txt'), inProject('a.txt').split('\n')[0]]).toEqual(['x', 'one']);
  expect(read(path, copy(begun).folder)).toBe(text);
});

test('one place that the agent touched takes nothing of another along', async () => {
  const begun = await begin('echo agent >> d', { setup: `${TO_FILE}; ${TO_FOLDER}` });
  expect(looks(begun)).toEqual([['added d', 'deleted d/x.txt', 'deleted d/y.txt'], ['Left out, because only the setup changed it: a.txt.', made('d'), withSetup('d/x.txt, d/y.txt')]]);
});

test('a new file of the user in that folder wins from the setup, and is no work of the agent', async () => {
  const begun = await begin('echo 1 > n.txt', { setup: TO_FILE });
  write('d/new.txt', 'of the user\n');
  git('add', '.');
  git('commit', '-qm', 'mine');
  await begun.client.ask('solveConflict', naming(result(begun)));
  await eventually(() => expect(read('d/new.txt', copy(begun).folder)).toBe('of the user\n'));
  expect(read('d/x.txt', copy(begun).folder)).toBe('x\n');
  await begun.say('echo 2 > m.txt');
  expect(filesIn(begun)?.sort()).toEqual(['added m.txt', 'added n.txt']);
  expect(await accept(begun)).toMatchObject({ ok: true });
  expect(read('d/new.txt', join(project))).toBe('of the user\n');
});

test('a clash between a file and a folder names the place, and not the name that git made up', async () => {
  const begun = await begin('echo agent >> d', { setup: TO_FILE });
  write('d/new.txt', 'of the user\n');
  git('add', '.');
  git('commit', '-qm', 'mine');
  const refused = await accept(begun);
  expect(refused).toMatchObject({ ok: false, problem: { code: 'conflict', message: 'Newer commits on main clash with this work: d (a file on one side and a folder on the other). Nothing was changed.' } });
  await begun.client.ask('solveConflict', naming(result(begun)));
  // The agent has to find it.
  await eventually(() => expect(begun.client.chat(begun.chatId).items.map((item) => ('text' in item ? item.text : '')).join('\n')).toMatch(/d~[0-9a-f]{40} \(that is the file d of one side: on the other side it is a folder\)/));
  await eventually(() => expect(result(begun).problem?.message).toBe('One file still clashes with the newer commits: d (a file on one side and a folder on the other).'));
});
