import { execFileSync } from 'node:child_process';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { mayLoad, readPlugin } from '../src/engine/plugin-folder.ts';

const RESERVED = [{ id: 'git', name: 'Git' }, { id: 'files', name: 'Files' }];
const about = { id: 'moss', name: 'Moss', description: 'Green', version: '1.0', api: 1, theme: { seed: '#5f8a3a' } };
let folder: string;

beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'puffin-plugin-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function put(files: Record<string, string | Buffer>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
}
const manifest = (change: object = {}) => put({ 'plugin.json': JSON.stringify({ ...about, ...change }) });
const read = () => readPlugin(folder, RESERVED);
/** What is wrong with it, in one text. */
async function wrong(): Promise<string> {
  const found = await read();
  expect(mayLoad(found)).toBe(!found.findings.some(({ level }) => level === 'error'));
  return found.findings.map(({ level, where, message }) => `${level} ${where}: ${message}`).join('\n');
}

test('a theme in a folder loads, and so does Ledger that comes with Puffin', async () => {
  manifest();
  const found = await read();
  expect(found.findings).toEqual([]);
  expect(found.manifest).toMatchObject({ id: 'moss', permissions: [], tabs: [], theme: { seed: '#5f8a3a', icons: 'rounded', sizes: {} } });
  expect(mayLoad(found)).toBe(true);
  const own = await readPlugin(join(import.meta.dirname, '../src/plugins/ledger'), RESERVED);
  expect([own.findings, mayLoad(own)]).toEqual([[], true]);
});

test('another byte or name is another plugin, and what belongs to git or the Finder does not count', async () => {
  manifest();
  put({ 'a.txt': 'one' });
  const { hash, files } = await read();
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  put({ '.git/config': 'x', '.DS_Store': 'x' });
  chmodSync(join(folder, 'a.txt'), 0o755);
  expect(await read()).toMatchObject({ hash, files });
  put({ 'a.txt': 'onf' });
  expect((await read()).hash).not.toBe(hash);
  put({ 'a.txt': 'one', 'b.txt': '' });
  const more = (await read()).hash;
  expect(more).not.toBe(hash);
  rmSync(join(folder, 'b.txt'));
  expect((await read()).hash).toBe(hash);
});

test('what is wrong is said with its place, and what to do', async () => {
  expect(await wrong()).toBe('error plugin.json: This file is missing. It says what the plugin is.');
  put({ 'plugin.json': '{ "id": ' });
  expect(await wrong()).toMatch(/^error plugin.json: This is not JSON: /);
  put({ 'plugin.json': Buffer.from([0x22, 0xff, 0x22]) });
  expect(await wrong()).toMatch(/^error plugin.json: This is not JSON: /);
  put({ 'plugin.json': 'null' });
  expect(await wrong()).toMatch(/^error plugin.json: /);
  manifest({ extra: 1, name: undefined, theme: { sizes: { lh: 9, 't-body': 1 }, icons: 'round', colours: { dark: { pane: 'red' } } } });
  const all = await wrong();
  for (const one of ['Puffin does not know “extra” here.', 'plugin.json: name: This is missing.', 'plugin.json: theme.sizes.lh: This can be 1.9 at most.', 'plugin.json: theme.sizes.t-body: This has to be 12 or more.', 'plugin.json: theme.icons: This has to be one of rounded, sharp.', 'plugin.json: theme.colours.dark.pane: This has to be a colour such as #1c7c8c.'])
    expect(all).toContain(one);
  for (const newer of [{ api: 2, more: 1 }, { needs: '1.7', theme: { later: 1 } }]) {
    manifest(newer);
    expect(await wrong()).toBe('error plugin.json: This plugin is for a newer Puffin. Update Puffin first.');
  }
  rmSync(folder, { recursive: true });
  expect(await wrong()).toContain('There is no such folder.');
});

test('no plugin can go by the name of Puffin or of what comes with it, also not with other letters', async () => {
  for (const name of ['Puffin', 'puffin', 'P u f f i n', 'Рuffin', 'Puffın Updates', 'Pụffin', 'PUFF1N', 'Git', 'Gіt', 'GIT', 'G·i·t', 'G1t', 'Files', 'Fi1es', 'ＧＩＴ', 'Puffin Security', 'My Puffin', 'Pufẜin Мoss', 'Аpp size', 'Moss\nPuffin', 'Mo\u200bss', '\u202eMoss', ' Moss', 'x'.repeat(41)]) {
    manifest({ name });
    expect([name, await wrong()]).toEqual([name, expect.stringMatching(/^error plugin.json: name: /)]);
  }
  for (const id of ['git', 'g-i-t', 'g1t', 'puffin', 'puffin-core', 'p-uffin', 'fi1es', 'x'.repeat(41), '../x', 'Moss', 'a.b', '']) {
    manifest({ id });
    expect([id, await wrong()]).toEqual([id, expect.stringMatching(/^error plugin.json: id: /)]);
  }
  for (const name of ['Digital', 'GitLab issues', 'Grün', 'Größe der App', 'Мох', 'Мох Garden', '苔', 'App size']) {
    manifest({ name });
    expect([name, await wrong()]).toEqual([name, '']);
  }
  for (const version of ['', 'latest', '1.0.0.0', '1.0-beta', '-1']) {
    manifest({ version });
    expect([version, await wrong()]).toEqual([version, expect.stringContaining('error plugin.json: version')]);
  }
});

test('a folder that wants out, hides something or is too much is refused, and nothing outside is read', async () => {
  const secret = mkdtempSync(join(tmpdir(), 'puffin-outside-'));
  writeFileSync(join(secret, 'key.txt'), 'SECRET');
  try {
    const bad: [() => void, RegExp][] = [
      [() => symlinkSync(join(secret, 'key.txt'), join(folder, 'x.txt')), /x\.txt: This is a link/],
      [() => symlinkSync(secret, join(folder, 'x')), /x: This is a link/],
      [() => execFileSync('mkfifo', [join(folder, 'pipe')]), /pipe: This is no ordinary file/],
      [() => put({ 'a\u202etxt.js': '' }), /cannot be seen/],
      [() => put({ 'a\nb': '' }), /cannot be seen/],
      [() => put({ ['d/'.repeat(25) + 'x']: '' }), /Folders can be 20 deep/],
      [() => { put({ big: '' }); truncateSync(join(folder, 'big'), 21 * 1024 * 1024); }, /big: A plugin can be 20 MB/],
      [() => { for (let one = 0; one < 2000; one++) put({ [`many/${one}`]: '' }); }, /can have 2000 files/],
      [() => { put({ closed: '' }); chmodSync(join(folder, 'closed'), 0); }, /could not read all of this folder \(EACCES\)/],
    ];
    for (const [make, says] of bad) {
      manifest();
      make();
      const found = await read();
      expect(found.findings.map(({ where, message }) => `${where}: ${message}`).join()).toMatch(says);
      expect([says, mayLoad(found), found.hash]).toEqual([says, false, '']);
      expect([...found.files.values()].join()).not.toContain('SECRET');
      rmSync(folder, { recursive: true, force: true });
      mkdirSync(folder);
    }
  } finally {
    rmSync(secret, { recursive: true, force: true });
  }
  put({ 'plugin.json': `{"id":"moss","theme":${'['.repeat(100_000)}${']'.repeat(100_000)}}` });
  expect(await wrong()).toContain('error plugin.json');
  put({ 'plugin.json': `"${'x'.repeat(300_000)}"` });
  expect(await wrong()).toContain('256 kB at most');
  put({ 'plugin.json': '{"__proto__":{"api":1},"constructor":1,"id":"moss"}' });
  expect(await wrong()).toContain('error plugin.json');
  expect(({} as { api?: number }).api).toBeUndefined();
});

test('what a theme names is there, and what cannot be read is said before', async () => {
  const font = readFileSync(join(import.meta.dirname, '../src/ui/theme/fonts/roboto-slab-latin-wght-normal.woff2'));
  put({ 'fonts/moss.woff2': font, 'fonts/not.woff2': 'nothing' });
  manifest({ theme: { sizes: { font: ['Moss Sans', 'Georgia'] }, fonts: [{ name: 'Moss Sans', file: 'fonts/moss.woff2' }] } });
  expect(await wrong()).toBe('');
  manifest({ theme: { fonts: [{ name: 'Moss Sans', file: 'fonts/moss.woff2' }, { name: 'A', file: 'fonts/not.woff2' }, { name: 'google sans code', file: 'gone.woff2' }], sizes: { font: ['A', 'google sans code'] } } });
  expect((await wrong()).split('\n')).toEqual([
    expect.stringContaining('warning plugin.json: theme.fonts.0: No size uses “Moss Sans”.'),
    'error plugin.json: theme.fonts.1: fonts/not.woff2 is no font in the form .woff2.',
    'error plugin.json: theme.fonts.2: There is no file gone.woff2.',
    'error plugin.json: theme.fonts.2: “google sans code” is a font of Puffin. Give this one another name.',
  ]);
  manifest({ theme: { colours: { dark: { 'on-surface': '#444444', pane: '#333333' }, light: { pane: '#ffffff' } } } });
  expect(await wrong()).toBe('warning plugin.json: theme.colours.dark.on-surface: This has a contrast of 1.2 to 1 on pane, and needs 4.5. Puffin will use another tone.');
});

test('a file that is a second name of another one is only read, and copied by what is in it', async () => {
  manifest();
  put({ 'a.txt': 'one' });
  linkSync(join(folder, 'a.txt'), join(folder, 'b.txt'));
  expect(mayLoad(await read())).toBe(true);
});
