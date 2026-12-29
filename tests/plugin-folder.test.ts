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

test('a plugin that asks an agent needs 1.4, and cannot say anything about the question before it', async () => {
  for (const needs of [undefined, '1.3']) {
    manifest({ permissions: ['agents:ask'], needs });
    expect(await wrong()).toMatch(/^warning plugin.json: needs: Say "needs": "1.4", because asking an agent came with that/);
  }
  manifest({ permissions: ['agents:ask'], needs: '1.4' });
  expect(await wrong()).toBe('');
  for (const field of ['asksFirst', 'asksFreely']) {
    manifest({ permissions: ['agents:ask'], needs: '1.4', [field]: false });
    expect(await wrong()).toBe(`error plugin.json: Puffin does not know “${field}” here.`);
  }
});

test('what is wrong is said with its place, and what to do', async () => {
  expect(await wrong()).toBe('error plugin.json: This file is missing. It says what the plugin is.');
  put({ 'plugin.json': '{ "id": ' });
  expect(await wrong()).toMatch(/^error plugin.json: There is a mistake in how this file is written, so it cannot be read: /);
  put({ 'plugin.json': Buffer.from([0x22, 0xff, 0x22]) });
  expect(await wrong()).toMatch(/^error plugin.json: There is a mistake in how this file is written, so it cannot be read: /);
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
  // Deep blue in some places, beside what a seed gives: that is nearly grey.
  const blue = { 'surface': '#101a2b', 'surface-container-lowest': '#0c1524', 'surface-container-low': '#131f33', 'surface-container': '#17243a', 'surface-container-high': '#1b2a43', 'surface-container-highest': '#20304c', 'pane': '#142238', 'pane-2': '#1a2a43', 'raised': '#22344f' };
  manifest({ theme: { seed: '#2b4a7d', colours: { dark: blue } } });
  expect(await wrong()).toMatch(/^warning plugin.json: theme.colours.dark: Set "background" in theme.dark, because the backgrounds that you did not name are nearly grey: card\.$/);
  for (const dark of [{ ...blue, card: '#1c2d47' }, { pane: '#202020' }, { primary: '#f0c45b' }]) {
    manifest({ theme: { seed: '#2b4a7d', colours: { dark } } });
    expect(await wrong()).toBe('');
  }
  // With the two colours nothing is left, also beside single ones, and one mode is enough.
  for (const theme of [{ dark: { background: '#101a2b' } }, { light: { background: '#dce6f8', accent: '#8a6200' }, dark: { background: '#101a2b' }, colours: { dark: { card: '#1c2d47' } } }]) {
    manifest({ theme });
    expect(await wrong()).toBe('');
  }
  // A night look in light too: Puffin would make grey of it. And one line for each text, however many backgrounds it is on.
  manifest({ theme: { colours: { light: { pane: '#0d192b', card: '#152742', surface: '#0b1526', outline: '#223344' } } } });
  expect((await wrong()).split('\n')).toEqual([expect.stringContaining('The backgrounds in light are not light enough (surface, pane, card). Puffin makes them lighter'), expect.stringContaining('Set "background" in theme.light'), expect.stringContaining('theme.colours.light.outline: This has a contrast of 1')]);
});

test('a file that is a second name of another one is only read, and copied by what is in it', async () => {
  manifest();
  put({ 'a.txt': 'one' });
  linkSync(join(folder, 'a.txt'), join(folder, 'b.txt'));
  expect(mayLoad(await read())).toBe(true);
});

test('screens, commands and settings say what they show, and all that they name is there', async () => {
  const icon = 'bar_chart';
  const good = {
    categories: [{ id: 'side', name: 'Sizes', icon, order: 5, panel: 'side.html' }],
    tabs: [{ id: 'main', name: 'App size', icon, panel: 'pages/main.html' }],
    commands: [{ id: 'show', name: 'Show it', icon, opens: 'main' }, { id: 'go', name: 'Do it', icon, runs: true }],
    replaces: [{ screen: 'start', panel: 'side.html' }],
    blocks: [{ kinds: ['mermaid', 'c++'], opens: 'main' }],
    code: 'lib/main.js',
    permissions: ['agents:tools', 'agents:words'],
    agent: { tools: [{ name: 'find', title: 'Find it', description: 'Finds it.', input: [{ name: 'what', about: 'What to find.', type: 'text' }] }], skills: [{ id: 'how', name: 'How', when: 'Read it first.', file: 'how.md' }], prompts: [{ id: 'p', name: 'P', text: 'Do it.' }] },
    slots: [{ id: 'badge', where: 'category', category: 'side' }, { id: 'line', where: 'reply', opens: 'main' }, { id: 'end', where: 'result' }],
    settings: [
      { id: 'all', name: 'Show all', type: 'switch', default: true },
      { id: 'most', name: 'At most', type: 'number', default: 3, min: 1, max: 9 },
      { id: 'unit', name: 'Unit', type: 'choice', default: 'kB', choices: [{ value: 'kB', name: 'Kilobytes' }, { value: 'MB', name: 'Megabytes' }] },
      { id: 'title', name: 'Title', about: 'Above the list.', type: 'text' },
    ],
    layout: { rail: ['files', 'moss.side'], hidden: ['search'], sidebar: 'right', density: 'compact' },
  };
  put({ 'side.html': '', 'pages/main.html': '', 'lib/main.js': '', 'how.md': 'Like this.' });
  manifest(good);
  expect(await wrong()).toBe('');

  const eye = { id: 'words', name: 'Copy editor', line: 'reads what people read', file: 'how.md' };
  put({ 'long.md': 'x'.repeat(4001) });
  manifest({ ...good, needs: '1.3', agent: { specialists: [eye] } });
  expect(await wrong()).toBe('');
  expect((await read()).manifest!.agent!.specialists).toEqual([{ ...eye, model: 'strong', text: 'Like this.' }]);

  const [side, tab, command] = [good.categories[0]!, good.tabs[0]!, good.commands[0]!];
  const bad: [object, string][] = [
    [{ tabs: [{ ...tab, panel: 'gone.html' }] }, 'error plugin.json: tabs.0: There is no file gone.html.'],
    [{ tabs: [{ ...tab, panel: undefined }] }, 'error plugin.json: tabs.0: Say which page it shows'],
    [{ tabs: [{ ...tab, panel: '../main.html' }] }, 'error plugin.json: tabs.0.panel: This has to be an .html file in its folder.'],
    [{ tabs: [tab, tab] }, 'error plugin.json: tabs.1.id: There are two with the name “main”.'],
    [{ tabs: [{ ...tab, name: 'Size\u202e' }] }, 'error plugin.json: tabs.0.name: This has to be one line'],
    [{ tabs: [{ ...tab, id: 'a.b' }] }, 'error plugin.json: tabs.0.id'],
    [{ categories: [0, 1, 2, 3].map((one) => ({ ...side, id: `side${one}` })) }, 'error plugin.json: categories: This can be 3 of them at most.'],
    [{ categories: [{ ...side, panel: undefined }] }, 'error plugin.json: categories.0'],
    [{ commands: [{ ...command, opens: 'other' }] }, 'error plugin.json: commands.0.opens: There is no tab “other” in this plugin.'],
    [{ commands: [{ ...command, opens: undefined }] }, 'warning plugin.json: commands.0: This command does nothing.'],
    [{ replaces: [{ screen: 'approvals', panel: 'side.html' }] }, 'error plugin.json: replaces.0.screen: This has to be one of start, board, files, search, git.'],
    [{ replaces: [good.replaces[0], good.replaces[0]] }, 'There are two for this screen.'],
    [{ blocks: [{ kinds: ['mermaid'], opens: 'other' }] }, 'error plugin.json: blocks.0.opens'],
    [{ settings: [{ id: 'most', name: 'At most', type: 'number', default: 30, max: 9 }] }, 'error plugin.json: settings.0.default'],
    [{ settings: [{ ...good.settings[2], default: 'GB' }] }, 'error plugin.json: settings.0.default'],
    [{ code: 'gone.js' }, 'error plugin.json: code: There is no file gone.js.'],
    [{ code: '../main.js' }, 'error plugin.json: code: This has to be a .js file in its folder.'],
    [{ code: undefined, commands: [], agent: undefined }, 'error plugin.json: slots.0: Only code can do this.'],
    [{ code: undefined, slots: [], agent: undefined }, 'error plugin.json: commands.1.runs: Only code can do this.'],
    [{ slots: [{ id: 'badge', where: 'category', category: 'other' }] }, 'error plugin.json: slots.0.category: There is no category “other” in this plugin.'],
    [{ slots: [good.slots[0], { ...good.slots[0], id: 'again' }] }, 'error plugin.json: slots.1: There are two for this category.'],
    [{ slots: [good.slots[1], good.slots[1]] }, 'error plugin.json: slots.1.id: There are two with the name “line”.'],
    [{ slots: ['a', 'b', 'c'].map((id) => ({ id, where: 'reply' })) }, 'error plugin.json: slots.2: A plugin can have 2 lines there at most.'],
    [{ slots: [{ id: 'line', where: 'reply', opens: 'other' }] }, 'error plugin.json: slots.0.opens: There is no tab “other” in this plugin.'],
    [{ slots: [{ id: 'line', where: 'approval' }] }, 'error plugin.json: slots.0'],
    [{ permissions: ['agents:words'] }, 'error plugin.json: agent.tools: Tools for agents need the right “agents:tools” in permissions.'],
    [{ permissions: ['agents:tools'] }, 'error plugin.json: agent.skills: Words for agents need the right “agents:words” in permissions.'],
    [{ agent: { tools: [{ ...good.agent.tools[0], name: 'go' }] } }, 'error plugin.json: agent.tools.0.name: Its code would have two things with the name “go”.'],
    [{ agent: { tools: [{ ...good.agent.tools[0], name: 'a'.repeat(39) }] } }, 'error plugin.json: agent.tools.0.name: This name is too long. In this plugin it can be '],
    [{ agent: { tools: [{ ...good.agent.tools[0], name: 'find_note' }] } }, 'error plugin.json: agent.tools.0.name: This has to be a name such as findNote'],
    [{ agent: { tools: [{ ...good.agent.tools[0], description: 'a\u202eb' }] } }, 'error plugin.json: agent.tools.0.description: This has to be a text of 1,000 characters'],
    [{ agent: { tools: [{ ...good.agent.tools[0], input: [{ name: 'a', about: 'x\ny', type: 'text' }] }] } }, 'error plugin.json: agent.tools.0.input.0.about'],
    [{ agent: { skills: [{ ...good.agent.skills[0], file: 'gone.md' }] } }, 'error plugin.json: agent.skills.0.file: There is no file gone.md.'],
    [{ agent: { skills: [{ ...good.agent.skills[0], text: 'Other words' }] } }, 'error plugin.json: agent.skills.0.text: Write this in how.md.'],
    [{ agent: { prompts: [{ id: 'p', name: 'P', text: ' ' }] } }, 'error plugin.json: agent.prompts.0.text'],
    [{ needs: '1.3', permissions: ['agents:tools'], agent: { specialists: [eye] } }, 'error plugin.json: agent.specialists: Words for agents need the right “agents:words” in permissions.'],
    [{ agent: { specialists: [eye] } }, 'warning plugin.json: needs: Say "needs": "1.3", because specialists came with that.'],
    [{ agent: { specialists: [{ ...eye, file: 'gone.md' }] } }, 'error plugin.json: agent.specialists.0.file: There is no file gone.md.'],
    [{ agent: { specialists: [{ ...eye, file: 'long.md' }] } }, 'error plugin.json: agent.specialists.0.file: This has to be a text of 4,000 characters'],
    [{ agent: { specialists: [{ ...eye, name: 'x'.repeat(41) }] } }, 'error plugin.json: agent.specialists.0.name: This has to be one line of 40 characters'],
    [{ agent: { specialists: [{ ...eye, line: 'a\nb' }] } }, 'error plugin.json: agent.specialists.0.line'],
    [{ agent: { specialists: [{ ...eye, mayChange: true }] } }, 'error plugin.json: agent.specialists.0: Puffin does not know “mayChange” here.'],
    [{ agent: { specialists: [{ ...eye, agent: 'codex' }] } }, 'error plugin.json: agent.specialists.0: Puffin does not know “agent” here.'],
    [{ layout: { hidden: ['chats'] } }, 'error plugin.json: layout.hidden.0: This has to be a category that can be missed, so not inbox, chats, plugins, settings.'],
    [{ description: 'x'.repeat(301) }, 'error plugin.json: description'],
  ];
  for (const [change, says] of bad) {
    manifest({ ...good, ...change });
    expect([says, await wrong()]).toEqual([says, expect.stringContaining(says)]);
  }
  manifest(good);
  put({ 'Puffin/kit.js': '' });
  expect(await wrong()).toContain('The folder “puffin” is for what Puffin adds.');
});

test('a key says for which site it is and how it goes along, and nobody can use it to set what only Puffin sets', async () => {
  const permissions = [{ right: 'network', hosts: ['api.example.com'] }];
  const key = { id: 'main', host: 'api.example.com', header: 'Authorization', prefix: 'Bearer ' };
  manifest({ permissions, needs: '1.1', keys: [key] });
  expect(await wrong()).toBe('');
  const bad: [object, string][] = [
    [{ host: 'other.example.com' }, 'error plugin.json: keys.0.host: Ask for this site too'],
    [{ host: 'https://api.example.com' }, 'error plugin.json: keys.0.host: This has to be the exact name'],
    [{ host: 'api.example.com:8443' }, 'error plugin.json: keys.0.host: This has to be the exact name'],
    [{ header: undefined, prefix: undefined }, 'error plugin.json: keys.0: Say how it goes along'],
    [{ query: 'key' }, 'error plugin.json: keys.0: Say how it goes along'],
    [{ header: undefined, query: 'key' }, 'error plugin.json: keys.0.prefix: Only a header'],
    [{ header: undefined, prefix: undefined, query: 'key' }, 'warning plugin.json: keys.0.query: Services often write addresses in their logs.'],
    [{ prefix: 'a\r\nHost: x' }, 'error plugin.json: keys.0.prefix'],
    ...['Host', 'Cookie', 'Connection', 'Content-Length', 'Transfer-Encoding', 'X-Forwarded-For'].map((header): [object, string] => [{ header }, `error plugin.json: keys.0.header: No key can go in the header “${header}”`]),
  ];
  for (const [change, message] of bad) {
    manifest({ permissions, needs: '1.1', keys: [{ ...key, ...change }] });
    expect([change, await wrong()]).toEqual([change, expect.stringContaining(message)]);
  }
  manifest({ permissions, needs: '1.1', keys: [key, key] });
  expect(await wrong()).toContain('There are two with the name “main”');
  manifest({ permissions, keys: [key] });
  expect(await wrong()).toContain('warning plugin.json: needs');
  manifest({ settings: [{ id: 'k', name: 'API key', type: 'text' }] });
  expect(await wrong()).toContain('warning plugin.json: settings.0: When this is for a key or password');
});

test('an account says where the user signs in, and can fill in nothing that Puffin itself fills in', async () => {
  const permissions = [{ right: 'network', hosts: ['api.example.com', 'far.example.net'] }];
  const account = { id: 'notes', name: 'Notes', authorize: 'https://login.example.com/{tenant}/authorize', token: 'https://login.example.com/{tenant}/token', fill: [{ id: 'tenant', name: 'Tenant' }], scopes: ['notes.read'], hosts: ['api.example.com'] };
  const say = (change: object = {}, more: object = {}) => {
    manifest({ permissions, needs: '1.2', accounts: [{ ...account, ...change }], ...more });
    return wrong();
  };
  expect(await say()).toContain('warning plugin.json: accounts.0.hosts.0: Puffin does not know that api.example.com belongs to login.example.com');
  expect(await say({ authorize: 'https://example.com/{tenant}/authorize', token: 'https://example.com/{tenant}/token' })).toBe('');
  const OURS = ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'code_verifier', 'grant_type', 'nonce', 'code', 'refresh_token', 'client_secret', 'response_mode'];
  for (const name of OURS) {
    expect([name, await say({ parameters: { [name]: 'x' } })]).toEqual([name, expect.stringContaining(`error plugin.json: accounts.0.parameters.${name}: Puffin fills this in itself.`)]);
    // As `fill` it would stand for a part of the path. No such name either, without its line too.
    const id = name.replaceAll(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
    expect([id, await say({ fill: [{ id, name: 'X' }], authorize: `https://login.example.com/{${id}}/authorize`, token: 'https://login.example.com/token' })]).toEqual([id, expect.stringContaining('error plugin.json: accounts.0.fill.0.id: Puffin fills in')]);
  }
  for (const name of ['Client_Id', 'STATE', 'client%5Fid', 'client%255Fid', '%73tate', 'client-id', ' state', 'state[]', 'a b']) expect([name, await say({ parameters: { [name]: 'x' } })]).toEqual([name, expect.stringContaining('error plugin.json: accounts.0.parameters')]);
  for (const place of ['authorize', 'token']) {
    for (const address of ['http://login.example.com/x', 'https://login.example.com', 'https://login.example.com:8443/x', 'https://a@login.example.com/x', 'https://login.example.com/x?state=1', 'https://login.example.com/x#y', 'https://{tenant}.example.com/x', 'https://login.example.com/x{tenant}', 'https://login.example.com/../{tenant}', 'https://127.0.0.1/x', 'https://localhost/x', 'https://login.example.com/%2e%2e/x', 'https://login.example.com\\@evil.example/x', 'https://login.example.com//x']) expect([place, address, await say({ [place]: address })]).toEqual([place, address, expect.stringContaining(`error plugin.json: accounts.0.${place}: This has to be an address`)]);
    expect(await say({ [place]: 'https://login.example.com/{other}/x' })).toContain(`accounts.0.${place}: There is no “other” in “fill”.`);
  }
  for (const [change, message] of [
    [{ hosts: ['www.example.com'] }, 'accounts.0.hosts.0: Ask for this site too'],
    [{ hosts: ['localhost'] }, 'accounts.0.hosts.0: This has to be the exact name'],
    [{ client: '04b07795-8ddb-461a-bbee-02f9e1bf7b46' }, 'accounts.0.client: This is an app of Microsoft itself'],
    [{ client: 'a b' }, 'accounts.0.client'],
    [{ secret: 'x' }, 'error plugin.json'],
    [{ scopes: ['a b'] }, 'accounts.0.scopes.0'],
    [{ scopes: [] }, 'accounts.0.scopes'],
    [{ name: 'Notes\u202E' }, 'accounts.0.name'],
    [{ fill: [...account.fill, { id: 'more', name: 'More' }] }, 'accounts.0.fill.1.id: Nothing uses'],
  ] as [object, string][]) expect([change, await say(change)]).toEqual([change, expect.stringContaining(message)]);
  expect(await say({}, { accounts: [account, account] })).toContain('two accounts or keys with the name “notes”');
  expect(await say({}, { needs: undefined })).toContain('warning plugin.json: needs: Say "needs": "1.2"');
  expect(await say({ authorize: 'https://login.microsoftonline.com/{tenant}/authorize', token: 'https://login.microsoftonline.com/{tenant}/token' })).toContain('Without “offline_access”');
  const tool = (change: object) => ({ code: 'main.js', permissions: [...permissions, 'agents:tools'], agent: { tools: [{ name: 'look', title: 'Look', description: 'Looks.', ...change }] } });
  put({ 'main.js': '' });
  expect(await say({}, tool({ fetches: 'notes' }))).not.toContain('error');
  expect(await say({}, tool({ fetches: 'other' }))).toContain('agent.tools.0.fetches: There is no account or key “other”');
  expect(await say({}, tool({ fetches: 'notes', onlyReads: true }))).toContain('Say “fetches” or “onlyReads”');
  // Nothing in a plugin can say when its tools ask.
  expect(await say({}, tool({ choice: 'never' }))).toContain('error');
});
