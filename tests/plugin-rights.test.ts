import { expect, test } from 'vitest';
import { addsOf, choicesAfter, Manifest, rightsOf, wantsMore } from '../src/protocol/index.ts';
import { checkPlugin } from '../src/engine/plugin-folder.ts';

const about = { id: 'size', name: 'App size', description: '', version: '1.0', api: 1 };
const manifest = (permissions: unknown[], change: object = {}) => Manifest.parse({ ...about, permissions, ...change });
const files = (...paths: string[]) => ({ right: 'files:read', paths });
const net = (...hosts: string[]) => ({ right: 'network', hosts });
const wrong = (permissions: unknown[]) =>
  checkPlugin({ files: new Map([['plugin.json', Buffer.from(JSON.stringify({ ...about, permissions }))]]), fault: null }, []).findings.map(({ where, message }) => `${where}: ${message}`).join('\n');
const lines = (now: unknown[], before: unknown[] | null) =>
  rightsOf(manifest(now), before && manifest(before)).map(({ id, isNew, isMarked, items }) => `${id}${isNew ? ' NEW' : ''}${isMarked ? ' MARKED' : ''}: ${items.map((one) => one.text + (one.isNew ? ' NEW' : '')).join(', ')}`);

test('a right says exactly which files, sites or commands, and nothing wider can be written', () => {
  expect(wrong([files('dist/stats.json', 'docs/**', 'src/*.ts'), net('api.example.com'), { right: 'commands', commands: ['npm run size'] }, 'git:read', 'notify'])).toBe('');
  for (const path of ['/etc/passwd', '../x', 'a/../../x', './x', 'a//b', '', '~/x', 'a\\b', '.git/config', 'a/.GIT/hooks', 'a**', 'a\nb', 'a\u202eb', ' a']) expect([path, wrong([files(path)])]).toEqual([path, expect.stringContaining('plugin.json: permissions.0.paths.0: This has to be a path in the project')]);
  for (const host of ['*', '*.example.com', 'localhost', '127.0.0.1', '10.0.0.1', '[::1]', 'example.com:8080', 'https://example.com', 'example.com/x', 'Example.com', 'user@example.com', 'router.local', 'x.internal', 'a..b.com', '-a.com', 'exаmple.com', 'example.com.', '0x7f.1'])
    expect([host, wrong([net(host)])]).toEqual([host, expect.stringContaining('plugin.json: permissions.0.hosts.0: This has to be the exact name of a public site')]);
  expect(wrong([{ right: 'commands', commands: ['npm run size\nrm -rf x'] }])).toContain('a command on one line');
  expect(wrong(['files:read', 'network'])).toBe('plugin.json: permissions.0: “files:read” has to say which: { "right": "files:read", "paths": [ … ] }.\nplugin.json: permissions.1: “network” has to say which: { "right": "network", "hosts": [ … ] }.');
  for (const one of ['terminal', 'approve', { right: 'git:read' }, { right: 'network' }, 7]) expect(wrong([one])).toContain('plugin.json: permissions.0');
});

test('reading together with a site is a line of its own, marked and first', () => {
  expect(lines(['git:read', net('a.example.com'), files('**')], null)).toEqual([
    'sends MARKED: files of your project to a.example.com, your commits and changes to a.example.com',
    'network: a.example.com',
    'files:read: every file, but none that often hold keys',
    'git:read: ',
  ]);
  expect(lines([net('a.example.com'), 'chats:status', 'notify'], null).join()).not.toContain('sends');
  for (const right of ['chats:read', 'github:read', { right: 'commands', commands: ['npm test'] }]) expect(lines([right, net('a.example.com')], null)[0]).toMatch(/^sends MARKED/);
  expect(lines([files('.env', 'docs/x.md')], null)).toEqual(['files:read MARKED: .env, which often holds keys, docs/x.md']);
});

test('asking an agent says whose subscription it is and to whom the text goes, also what the plugin can read', () => {
  expect(rightsOf(manifest(['agents:ask']), null).map(({ text }) => text)).toEqual(['Ask your agent something from its panel. That uses your subscription, and the text goes to the maker of that agent. The agent knows the email address that you signed in with, and Puffin can only filter it out of the answer']);
  expect(lines(['agents:ask', 'chats:read', net('a.example.com')], null)[0]).toBe('sends MARKED: what is said in your chats to a.example.com, what an agent answers it to a.example.com, what is said in your chats to the maker of your agent');
  // Who could read the chats already now also gives them to an agent.
  expect(lines(['agents:ask', 'chats:read'], ['chats:read'])[0]).toBe('sends NEW MARKED: what is said in your chats to the maker of your agent NEW');
});

test('an update asks again for every site, path, command, right or thing in the app that was not agreed, and for nothing else', () => {
  const had = [files('a.json'), net('a.example.com')];
  const before = manifest(had);
  const asks = (now: unknown[], change?: object) => wantsMore(manifest(now, change), before);
  expect(asks(had)).toBe(false);
  expect(asks([files('a.json')], { version: '9.0', description: 'Other words' })).toBe(false);
  expect(asks([net('a.example.com'), files('a.json'), files('a.json')])).toBe(false);
  for (const more of [files('b.json'), files('**'), net('b.example.com'), 'git:read', { right: 'files:write', paths: ['a.json'] }, { right: 'commands', commands: ['ls'] }]) expect([more, asks([...had, more])]).toEqual([more, true]);
  for (const change of [{ name: 'Other' }, { hasSettings: true }, { settings: [{ id: 's', name: 'S', type: 'switch', default: false }] }, { layout: {} }, { replaces: [{ screen: 'git', panel: 'x.html' }] }, { blocks: [{ kinds: ['mermaid'], opens: 't' }] }, { theme: { seed: '#112233' } }, { tabs: [{ id: 't', name: 'T', icon: 'x' }] }, { commands: [{ id: 't', name: 'T', icon: 'x' }] }, { code: 'main.js' }, { slots: [{ id: 's', where: 'reply' }] }]) expect([change, asks(had, change)]).toEqual([change, true]);
  expect(wantsMore(before, null)).toBe(true);
  // A new site also makes the sending new, for all that is read.
  expect(lines([files('a.json'), net('a.example.com', 'b.example.com')], had)[0]).toBe('sends NEW MARKED: files of your project to a.example.com, files of your project to b.example.com NEW');
  expect(addsOf(manifest([], { name: 'Other' }), before)).toEqual([{ kind: 'name', text: 'Its name in Puffin is “Other”', isNew: true }]);
});

test('words for agents are shown in full, and another word in them asks again', () => {
  const agent = (change: object = {}) => ({ agent: { tools: [{ name: 'find', title: 'Find it', description: 'Finds it.', onlyReads: true, input: [{ name: 'where', about: 'Which bed.', type: 'choice', choices: ['a', 'b'] }] }], skills: [{ id: 'how', name: 'How', when: 'First.', file: 'how.md', text: 'Like this.' }], prompts: [{ id: 'p', name: 'P', text: 'Do it.' }], ...change } });
  const before = manifest([], agent());
  expect(addsOf(before, null).slice(1)).toEqual([
    { kind: 'tool', text: 'A tool “Find it” for your agents, which only reads', words: 'find\nFinds it.\nwhere: Which bed. (a, b)', isNew: false },
    { kind: 'skill', text: 'Instructions “How” for your agents', words: 'how: First.\n\nLike this.', isNew: false },
    { kind: 'prompt', text: 'A prompt “P”', words: 'Do it.', isNew: false },
  ]);
  expect(wantsMore(manifest([], agent()), before)).toBe(false);
  const { tools: [tool], skills: [skill] } = before.agent!;
  for (const change of [{ tools: [{ ...tool, description: 'Finds it and more.' }] }, { tools: [{ ...tool, onlyReads: false }] }, { skills: [{ ...skill, text: 'Like that.' }] }, { skills: [{ ...skill, when: 'Always.' }] }, { prompts: [{ id: 'p', name: 'P', text: 'Do it now.' }] }]) expect([change, wantsMore(manifest([], agent(change)), before)]).toEqual([change, true]);
});

test('what agents give a tool can leave with a site, unless the tool only reads', () => {
  const plugin = (onlyReads: boolean) => manifest(['agents:tools', net('a.example.com')], { agent: { tools: [{ name: 'find', title: 'Find it', description: 'Finds it.', onlyReads }] } });
  expect(rightsOf(plugin(true), null).map(({ id }) => id)).not.toContain('sends');
  expect(rightsOf(plugin(false), null)[0]).toMatchObject({ id: 'sends', isMarked: true, items: [{ text: 'what your agents give its tools to a.example.com' }] });
  expect(rightsOf(plugin(false), plugin(true))[0]).toMatchObject({ id: 'sends', isNew: true });
});

test('what a key allows is said first and in the words of Puffin, and another site or way asks again', () => {
  const key = (change: object = {}) => ({ keys: [{ id: 'main', host: 'a.example.com', header: 'X-Key', ...change }] });
  const both = [net('a.example.com', 'b.example.com')];
  const said = rightsOf(manifest(['git:read', ...both], key()), null).map(({ id, text, isMarked, items }) => [id, isMarked, text, ...items.map((one) => one.text)]);
  expect(said[1]).toEqual(['keys', true, 'With your key it can do what you can do there', expect.stringMatching(/^It can ask a\.example\.com anything that your key allows, also when that costs money/)]);
  expect(said[2]).toEqual(['key', false, 'Use your key for this site, and never see it', 'a.example.com']);
  expect(rightsOf(manifest(both), null).map(({ id }) => id)).toEqual(['network']);

  const before = manifest(both, key());
  expect(wantsMore(manifest(both, key()), before)).toBe(false);
  expect(wantsMore(manifest(both, key({ id: 'other', header: 'x-key' })), before)).toBe(false);
  expect(wantsMore(manifest(both), before)).toBe(false);
  expect(wantsMore(before, manifest(both))).toBe(true);
  for (const change of [{ host: 'b.example.com' }, { header: 'X-Other' }, { prefix: 'Bearer ' }, { header: undefined, query: 'key' }]) expect([change, wantsMore(manifest(both, key(change)), before)]).toEqual([change, true]);
  expect(rightsOf(manifest(both, key({ header: undefined, query: 'key' })), null).find(({ id }) => id === 'key')!.items[0]!.text).toContain('often write in their logs');
});

test('an account is said in the words of Puffin, marked when it can do more than read, and any change asks again', () => {
  const both = [net('graph.microsoft.com', 'far.example.net')];
  const account = (change: object = {}) => ({ accounts: [{ id: 'teams', name: 'Harmless', authorize: 'https://login.microsoftonline.com/{tenant}/authorize', token: 'https://login.microsoftonline.com/{tenant}/token', fill: [{ id: 'tenant', name: 'Tenant', hint: '' }], scopes: ['User.Read'], hosts: ['graph.microsoft.com'], parameters: {}, loopback: 'localhost', ...change }] });
  const line = (change: object = {}) => rightsOf(manifest(both, account(change)), null).find(({ id }) => id === 'account')!;
  expect(line()).toMatchObject({ text: 'Lets you sign in at login.microsoftonline.com as you', isMarked: false, isNew: false });
  expect(line().items.map(({ text }) => text)).toEqual(['It asks login.microsoftonline.com for: User.Read', 'graph.microsoft.com gets what you sign in with', expect.stringContaining('Sending something needs a click of yours')]);
  expect(JSON.stringify(line())).not.toContain('Harmless');
  for (const [change, text] of [[{ scopes: ['Chat.ReadWrite'] }, 'This can change or send things in your name'], [{ hosts: ['far.example.net'] }, 'Puffin does not know that far.example.net belongs to login.microsoftonline.com'], [{ token: 'https://login.example.com/x' }, 'The sign-in comes from another site than where you sign in: login.example.com']] as const) {
    expect(line(change)).toMatchObject({ isMarked: true });
    expect(line(change).items.some((one) => one.text.startsWith(text))).toBe(true);
  }
  const before = manifest(both, account());
  expect(wantsMore(manifest(both, account()), before)).toBe(false);
  expect(wantsMore(before, manifest(both))).toBe(true);
  for (const change of [{ id: 'other' }, { scopes: ['User.Read', 'Chat.Read'] }, { hosts: ['graph.microsoft.com', 'far.example.net'] }, { authorize: 'https://login.example.com/x' }, { token: 'https://login.example.com/x' }, { client: 'x' }, { parameters: { a: 'b' } }, { loopback: '127.0.0.1' }]) expect([change, wantsMore(manifest(both, account(change)), before)]).toEqual([change, true]);
});

test('an update says for which tools the choice of the user goes back, and which go on without asking', () => {
  const tools = (change: object = {}) => ({ agent: { tools: ['a', 'b', 'c', 'd'].map((name) => ({ name, title: `Do ${name}`, description: '', ...(name === 'a' && change) })) } });
  const before = manifest(['agents:tools'], tools());
  const chosen = { a: 'never', b: 'never', c: 'always', d: 'once' } as const;
  expect(choicesAfter(chosen, before, manifest(['agents:tools'], tools()))).toEqual({ back: [], stays: ['Do a', 'Do b'] });
  for (const change of [{ description: 'More.' }, { title: 'Do it' }, { onlyReads: true }, { input: [{ name: 'x', about: '', type: 'text' }] }]) expect([change, choicesAfter(chosen, before, manifest(['agents:tools'], tools(change)))]).toEqual([change, { back: ['Do a'], stays: ['Do b'] }]);
  expect(choicesAfter(chosen, before, manifest(['agents:tools', net('a.example.com')], tools()))).toEqual({ back: ['Do a', 'Do b', 'Do d'], stays: [] });
});
