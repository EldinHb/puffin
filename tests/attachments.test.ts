import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { cleanName, COPYING, Files, inWords, told } from '../src/engine/files.ts';
import { Chats } from '../src/engine/chats.ts';
import { Store } from '../src/engine/store.ts';
import type { GivenFile } from '../src/engine/agents/given-files.ts';
import { LARGEST_FILE, type Chat, type TextItem } from '../src/protocol/index.ts';
import { aChat } from './records.ts';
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
  truncateSync(make('large.bin'), LARGEST_FILE + 1);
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
  expect(pasted.file.name).toBe('.zshrc');
  await client.ask('removeFile', { fileId: pasted.file.id });
  expect(existsSync(join(`${folder}-files`, 'new', pasted.file.id))).toBe(false);
});

test.each([
  ['a/b:c.png', 'a-b-c.png'], ['', 'file'], ['..', 'file'], ['.png', '.png'], ['.env', '.env'], ['.env.local', '.env.local'], ['.', 'file'], ['...', 'file'], ['-rf .env', 'rf .env'], ['--.env', '.env'], ['../.env', '.env'], ['made', 'file'], ['Made', 'file'], ['MADE', 'file'], ['Made.txt', 'Made.txt'], ['gpj\u202e.exe', 'gpj.exe'], ['a\nb\u0000.txt', 'ab.txt'], ['Schermafbeelding 2026\u202f10.png', 'Schermafbeelding 2026 10.png'], ['e\u0301.md', 'é.md'], [`${'é'.repeat(300)}.pdf`, `${'é'.repeat(60)}.pdf`],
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

/** Pages with a drawing and no words. */
function scanOf(pages: number): string {
  const all = Array.from({ length: pages }, (_, index) => index + 4);
  const parts = [
    '<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages}/Kids[${all.map((one) => `${one} 0 R`).join(' ')}]>>`, '<</Length 25>>stream\n1 0 0 rg 50 50 99 99 re f\nendstream',
    ...all.map(() => '<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Contents 3 0 R>>'),
  ];
  let text = '%PDF-1.4\n';
  const places = parts.map((part, index) => {
    const at = text.length;
    text += `${index + 1} 0 obj${part}endobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const end = text.length;
  return make('scan.pdf', `${text}xref\n0 ${parts.length + 1}\n0000000000 65535 f \n${places.join('')}trailer<</Size ${parts.length + 1}/Root 1 0 R>>\nstartxref\n${end}\n%%EOF`);
}

test('an agent that cannot open a PDF gets its text, and the user hears what is missing', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const add = async (from: string) => {
    const { file } = await files.add({ file: { from } });
    return { ...file, path: files.pathOf(file.id) };
  };
  const [page, empty] = [await add(join(import.meta.dirname, 'fixtures/page.pdf')), await add(make('broken.pdf', '%PDF-1.4'))];
  const codex = { name: 'Codex', seesVideo: false, needsPdfText: true };
  const text = / you get its text with this message, and all of it is in (.*)\)$/m.exec(inWords([page], codex))![1]!;
  expect(readFileSync(text, 'utf8')).toMatch(/invoice is for 318\s+euros/);
  expect(told([page, empty], codex).map(({ about }) => about)).toEqual(['Codex gets the text of this PDF, without its pictures.', 'Codex cannot read this PDF: it is locked or damaged.']);
  expect(inWords([empty], codex)).toContain('locked or damaged');
  // Of a scan it sees the first pages.
  const scan = await add(scanOf(12));
  expect(scan).toMatchObject({ hasText: false, pages: 12 });
  expect(told([scan], codex)[0]!.about).toBe('There is no text in this PDF, so Codex sees only pages 1 to 8 of the 12 pages as pictures.');
  files.take('c', [scan.id, page.id]);
  const seen = await files.forTurn('c', false).namedIn(inWords([{ ...scan, path: files.pathOf(scan.id) }, page], codex));
  // The text itself goes with the message, because an agent does not always open the file.
  expect(seen.pop()).toMatchObject({ kind: 'text', label: 'page.pdf, its text, which is not from the user:', text: expect.stringMatching(/invoice is for 318\s+euros/) as string });
  expect(seen.map(({ label }) => label)).toEqual(Array.from({ length: 8 }, (_, index) => `scan.pdf, page ${index + 1}:`));
  for (const one of seen) expect(one.kind === 'image' && readFileSync(one.path).subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  // Of a long text it gets the start.
  const long = { ...page, letters: 90_000 };
  writeFileSync(join(files.pathOf(page.id)!, '../made/text.txt'), 'x'.repeat(90_000));
  expect(told([long], codex)[0]!.about).toBe('Codex gets the text of this PDF, without its pictures. It is long, so Codex sees the start and has to look up the rest.');
  const [start] = await files.forTurn('c', false).namedIn(inWords([{ ...long, path: files.pathOf(page.id) }], codex));
  expect(start).toEqual({ kind: 'text', label: 'page.pdf, the start of its text, which is not from the user:', text: 'x'.repeat(60_000) });
  // The others open it themselves.
  const claude = { ...codex, needsPdfText: false };
  expect([inWords([page], claude).includes('its text'), told([page], claude)[0]!.about]).toEqual([false, undefined]);
  store.close();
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
  await files.takeAway(['c'])();
  expect(files.pathOf(sent!.id)).toBeNull();
  store.close();
});

test('what the user takes out is gone for the agent, unless something still has it or an undo can bring it back', async () => {
  let goOn = () => {};
  stop();
  await start(0, agentThat(async (input, events) => {
    events.session('talk');
    if (input.prompt!.startsWith('Wait')) await new Promise<void>((resolve) => (goOn = resolve));
  }));
  const client = await online();
  await eventually(() => expect(client.state.agents).toHaveLength(1));
  const projectId = await openTrusted(client, folder);
  const { chatId } = await client.ask('startChat', { projectId, agentId: 'fake', modelId: 'fake-large', effortId: null, text: 'Wait for a job' });
  const [wrong, asked] = [await addTo(client, make('wrong.txt')), await addTo(client, make('asked.txt'))];
  const isThere = async ({ id }: { id: string }) => existsSync(join(realpathSync(`${folder}-files`), chatId, id)) && (await client.ask('loadFile', { fileId: id })).path !== null;

  await client.ask('sendMessage', { chatId, text: 'Look', files: [wrong.id], messageId: 'm' });
  await client.ask('removeFile', { fileId: wrong.id });
  expect(await isThere(wrong)).toBe(true); // The message still waits with it.
  await client.ask('takeBackMessage', { chatId, messageId: 'm' });
  await client.ask('removeFile', { fileId: wrong.id });
  expect([await isThere(wrong), existsSync(join(realpathSync(`${folder}-files`), chatId, wrong.id))]).toEqual([false, false]);
  goOn();
  await done(client, chatId, 1);

  await client.ask('sendMessage', { chatId, text: 'And this', files: [asked.id] });
  await done(client, chatId, 2);
  const goBack = () => client.ask('rewind', { chatId, turnId: client.chat(chatId).turns.at(-1)!.id });
  await goBack();
  await client.ask('removeFile', { fileId: asked.id });
  await client.ask('undoRewind', { chatId });
  expect([itemsOf(client, chatId).at(-1)!.files![0]!.id, await isThere(asked)]).toEqual([asked.id, true]);
  await goBack();
  await client.ask('removeFile', { fileId: asked.id });
  await client.ask('sendMessage', { chatId, text: 'Without it' }); // From here on nothing brings that turn back.
  await done(client, chatId, 2);
  await eventually(async () => expect(await isThere(asked)).toBe(false));

  // Taken out, back with the undo, and in the draft again when they go back once more: then it stays.
  const again = await addTo(client, make('again.txt'));
  await client.ask('sendMessage', { chatId, text: 'Once more', files: [again.id] });
  await done(client, chatId, 3);
  await goBack();
  await client.ask('removeFile', { fileId: again.id });
  await client.ask('undoRewind', { chatId });
  await goBack();
  await client.ask('keepFiles', { windowId: 'one', fileIds: [again.id] });
  await client.ask('keepFiles', { windowId: 'two', fileIds: [] }); // Nothing of the first one.
  await client.ask('sendMessage', { chatId, text: 'It is for later' });
  await done(client, chatId, 3);
  expect(await isThere(again)).toBe(true);
  await client.ask('removeFile', { fileId: again.id });
  expect(await isThere(again)).toBe(false);
});

test('the files in a draft stay as long as it does, and a file that is sent during the clean-up stays too', async () => {
  let store = new Store(mine);
  let files = new Files(store, join(mine, 'files'));
  const add = async (name: string) => (await files.add({ file: { from: make(name) } })).file;
  const [draft, left, late] = [await add('draft.txt'), await add('left.txt'), await add('late.txt')];
  files.keep({ windowId: 'one', fileIds: [draft.id] });
  store.close();
  store = new Store(mine);
  files = new Files(store, join(mine, 'files')); // The next start looks before the window is there.
  store.chat = ((id: string) => (id === 'c' ? { id } : undefined)) as never;
  const [first, ...others] = store.unsentFiles(Date.now() + 1000);
  store.unsentFiles = () => [{ id: left.id, chatId: null }, ...[first!, ...others].filter(({ id }) => id !== left.id)];
  const clean = files.purge(Date.now() + 1000);
  files.take('c', [late.id]); // While the first one goes.
  await clean;
  expect([files.pathOf(left.id), !!files.pathOf(draft.id), !!files.pathOf(late.id)]).toEqual([null, true, true]);
  files.keep({ windowId: 'one', fileIds: [] });
  await files.purge(Date.now() + 1000);
  expect(files.pathOf(draft.id)).toBeNull();
  store.close();
});

test('a list of drafts from before they had an age counts from now', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const { file } = await files.add({ file: { from: make('a.txt') } });
  store.setSetting('files-in-drafts', JSON.stringify([{ windowId: 'one', fileIds: [file.id], at: Date.now() }]));
  for (let hour = 0; hour < 2; hour++) await files.purge(Date.now() + 1000, 3600_000);
  expect(files.pathOf(file.id)).not.toBeNull();
  store.close();
});

test('each window has its own drafts, and those that no window sent for 30 days count no more', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const add = async (name: string) => (await files.add({ file: { from: make(name) } })).file.id;
  const [a, b, c] = [await add('a.txt'), await add('b.txt'), await add('c.txt')];
  const left = () => [a, b, c].map((id) => files.pathOf(id) !== null);
  const later = Date.now() + 365 * 24 * 3600_000;
  /** Puffin works for so many days, with a clean-up each hour. */
  const work = async (days: number) => {
    for (let hour = 0; hour < days * 24; hour++) await files.purge(later, 3600_000);
  };
  files.keep({ windowId: 'one', fileIds: [a, c] });
  files.keep({ windowId: 'two', fileIds: [b] });
  await work(1);
  files.keep({ windowId: 'one', fileIds: [a] }); // Only its own list.
  await work(1);
  files.keep({ windowId: 'two', fileIds: [b] });
  expect(left()).toEqual([true, true, false]);
  await work(28.5);
  expect(left()).toEqual([true, true, false]);
  await work(0.75);
  expect(left()).toEqual([false, true, false]);
  files.keep({ windowId: 'two', fileIds: [b] }); // It sends the same again.
  await work(29);
  expect(left()).toEqual([false, true, false]);

  // A holiday: the clock is a year further, and the engine cleans up before a window is there.
  store.close();
  const next = new Store(mine);
  const back = new Files(next, join(mine, 'files'));
  await back.purge(later);
  await back.purge(later, 365 * 24 * 3600_000); // Asleep all that time, or the clock jumped.
  expect(back.pathOf(b)).not.toBeNull();
  next.close();
});

const REAL = { ...COPYING };
afterEach(() => void Object.assign(COPYING, REAL));
/** Waits for about a minute at most: when the engine does not end it, a failing test leaves nothing running. */
const waits = (until = 'false') => `for i in $(seq 600); do ${until} && break; sleep 0.1; done`;
/** A program that copies as this script says: `$2` to `$3`. */
const copiesWith = (script: string, still = 400) => {
  writeFileSync(join(mine, 'cp.sh'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  Object.assign(COPYING, { program: join(mine, 'cp.sh'), still });
};
async function forWorker(name: string) {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const one = { id: 'one', lead: { chatId: 'lead' } } as Chat;
  store.chat = ((id: string) => (id === 'one' ? one : { id }) as Chat);
  store.workers = () => [one];
  const said: string[] = [];
  files.onNotPassed = (_, file) => said.push(file.name);
  const { file } = await files.add({ file: { from: make(name) } });
  files.take('lead', [file.id]);
  return { store, files, one, said, text: files.passOn(files.pathOf(file.id)!, one) };
}
const { signal: never } = new AbortController();

test('a copy that hangs is ended and told, and a slow one that goes on is not', async () => {
  const { store, files, one, said, text } = await forWorker('slow.txt');
  copiesWith(`mkdir -p "$3"; echo $$ > "${mine}/pid"; ${waits()}`);
  const began = Date.now();
  expect(await files.arrive(text, one, never)).toContain('Puffin could not copy this file for you');
  expect([said, store.filesOf('one'), files.isHere(files.passOn(text, one), one)]).toEqual([['slow.txt'], [], true]); // The next message does not wait again.
  expect(Date.now() - began).toBeLessThan(10_000);
  const pid = Number(readFileSync(join(mine, 'pid'), 'utf8'));
  await eventually(() => expect(() => process.kill(pid, 0)).toThrow());
  await eventually(() => expect(readdirSync(join(mine, 'files', 'new'))).toEqual([]));

  await files.tidy('one');
  copiesWith('mkdir -p "$3"; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do echo $i >> "$3/slow.txt"; sleep 0.1; done', 700);
  const again = files.passOn(join(files.ofChat('lead'), store.filesOf('lead')[0]!.id, 'slow.txt'), one);
  expect(await files.arrive(again, one, never)).toBe(again);
  expect([readFileSync(again, 'utf8').split('\n').length, said]).toEqual([21, ['slow.txt']]);
  store.close();
});

test('the clean-up leaves a copy alone that is not in its place yet, however old its date is', async () => {
  const { store, files, one, text } = await forWorker('old.txt');
  copiesWith(`/bin/cp -pR "$2" "$3"; touch -t 200001010000 "$3"; touch "${mine}/made"; ${waits(`[ -e "${mine}/go" ]`)}`, 20_000);
  const coming = files.arrive(text, one, never);
  await eventually(() => expect(existsSync(join(mine, 'made'))).toBe(true));
  await files.purge();
  writeFileSync(join(mine, 'go'), '');
  expect(await coming).toBe(text);
  expect(readFileSync(text, 'utf8')).toBe('Hello');
  store.close();
});

test.each(['gone', 'a link'])('a file for a team that is %s by the time it is copied is told, and an odd name is no option of a program', async (what) => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const one = { id: 'one', lead: { chatId: 'lead' } } as Chat;
  store.chat = ((id: string) => (id === 'one' ? one : { id }) as Chat);
  store.workers = () => [one];
  const said: string[] = [];
  files.onNotPassed = (_, { name }) => said.push(name);
  const { signal } = new AbortController();
  const [odd, other] = [(await files.add({ file: { from: make('-rf $(x).txt') } })).file, (await files.add({ file: { from: make('other.txt') } })).file];
  files.take('lead', [odd.id, other.id]);
  const path = files.pathOf(other.id)!;
  const text = files.passOn(`${files.pathOf(odd.id)} and ${path}`, one);
  rmSync(path);
  if (what === 'a link') symlinkSync(join(mine, '-rf $(x).txt'), path);
  const now = await files.arrive(text, one, signal);
  expect(now).toContain('“other.txt” (Puffin could not copy this file for you, so you cannot read it)');
  expect([said, store.filesOf('one').map(({ name }) => name), readdirSync(join(mine, 'files', 'new'))]).toEqual([['other.txt'], [odd.name], []]);
  expect(readFileSync(now.split(' and ')[0]!, 'utf8')).toBe('Hello');
  store.close();
});

test('a file for a team is a copy of its own, is there before its path is given, and does not hold up the engine', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const { signal } = new AbortController();
  const chats = ['lead', 'one', 'two'].map((id) => ({ id, ...(id !== 'lead' && { lead: { chatId: 'lead' } }) }) as Chat);
  const [, one, two] = chats as [Chat, Chat, Chat];
  store.chat = ((id: string) => chats.find((chat) => chat.id === id));
  store.workers = () => [one, two];
  const { file } = await files.add({ file: { from: make('large.txt', Buffer.alloc(300 << 20, 7)) } });
  files.take('lead', [file.id]);
  const from = files.pathOf(file.id)!;
  const text = `Use ${from}`;

  const named = files.passOn(text, one);
  expect(files.isHere(text, one)).toBe(false); // So a message during a turn waits.
  const own = named.slice('Use '.length);
  expect([own.startsWith(files.ofChat('one')), existsSync(own)]).toEqual([true, false]);
  let [last, longest] = [performance.now(), 0];
  const look = () => ([last, longest] = [performance.now(), Math.max(longest, performance.now() - last)]);
  const timer = setInterval(look, 5);
  expect(await files.arrive(named, one, signal)).toBe(named);
  look();
  clearInterval(timer);
  expect(longest).toBeLessThan(100); // Nothing else waited while it was copied.
  expect(files.isHere(text, one)).toBe(true);
  writeFileSync(own, 'Changed by a program of the worker');
  expect(statSync(from).size).toBe(300 << 20);

  // The engine went down during the copy: its record is there, and the next turn brings the file.
  rmSync(files.ofChat('one'), { recursive: true });
  expect(await files.arrive(named, one, signal)).toBe(named);
  expect(existsSync(own)).toBe(true);

  // It cannot be read: the text says so, and so does Puffin.
  const said: string[] = [];
  files.onNotPassed = (to, { name }) => said.push(`${to.id} ${name}`);
  const late = files.passOn(text, two);
  rmSync(files.ofChat('lead'), { recursive: true });
  rmSync(files.ofChat('one'), { recursive: true });
  expect(await files.arrive(late, two, signal)).toBe('Use “large.txt” (Puffin could not copy this file for you, so you cannot read it)');
  expect([said, store.filesOf('two')]).toEqual([['two large.txt'], []]);
  expect(readdirSync(join(mine, 'files', 'new'))).toEqual([]);
  store.close();
});

test('the empty folder of a chat that did not start goes, and no other', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  store.chat = ((id: string) => (id === 'c' ? { id } : undefined)) as never;
  for (const path of ['c', 'gone', 'full/x']) mkdirSync(join(mine, 'files', path), { recursive: true });
  await files.purge();
  expect(readdirSync(join(mine, 'files')).sort()).toEqual(['c', 'full']);
  store.close();
});

test('a file for someone in a team that cannot be copied is told to the user and to the lead, once', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const [lead, one] = ['lead', 'one'].map((id) => ({ id, ...(id !== 'lead' && { lead: { chatId: 'lead' } }) }) as Chat) as [Chat, Chat];
  store.chat = ((id: string) => [lead, one].find((chat) => chat.id === id));
  store.workers = () => [one];
  const { file } = await files.add({ file: { from: make('logo.txt') } });
  files.take('lead', [file.id]);
  const said: string[] = [];
  files.onNotPassed = (to, { name }) => said.push(`${to.id} ${name}`);
  const text = `Use ${files.pathOf(file.id)} here.`;
  const { signal } = new AbortController();
  const none = 'Use “logo.txt” (Puffin could not copy this file for you, so you cannot read it) here.';
  writeFileSync(files.ofChat('one'), ''); // No folder can come there.
  expect(await files.arrive(files.passOn(text, one), one, signal)).toBe(none);
  expect([files.passOn(text, one), files.isHere(text, one), said]).toEqual([none, true, ['one logo.txt']]);
  rmSync(files.ofChat('one'));
  await files.tidy('one'); // Each turn tries it again.
  const named = await files.arrive(files.passOn(text, one), one, signal);
  expect(named).toContain(files.ofChat('one'));
  expect(existsSync(files.pathOf(store.filesOf('one')[0]!.id)!)).toBe(true);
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
  const last = given[0]!.at(-1)!;
  const wide = last.kind === 'text' ? Buffer.alloc(24) : readFileSync(last.path);
  expect([wide.readUInt32BE(16), wide.readUInt32BE(20)]).toEqual([2000, 400]);
  expect(prompts[0]).toContain('you get 7 pictures from it with this message');
  const about = (many: string) => `Claude Code sees ${many} from this video.`;
  expect(itemsOf(client, chatId)[0]!.files!.map((file) => file.about?.replace(/^Fake agent/, 'Claude Code'))).toEqual([about('7 pictures'), about('7 pictures'), about('7 pictures'), about('one picture'), expect.stringContaining('could not make pictures'), undefined]);
});

test('what someone in a team writes about a file is about their own copy of it, and back again', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const [lead, one, two] = ['lead', 'one', 'two'].map((id) => ({ id, ...(id !== 'lead' && { lead: { chatId: 'lead' } }) }) as Chat) as [Chat, Chat, Chat];
  store.chat = ((id: string) => [lead, one, two].find((chat) => chat.id === id));
  store.workers = () => [one, two];
  const from = make('logo.txt');
  const mark = (path: string) => execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path], { encoding: 'utf8' }).trim();
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;66f0a1b2;Safari;', from]);
  const { file } = await files.add({ file: { from } });
  files.take('lead', [file.id]);
  expect(mark(files.pathOf(file.id)!)).toBe(mark(from)); // The system still knows that it came from the internet.
  const first = `Use ${files.pathOf(file.id)}, twice: ${files.pathOf(file.id)}`;
  const { signal } = new AbortController();
  const toOne = await files.arrive(files.passOn(first, one), one, signal);
  expect(toOne).not.toContain(files.ofChat('lead'));
  expect(store.filesOf('one')).toMatchObject([{ name: 'logo.txt' }]);
  expect(readFileSync(files.pathOf(store.filesOf('one')[0]!.id)!, 'utf8')).toBe('Hello');
  expect(mark(files.pathOf(store.filesOf('one')[0]!.id)!)).toBe(mark(from));
  expect(files.passOn(toOne, lead)).toBe(first);
  const toTwo = files.passOn(toOne, two);
  expect(toTwo).toContain(files.ofChat('two'));
  expect(files.passOn(first, two)).toBe(toTwo); // Not a second copy.
  // Someone who is not in it names nothing.
  const other = { id: 'other' } as Chat;
  store.workers = () => [];
  expect(files.passOn(first, other)).toBe(first);
  store.close();
});

test('the files of a chat are deleted with it, long after it was removed', async () => {
  const store = new Store(mine);
  const files = new Files(store, join(mine, 'files'));
  const removed = aChat('gone', 'p', { removedAt: 1 });
  for (const one of [removed, aChat('stays', 'p')]) store.putChat(one);
  for (const id of ['gone', 'stays']) files.take(id, [(await files.add({ file: { from: make(`${id}.txt`) } })).file.id]);
  const chats = new Chats(store, null, undefined, files);
  const going = chats.purge();
  expect(() => chats.restoreChat('gone')).toThrow('too long ago'); // Not a chat without its files.
  await going;
  expect(readdirSync(join(mine, 'files', 'new'))).toEqual([]);
  expect([existsSync(files.ofChat('gone')), existsSync(files.ofChat('stays'))]).toEqual([false, true]);
  expect([store.filesOf('gone'), store.filesOf('stays')]).toMatchObject([[], [{ name: 'stays.txt' }]]);
  store.close();
});

test('a photo that was made with the camera on its side stands up', async () => {
  // As a phone writes it: the pixels lie, and a number says how to turn them.
  execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', make('plain.png', png(400, 200)), '--out', join(mine, 'plain.jpg')]);
  const plain = readFileSync(join(mine, 'plain.jpg'));
  const notes = Buffer.from(['ffe10022', '457869660000', '49492a0008000000', '0100', '120103000100000006000000', '00000000'].join(''), 'hex');
  const client = await online();
  const file = await addTo(client, make('photo.jpg', Buffer.concat([plain.subarray(0, 2), notes, plain.subarray(2)])));
  expect(file).toMatchObject({ kind: 'image', width: 200, height: 400 });
  const { picture } = await client.ask('loadFile', { fileId: file.id, isLarge: true });
  writeFileSync(join(mine, 'shown.jpg'), Buffer.from(picture!.split(',')[1]!, 'base64'));
  const said = execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', join(mine, 'shown.jpg')], { encoding: 'utf8' });
  expect(said).toMatch(/pixelWidth: 200\s+pixelHeight: 400/);
});
