import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { cleanName, Files } from '../src/engine/files.ts';
import { Store } from '../src/engine/store.ts';
import type { GivenFile } from '../src/engine/agents/given-files.ts';
import type { TextItem } from '../src/protocol/index.ts';
import { png } from './png.ts';
import { agentThat, eventually, folder, online, openTrusted, start, stop, type TestClient } from './engine-client.ts';

let mine: string;
beforeEach(() => void (mine = mkdtempSync(join(tmpdir(), 'puffin-files-'))));
afterEach(() => rmSync(mine, { recursive: true, force: true }));

const make = (name: string, data: string | Buffer = 'Hello') => {
  writeFileSync(join(mine, name), data);
  return join(mine, name);
};
const addTo = async (client: TestClient, path: string) => (await client.ask('addFile', { file: { from: path } })).file;
const itemsOf = (client: TestClient, chatId: string) => client.chat(chatId).items.filter((item): item is TextItem => item.kind === 'text' && item.from === 'user');
const done = (client: TestClient, chatId: string, turns: number) => eventually(() => {
  expect(client.chat(chatId).turns).toHaveLength(turns);
  expect(client.chat(chatId).turns.at(-1)!.state).toBe('done');
});

test('files go to the agent with the first message, one that waits, and one that is sent again after going back', async () => {
  const prompts: string[] = [];
  let goOn = () => {};
  stop();
  await start(0, agentThat(async (input, events) => {
    events.session('talk');
    prompts.push(input.prompt!);
    if (prompts.length > 1) return;
    await new Promise<void>((resolve) => (goOn = resolve));
    prompts.push(...events.takeMessages());
  }));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, folder);
  const [picture, notes, more] = [await addTo(client, make('shot.png', png(900, 300))), await addTo(client, make('notes.txt')), await addTo(client, make('more.csv', 'a,b'))];
  expect(picture).toMatchObject({ name: 'shot.png', kind: 'image', type: 'image/png', width: 900, height: 300 });
  expect([notes, more].map(({ kind, type }) => [kind, type])).toEqual([['file', 'text/plain'], ['file', 'text/csv']]);

  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'A job', files: [picture.id, notes.id] }); // The scripted copies are for such a chat.
  await eventually(() => expect(prompts).toHaveLength(1));
  const own = join(realpathSync(`${folder}-files`), chatId);
  expect(prompts[0]).toContain(`- ${join(own, notes.id, 'notes.txt')} (text/plain, 5 bytes)`);
  expect(prompts[0]).toContain(join(own, picture.id, 'shot.png'));
  expect(readFileSync(join(own, notes.id, 'notes.txt'), 'utf8')).toBe('Hello');

  await client.ask('sendMessage', { chatId, text: 'And this', files: [more.id], messageId: 'second' });
  await client.ask('sendMessage', { chatId, text: 'And this', files: [more.id], messageId: 'second' }); // The answer got lost.
  const back = await client.ask('takeBackMessage', { chatId, messageId: 'second' });
  expect(back).toEqual({ text: 'And this', files: [more] });
  await client.ask('sendMessage', { chatId, text: back.text, files: back.files!.map(({ id }) => id) });
  goOn();
  await done(client, chatId, 1);
  expect(prompts[1]).toMatch(/^And this\n\nThe user added this file\..*more\.csv/s);
  expect(itemsOf(client, chatId).map(({ files }) => files)).toEqual([[picture, notes], [more]]);

  const again = await client.ask('rewind', { chatId, turnId: client.chat(chatId).turns[0]!.id });
  expect(again).toEqual({ text: 'A job\n\nAnd this', files: [picture, notes, more] });
  await client.ask('sendMessage', { chatId, text: 'Once more', files: again.files!.map(({ id }) => id) });
  await eventually(() => expect(prompts).toHaveLength(3));
  expect(prompts[2]).toContain('more.csv');

  // Of another chat, or gone.
  await expect(client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'x', files: [more.id] })).rejects.toThrow('“more.csv” belongs to another chat.');
  await expect(client.ask('sendMessage', { chatId, text: 'x', files: ['nothing'] })).rejects.toThrow('Puffin does not have this file any more.');
  await expect(client.ask('sendMessage', { chatId, text: '  ', files: [] })).rejects.toThrow('Write a message first.');
  // The window can show it, and nothing makes a file of a chat go by itself.
  await client.ask('removeFile', { fileId: picture.id });
  const shown = await client.ask('loadFile', { fileId: picture.id });
  expect(shown).toMatchObject({ stills: [], path: join(own, picture.id, 'shot.png') });
  expect(Buffer.from(shown.picture!.split(',')[1]!, 'base64').readUInt32BE(16)).toBe(400);
});

test('a file without words is a message, and gives the chat its title', async () => {
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(3));
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: ' ', files: [(await addTo(client, make('plan of the garden.pdf', '%PDF-1.4'))).id] });
  expect(client.chat(chatId).chat.title).toBe('plan of the garden.pdf');
});

test('what cannot be added says why, and leaves nothing', async () => {
  const client = await online();
  const refused = (path: string) => client.request('addFile', { file: { from: path } }).then((reply) => (reply.ok ? 'added' : reply.problem.message));
  mkdirSync(join(mine, 'folder'));
  execFileSync('mkfifo', [join(mine, 'pipe')]);
  symlinkSync(join(mine, 'nowhere'), join(mine, 'broken'));
  truncateSync(make('large.bin'), 500 * 1024 * 1024 + 1);
  make('secret');
  execFileSync('chmod', ['000', join(mine, 'secret')]);
  expect(await Promise.all(['folder', 'pipe', 'broken', 'large.bin', 'gone.txt', 'secret'].map((name) => refused(join(mine, name))))).toEqual([
    '“folder” is a folder.', '“pipe” is not an ordinary file.', '“broken” is not there any more.', '“large.bin” is 501 MB, and a file can be 500 MB.', '“gone.txt” is not there any more.', 'Puffin may not read “secret”.',
  ]);
  expect(readdirSync(join(`${folder}-files`, 'new'))).toEqual([]);
});

test('a link gives a copy of what it leads to, and a name cannot lead elsewhere', async () => {
  const client = await online();
  symlinkSync(make('real.txt', 'Real'), join(mine, 'link.txt'));
  linkSync(join(mine, 'real.txt'), join(mine, 'same.txt'));
  const { file } = await client.ask('addFile', { file: { from: join(mine, 'link.txt') } });
  writeFileSync(join(mine, 'real.txt'), 'Changed');
  expect(readFileSync((await client.ask('loadFile', { fileId: file.id })).path!, 'utf8')).toBe('Real');
  const pasted = await client.ask('addFile', { file: { name: '../../.zshrc', data: Buffer.from('x').toString('base64') } });
  expect(pasted.file.name).toBe('zshrc');
  await client.ask('removeFile', { fileId: pasted.file.id });
  expect(existsSync(join(`${folder}-files`, 'new', pasted.file.id))).toBe(false);
});

test.each([
  ['a/b:c.png', 'a-b-c.png'], ['', 'file'], ['..', 'file'], ['.png', 'png'], ['made', 'file'], ['gpj\u202e.exe', 'gpj.exe'], ['a\nb\u0000.txt', 'ab.txt'], ['Schermafbeelding 2026\u202f10.png', 'Schermafbeelding 2026 10.png'], ['e\u0301.md', 'é.md'], [`${'é'.repeat(300)}.pdf`, `${'é'.repeat(60)}.pdf`],
])('the name %j becomes %j', (name, clean) => expect(cleanName(name)).toBe(clean));

test.each([
  ['page.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'file', 'image/svg+xml'],
  ['page.png', '<html>', 'file', 'text/plain'],
  ['broken.png', '\x89PNG\r\n\x1a\n and no more', 'file', 'image/png'],
  ['clip.txt', '\0\0\0\x20ftypisom', 'video', 'video/mp4'],
  ['clip.mov', '\0\0\0\x14ftypqt  ', 'video', 'video/quicktime'],
  ['paper.pdf', '%PDF-1.4', 'file', 'application/pdf'],
  ['letter.docx', 'PK\x03\x04', 'file', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['some.zip', 'PK\x03\x04', 'file', 'application/zip'],
  ['data', '\0\x01', 'file', 'application/octet-stream'],
])('%s is known by what is in it', async (name, data, kind, type) => {
  const { file, video } = await (await online()).ask('addFile', { file: { from: make(name, Buffer.from(data, 'latin1')) } });
  expect(file).toMatchObject({ kind, type });
  expect(!!video).toBe(kind === 'video');
});

test('a HEIC picture is shown as a JPEG', async () => {
  execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', make('photo.png', png(640, 480)), '--out', join(mine, 'photo.heic')]);
  const client = await online();
  const file = await addTo(client, join(mine, 'photo.heic'));
  expect(file).toMatchObject({ kind: 'image', type: 'image/heic', width: 640, height: 480 });
  expect((await client.ask('loadFile', { fileId: file.id, isLarge: true })).picture).toMatch(/^data:image\/jpeg;base64,\/9j\//);
});

test('pictures of a video are kept with their times', async () => {
  const client = await online();
  const { file } = await client.ask('addFile', { file: { from: make('clip.mp4', Buffer.from('\0\0\0\x20ftypisom', 'latin1')) } });
  const picture = 'data:image/jpeg;base64,/9j/';
  const stills = { seconds: 12.5, hasSound: true, pictures: [{ at: 0, picture }, { at: 6.25, picture }] };
  expect((await client.ask('addStills', { fileId: file.id, stills })).file).toEqual({ ...file, seconds: 12.5, hasSound: true, stills: 2 });
  expect(await client.ask('loadFile', { fileId: file.id, isLarge: true })).toMatchObject({ picture, stills: [{ at: 0, picture }, { at: 6.3, picture }] });
});

test('what was not sent goes after two days, what a chat has stays, and a broken off copy goes too', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const [left, sent] = await Promise.all(['left.txt', 'sent.txt'].map(async (name) => (await files.add({ file: { from: make(name) } })).file));
  const chat = { id: 'c', removedAt: null };
  store.chat = ((id: string) => (id === 'c' ? chat : undefined)) as never;
  files.take('c', [sent!.id]);
  store.unsentFiles = ((before: number) => (before > Date.now() ? [{ id: left!.id, chatId: null }] : []));
  mkdirSync(join(mine, 'files', 'new', 'half'));
  utimesSync(join(mine, 'files', 'new', 'half'), 1, 1);
  await files.purge(Date.now() - 1000);
  expect(readdirSync(join(mine, 'files', 'new'))).toEqual([left!.id]);
  await files.purge(Date.now() + 1000);
  expect([files.pathOf(left!.id), !!files.pathOf(sent!.id)]).toEqual([null, true]);
  // What an agent gets of a text that names one.
  expect(await files.forTurn('c', false).namedIn(`See ${sent!.id}`)).toEqual([]);
  await files.removeOf('c');
  expect(files.pathOf(sent!.id)).toBeNull();
  store.close();
});

test('an agent that cannot watch gets pictures, spread over the videos, and an image that is too large becomes smaller', async () => {
  const [prompts, given]: [string[], GivenFile[][]] = [[], []];
  stop();
  await start(0, agentThat(async (input) => {
    prompts.push(input.prompt!);
    given.push(await input.files!.namedIn(input.prompt!));
  }));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, folder);
  const video = async (name: string, many: number) => {
    const { file } = await client.ask('addFile', { file: { from: make(name, Buffer.from('\0\0\0\x20ftypisom', 'latin1')) } });
    const pictures = Array.from({ length: many }, (_, at) => ({ at, picture: 'data:image/jpeg;base64,/9j/' }));
    return (await client.ask('addStills', { fileId: file.id, stills: { seconds: many || null, hasSound: false, pictures } })).file.id;
  };
  const ids = [await video('a.mp4', 12), await video('b.mp4', 12), await video('c.mp4', 12), await video('d.mp4', 1), await video('e.mp4', 0), (await addTo(client, make('wide.png', png(5000, 1000)))).id];
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Watch', files: ids });
  await done(client, chatId, 1);
  const labels = given[0]!.map(({ label }) => label);
  expect(labels.filter((label) => label.startsWith('a.mp4'))).toEqual([0, 2, 4, 6, 7, 9, 11].map((at) => `a.mp4, at ${at} seconds:`));
  expect(labels).toHaveLength(7 * 3 + 1 + 1);
  const wide = readFileSync(given[0]!.at(-1)!.path);
  expect([wide.readUInt32BE(16), wide.readUInt32BE(20)]).toEqual([2000, 400]);
  expect(prompts[0]).toContain('you get 7 pictures from it with this message');
  const about = (many: string) => `Claude Code sees ${many} from this video.`;
  expect(itemsOf(client, chatId)[0]!.files!.map((file) => file.about?.replace(/^Fake agent/, 'Claude Code'))).toEqual([about('7 pictures'), about('7 pictures'), about('7 pictures'), about('one picture'), expect.stringContaining('could not make pictures'), undefined]);
});
