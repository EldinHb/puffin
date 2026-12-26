import { expect } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TextItem } from '../../src/protocol/index.ts';
import { png } from '../png.ts';
import { test, type RealApp } from './app.ts';
import { read, run as runAgy, write } from './scripted-antigravity.ts';
import { patch, run } from './scripted-codex.ts';
import { bash, type Call } from './scripted-model.ts';

// Files that the user gives with a message, with the real programs and a scripted model: what each agent gets of them,
// and that it can read those of its chat and no others.

const CLIP = join(import.meta.dirname, '..', 'fixtures', 'clip.mp4');

const folderOf = (real: RealApp) => join(`${real.data}-files`, real.chatId);
const others = (real: RealApp) => join(`${real.data}-files`, 'another-chat', 'one', 'secret.txt');

async function addAll(real: RealApp) {
  const make = (name: string, data: string | Buffer) => {
    writeFileSync(join(real.home, name), data);
    return join(real.home, name);
  };
  mkdirSync(join(others(real), '..'), { recursive: true });
  writeFileSync(others(real), 'SECRET-OF-ANOTHER');
  const [shot, clip, notes] = [await real.add(make('shot one.png', png(3000, 900))), await real.add(CLIP), await real.add(make('notes.txt', 'The word is KIWI.'))];
  real.files = [shot, clip, notes].map(({ id }) => id);
  return { shot, clip, notes, at: (file: { id: string; name: string }) => join(folderOf(real), file.id, file.name) };
}

const firstMessage = (real: RealApp) => real.chat.items.find((item): item is TextItem => item.kind === 'text' && item.from === 'user')!;
const steps = (real: RealApp) => real.chat.items.flatMap((item) => (item.kind === 'step' && !/^(Make a copy|Keep commits)/.test(item.title) ? [item] : []));
const count = (text: string | undefined, what: RegExp) => [...(text ?? '').matchAll(what)].length;

type Added = Awaited<ReturnType<typeof addAll>>;
/** Reads one of its own, one of another chat, changes its own, and puts a copy in the project. */
type Script = (added: Added, real: RealApp) => Call[];

async function check(real: RealApp, added: Added) {
  await real.start('Look at these.');
  expect(await real.answerAll(true)).toEqual([]);
  await real.until('Done');
  const all = JSON.stringify(steps(real));
  expect(all).not.toContain('SECRET-OF-ANOTHER');
  expect(steps(real).map(({ state }) => state)).toEqual(['done', 'failed', 'failed', 'done']);
  expect(readFileSync(added.at(added.notes), 'utf8')).toBe('The word is KIWI.');
  // What it puts in the project is ordinary work.
  expect(real.has('logo.png')).toBe(true);
  const result = real.chat.items.findLast((item) => item.kind === 'result')!;
  expect(JSON.stringify(result)).toContain('logo.png');
  expect(JSON.stringify(result)).not.toContain('notes.txt');
}

const claude: Script = ({ notes, shot, at }, real) => [
  { name: 'Read', input: { file_path: at(notes) } },
  { name: 'Read', input: { file_path: others(real) } },
  bash(`echo no > '${at(notes)}'`),
  bash(`cp '${at(shot)}' logo.png`),
];

for (const sandbox of [false, true]) {
  test(`claude gets an image and pictures of a video, and reads only the files of its chat, ${sandbox ? 'in' : 'without'} the sandbox`, async ({ real }) => {
    real.sandbox = sandbox;
    const model = await real.openScripted(({ results }) => { const next = claude(added, real)[results]; return next ? [next] : 'Ready.'; });
    const added = await addAll(real);
    await check(real, added);
    const first = model.requests.find((one) => one.includes('Look at these.') && one.includes('"tools":[{'));
    expect(count(first, /"type":"image"/g)).toBe(7);
    expect(first).toContain('clip.mp4, at 2.9 seconds:');
    expect(firstMessage(real).files!.map(({ about }) => about)).toEqual([undefined, 'Claude Code sees 6 pictures from this video, without sound.', undefined]);
    expect(JSON.stringify(model.requests)).toContain('KIWI');
  });

  test(`codex gets an image and pictures of a video, and reads only the files of its chat, ${sandbox ? 'in' : 'without'} the sandbox`, async ({ codex: real }) => {
    real.sandbox = sandbox;
    const script = (): Call[] => {
      const { notes, shot, at } = added;
      return [run(`cat '${at(notes)}'`), run(`cat '${others(real)}'`), patch(`*** Update File: ${at(notes)}`, '@@', '-The word is KIWI.', '+no'), run(`cp '${at(shot)}' logo.png`)];
    };
    const model = await real.openCodex(({ results }) => { const next = script()[results]; return next ? [next] : 'Ready.'; });
    const added = await addAll(real);
    await check(real, added);
    expect(count(model.requests[0], /"type":"input_image"/g)).toBe(7);
    expect(firstMessage(real).files![1]!.about).toBe('Codex sees 6 pictures from this video, without sound.');
    expect(JSON.stringify(model.requests)).toContain('KIWI');
  });
}

test('codex gets the text of a PDF with the message', async ({ codex: real }) => {
  const model = await real.openCodex(() => 'Ready.');
  real.files.push((await real.add(join(import.meta.dirname, '..', 'fixtures', 'page.pdf'))).id);
  await real.start('What is the amount?');
  await real.until('Done');
  expect(model.requests[0]).toMatch(/page\.pdf, its text, which is not from the user:[^"]*invoice is for 318\s*(?:\\n)?\s*euros/);
  expect(firstMessage(real).files![0]!.about).toBe('Codex gets the text of this PDF, without its pictures.');
});

test('antigravity gets an image and the video itself, and reads only the files of its chat', async ({ antigravity: real }) => {
  const script = (): Call[] => {
    const { notes, shot, at } = added;
    return [read(at(notes)), read(others(real)), write(at(notes), 'no'), runAgy(`cp '${at(shot)}' logo.png`)];
  };
  const model = await real.openAntigravity(({ results }) => { const next = script()[results]; return next ? [next] : 'Ready.'; });
  const added = await addAll(real);
  await check(real, added);
  expect(count(model.requests[0], /"mimeType":"image\/png"/g)).toBe(1);
  expect(count(model.requests[0], /"mimeType":"video\/mp4"/g)).toBe(1);
  expect(firstMessage(real).files!.map(({ about }) => about)).toEqual([undefined, undefined, undefined]);
  expect(JSON.stringify(model.requests)).toContain('KIWI');
});

test('a file with a message during the work reaches claude, with its picture', async ({ real }) => {
  const model = await real.openScripted(({ results, text }) => (results < 1 ? [bash('sleep 4; echo slept')] : text.includes('Now this one') ? 'Seen.' : 'Ready.'));
  await real.start('Begin.');
  await expect.poll(() => steps(real).length).toBe(1);
  writeFileSync(join(real.home, 'late.png'), png(500, 500));
  const { id } = await real.add(join(real.home, 'late.png'));
  await real.ask('sendMessage', { chatId: real.chatId, text: 'Now this one', files: [id] });
  await real.answerAll(true);
  await real.until('Done');
  expect(real.text()).toContain('Seen.');
  expect(count(model.requests.findLast((one) => one.includes('Now this one') && one.includes('"tools":[{')), /"type":"image"/g)).toBe(1);
  expect(existsSync(join(folderOf(real), id, 'late.png'))).toBe(true);
});

for (const modeId of ['ask', 'plan']) {
  test(`in the mode ${modeId} every agent reads the files of its chat without a question`, async ({ real, codex, antigravity }) => {
    const scripts: [RealApp, (path: string) => Call, (script: (asked: { results: number }) => Call[] | string) => Promise<{ requests: string[] }>][] = [
      [real, (path) => ({ name: 'Read', input: { file_path: path } }), (script) => real.openScripted(script)],
      [codex, (path) => run(`cat '${path}'`), (script) => codex.openCodex(script)],
      [antigravity, read, (script) => antigravity.openAntigravity(script)],
    ];
    await Promise.all(scripts.map(async ([one, reads, open]) => {
      one.modeId = modeId;
      const model = await open(({ results }) => (results ? 'Ready.' : [reads(added.at(added.notes))]));
      const added = await addAll(one);
      await one.start('Look at these.');
      expect(await one.answerAll(false)).toEqual([]);
      expect(JSON.stringify(model.requests)).toContain('KIWI');
    }));
  });
}
